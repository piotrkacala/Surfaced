import { getCaptureState } from "./capture-state.mjs";
import { getMessagePlaceholders, getMessages } from "./en-messages.mjs";

function formatMessage(template, substitutions, placeholders = {}) {
  if (!template) {
    return "";
  }

  const values = Array.isArray(substitutions)
    ? substitutions
    : substitutions === undefined
      ? []
      : [substitutions];

  return template.replace(/\$([A-Z0-9_]+)\$/gi, (match, token) => {
    // A named placeholder whose content is "$n" takes the n-th substitution.
    const content = placeholders[token.toLowerCase()];
    const contentIndex = /^\$(\d+)$/.exec(content || "")?.[1];
    if (contentIndex && values[Number(contentIndex) - 1] !== undefined) {
      return String(values[Number(contentIndex) - 1]);
    }

    if (["HOST", "VALUE"].includes(token.toUpperCase()) && values[0] !== undefined) {
      return String(values[0]);
    }

    const numericIndex = Number(token);
    if (Number.isInteger(numericIndex) && values[numericIndex - 1] !== undefined) {
      return String(values[numericIndex - 1]);
    }

    return match;
  });
}

function createStorageArea(initialStore, changeListeners, failureState) {
  const store = { ...initialStore };

  function notify(changes) {
    if (Object.keys(changes).length === 0) {
      return;
    }

    changeListeners.forEach((listener) => listener(changes, "local"));
  }

  return {
    async get(keys) {
      if (failureState.get > 0) {
        failureState.get -= 1;
        throw new Error("Injected storage.get failure");
      }

      if (keys === null || keys === undefined) {
        return { ...store };
      }

      if (Array.isArray(keys)) {
        return keys.reduce((result, key) => {
          if (Object.prototype.hasOwnProperty.call(store, key)) {
            result[key] = store[key];
          }
          return result;
        }, {});
      }

      if (typeof keys === "string") {
        return Object.prototype.hasOwnProperty.call(store, keys) ? { [keys]: store[keys] } : {};
      }

      if (typeof keys === "object") {
        return Object.keys(keys).reduce((result, key) => {
          result[key] = Object.prototype.hasOwnProperty.call(store, key) ? store[key] : keys[key];
          return result;
        }, {});
      }

      return {};
    },

    async set(values) {
      if (failureState.set > 0) {
        failureState.set -= 1;
        throw new Error("Injected storage.set failure");
      }

      const changes = {};
      Object.entries(values).forEach(([key, value]) => {
        const oldValue = store[key];
        store[key] = value;
        changes[key] = { oldValue, newValue: value };
      });

      notify(changes);
    },

    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      const changes = {};

      list.forEach((key) => {
        if (Object.prototype.hasOwnProperty.call(store, key)) {
          changes[key] = {
            oldValue: store[key],
            newValue: undefined,
          };
          delete store[key];
        }
      });

      notify(changes);
    },
  };
}

// Models runtime.connect: messages arrive in order on a later task, and a
// disconnect reaches only the other end, after messages sent before it.
function createPortPair(name, onBackgroundPort) {
  const queue = [];
  let scheduled = false;

  function deliver(task) {
    queue.push(task);
    if (!scheduled) {
      scheduled = true;
      setTimeout(() => {
        scheduled = false;
        queue.splice(0).forEach((next) => next());
      }, 0);
    }
  }

  function createEnd() {
    const messageListeners = [];
    const disconnectListeners = [];
    return {
      name,
      connected: true,
      peer: null,
      onMessage: { addListener: (listener) => messageListeners.push(listener) },
      onDisconnect: { addListener: (listener) => disconnectListeners.push(listener) },
      postMessage(message) {
        if (!this.connected) {
          throw new Error("Attempting to use a disconnected port object");
        }
        const peer = this.peer;
        const copy = JSON.parse(JSON.stringify(message));
        deliver(() => {
          if (peer.connected) {
            peer.messageListeners.forEach((listener) => listener(copy, peer));
          }
        });
      },
      disconnect() {
        if (!this.connected) {
          return;
        }
        this.connected = false;
        const peer = this.peer;
        deliver(() => {
          if (peer.connected) {
            peer.connected = false;
            peer.disconnectListeners.forEach((listener) => listener(peer));
          }
        });
      },
      messageListeners,
      disconnectListeners,
    };
  }

  const popupEnd = createEnd();
  const backgroundEnd = createEnd();
  popupEnd.peer = backgroundEnd;
  backgroundEnd.peer = popupEnd;
  deliver(() => onBackgroundPort(backgroundEnd));
  return { popupEnd, backgroundEnd };
}

export function installBrowserStub() {
  const state = getCaptureState();
  if (window.browser) {
    return state;
  }

  const storageChangeListeners = [];
  const messages = getMessages(state.language);
  const messagePlaceholders = getMessagePlaceholders(state.language);
  const runtimeListeners = [];
  const runtimeMessages = [];
  const permissionCalls = [];
  const tabCalls = [];
  const failureState = {
    get: state.storageGetFailures,
    set: state.storageSetFailures,
  };
  const sessionFailureState = {
    get: state.sessionGetFailures,
    set: state.sessionSetFailures,
  };
  let sessionPaused = state.sessionPaused;
  let sessionResumeCount = 0;
  let permissionState = state.permissionState;
  const badgeValues = [];
  const storageArea = createStorageArea(state.storage, storageChangeListeners, failureState);
  // Session storage keeps the import generation across a background restart.
  const sessionValues = {};
  const generationFailureState = { get: state.generationGetFailures };
  const generationArea = {
    async get(key) {
      if (generationFailureState.get > 0) {
        generationFailureState.get -= 1;
        throw new Error("Simulated storage.session read failure");
      }
      return Object.prototype.hasOwnProperty.call(sessionValues, key) ? { [key]: sessionValues[key] } : {};
    },
    async set(values) {
      Object.assign(sessionValues, values);
    },
  };
  const broadcastState = { suppressSettingsReplaced: false };
  let settingsStore = null;
  let thresholdDrafts = null;
  let handleSettingsMessage = null;

  function startBackground() {
    settingsStore = window.SurfacedSettings.createSettingsStore(storageArea, {
      defaultText: messages.defaultNotificationText,
      generationArea,
    });
    thresholdDrafts = window.SurfacedSettings.createThresholdDraftCoordinator(settingsStore);
    handleSettingsMessage = window.SurfacedSettings.createSettingsMessageHandler(settingsStore, {
      thresholdDrafts,
      onReplaced(settings, generation) {
        if (broadcastState.suppressSettingsReplaced) {
          return;
        }
        const message = { type: window.SurfacedSettings.SETTINGS_REPLACED_MESSAGE, settings, generation };
        setTimeout(() => runtimeListeners.forEach((listener) => listener(message, {})), 0);
      },
    });
  }

  startBackground();
  const portPairs = [];
  // Draft messages as the popup sent them, for ordering assertions.
  const draftPortMessages = [];
  const sessionMessageTypes = window.SurfacedSessionPause.MESSAGE_TYPES;

  // Scripted session read faults, consumed one per read before the failure
  // count. A held read answers with the state at the time of the request once
  // the test releases it, like a reply that arrives late.
  const sessionGetFaults = [...state.sessionGetFaults];
  const heldSessionGets = [];

  async function handleSessionMessage(message) {
    if (message?.type === sessionMessageTypes.get) {
      const fault = sessionGetFaults.shift() ?? null;
      if (fault === "reject") {
        throw new Error("Injected session request failure");
      }
      if (fault === "missing") {
        return undefined;
      }
      if (fault === "malformed") {
        return { ok: true, resumeCount: sessionResumeCount };
      }
      if (fault === "fail") {
        return { ok: false, error: "SESSION_STORAGE_READ_FAILED" };
      }
      if (sessionFailureState.get > 0) {
        sessionFailureState.get -= 1;
        return { ok: false, error: "SESSION_STORAGE_READ_FAILED" };
      }
      const response = { ok: true, paused: sessionPaused, resumeCount: sessionResumeCount };
      if (fault === "hold") {
        await new Promise((resolve) => heldSessionGets.push(resolve));
      }
      return response;
    }

    if (message?.type === sessionMessageTypes.set) {
      if (sessionFailureState.set > 0) {
        sessionFailureState.set -= 1;
        return { ok: false, error: "SESSION_STORAGE_WRITE_FAILED" };
      }

      const nextPaused = message.paused === true;
      if (sessionPaused && !nextPaused) {
        sessionResumeCount += 1;
      }
      sessionPaused = nextPaused;
      const changedMessage = {
        type: sessionMessageTypes.changed,
        paused: sessionPaused,
        resumeCount: sessionResumeCount,
      };
      runtimeListeners.forEach((listener) => listener(changedMessage, {}));
      return { ok: true, paused: sessionPaused, resumeCount: sessionResumeCount };
    }

    return null;
  }
  const platformOs = state.platform === "android" ? "android" : "linux";

  window.browser = {
    i18n: {
      getMessage(key, substitutions) {
        return formatMessage(messages[key], substitutions, messagePlaceholders[key]);
      },
      getUILanguage() {
        return state.language;
      },
    },
    storage: {
      local: storageArea,
      onChanged: {
        addListener(listener) {
          storageChangeListeners.push(listener);
        },
      },
    },
    tabs: {
      async create(details) {
        tabCalls.push({ method: "create", details });
        if (state.tabCreateFailures > 0) {
          state.tabCreateFailures -= 1;
          throw new Error("Injected tabs.create failure");
        }
        return { id: 2, ...details };
      },
      async getCurrent() {
        tabCalls.push({ method: "getCurrent" });
        return { id: 1 };
      },
      async query() {
        return [state.tabUrl === null ? { id: 1 } : { id: 1, url: state.tabUrl }];
      },
      async remove(tabId) {
        tabCalls.push({ method: "remove", tabId });
        if (state.tabCloseFailures > 0) {
          state.tabCloseFailures -= 1;
          throw new Error("Injected tabs.remove failure");
        }
      },
      sendMessage() {
        return Promise.resolve();
      },
    },
    permissions: {
      async contains(details) {
        permissionCalls.push({ method: "contains", details });
        if (permissionState === "exception") {
          throw new Error("Injected permissions.contains failure");
        }
        return permissionState === "full";
      },
      async getAll() {
        permissionCalls.push({ method: "getAll" });
        if (permissionState === "getall-exception") {
          throw new Error("Injected permissions.getAll failure");
        }
        return {
          permissions: ["storage"],
          origins: permissionState === "full"
            ? ["<all_urls>"]
            : permissionState === "partial"
              ? ["https://quiet.example/*"]
              : [],
        };
      },
      async request(details) {
        permissionCalls.push({ method: "request", details });
        if (state.permissionRequestOutcome === "exception") {
          throw new Error("Injected permissions.request failure");
        }
        if (state.permissionRequestOutcome === "deny") {
          return false;
        }
        if (state.permissionRequestOutcome === "grant") {
          permissionState = "full";
          return true;
        }
        if (state.permissionRequestOutcome === "partial") {
          permissionState = "partial";
          return true;
        }
        // "true-unverified" deliberately leaves contains() false.
        return true;
      },
    },
    runtime: {
      getURL(path) {
        return new URL(path, `${window.location.origin}/`).toString();
      },
      connect({ name } = {}) {
        const pair = createPortPair(name, (backgroundEnd) => {
          if (name === window.SurfacedSettings.THRESHOLD_DRAFT_PORT && backgroundEnd.connected) {
            backgroundEnd.onMessage.addListener((message) => draftPortMessages.push(message));
            thresholdDrafts.connect(backgroundEnd);
          }
        });
        portPairs.push(pair);
        return pair.popupEnd;
      },
      sendMessage(message) {
        runtimeMessages.push(message);
        const settingsResponse = handleSettingsMessage(message);
        return settingsResponse || handleSessionMessage(message) || Promise.resolve();
      },
      onMessage: {
        addListener(listener) {
          runtimeListeners.push(listener);
        },
      },
      getPlatformInfo() {
        return Promise.resolve({ os: platformOs });
      },
    },
    action: {
      setBadgeText(details) {
        badgeValues.push(details);
        return Promise.resolve();
      },
      setBadgeBackgroundColor() {
        return Promise.resolve();
      },
    },
  };

  window.__SURFACED_CAPTURE__ = {
    state,
    runtimeListeners,
    runtimeMessages,
    permissionCalls,
    tabCalls,
    failureState,
    sessionFailureState,
    generationFailureState,
    sessionGetFaults,
    get heldSessionGets() {
      return heldSessionGets.length;
    },
    releaseSessionGet() {
      heldSessionGets.shift()?.();
    },
    get sessionPaused() {
      return sessionPaused;
    },
    badgeValues,
    storageArea,
    get settingsStore() {
      return settingsStore;
    },
    broadcastState,
    draftPortMessages,
    get pendingThresholdDrafts() {
      return thresholdDrafts.pendingCount();
    },
    get openPorts() {
      return portPairs.filter(({ popupEnd }) => popupEnd.connected).length;
    },
    // Models the popup closing: the background sees its ports disconnect.
    closePopupPorts() {
      portPairs.forEach(({ popupEnd }) => popupEnd.disconnect());
    },
    // Models a stopped service worker: ports drop without a disconnect in the
    // background, which restarts with an empty draft coordinator.
    restartBackground() {
      portPairs.forEach(({ backgroundEnd }) => {
        if (backgroundEnd.connected) {
          backgroundEnd.messageListeners.length = 0;
          backgroundEnd.disconnectListeners.length = 0;
          backgroundEnd.disconnect();
        }
      });
      // The restarted background rereads storage and the session generation.
      startBackground();
    },
  };

  return state;
}
