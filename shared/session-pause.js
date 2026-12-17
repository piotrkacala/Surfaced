(function initializeSurfacedSessionPause(root, factory) {
  const api = factory();

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }

  root.SurfacedSessionPause = api;
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  "use strict";

  const SESSION_KEY = "scrollNotifierSessionPaused";
  const RESUME_COUNT_KEY = "scrollNotifierSessionResumeCount";

  const MESSAGE_TYPES = Object.freeze({
    get: "GET_SESSION_STATE",
    set: "SET_SESSION_PAUSED",
    changed: "SESSION_PAUSED_CHANGED",
  });

  function createSessionError(code, cause) {
    const error = new Error(code);
    error.code = code;
    error.cause = cause;
    return error;
  }

  function normalizeStoredState(value) {
    return value?.[SESSION_KEY] === true;
  }

  function normalizeStoredResumeCount(value) {
    const count = value?.[RESUME_COUNT_KEY];
    return Number.isSafeInteger(count) && count >= 0 ? count : 0;
  }

  // Delays before each retry of a failed content-script read. Four attempts
  // over about 1.4 seconds cover a background that is still starting.
  const READ_RETRY_DELAYS_MS = Object.freeze([100, 300, 1000]);
  // An attempt without an answer by then counts as failed. Answers normally
  // take milliseconds, and a background that has to start first well under a
  // second. With every attempt timing out, a series lasts at most
  // 4 × 2 s + 1.4 s = 9.4 s.
  const READ_ATTEMPT_TIMEOUT_MS = 2000;

  // A session state from a read reply or a broadcast is usable only with a
  // boolean pause flag. A missing or invalid resume count becomes null, so it
  // is not compared with the count the page already knows.
  function parseSessionState(value) {
    if (typeof value?.paused !== "boolean") {
      return null;
    }

    const count = value.resumeCount;
    return {
      paused: value.paused,
      resumeCount: Number.isSafeInteger(count) && count >= 0 ? count : null,
    };
  }

  // Reads the session state for a content script. A rejected request, an
  // unsuccessful or malformed reply, no reply at all, and no answer within the
  // attempt timeout are failures. Each failure is reported, then retried after
  // the next delay until the delays run out. Every attempt has its own token:
  // its timeout, start() and cancel() invalidate it, so a late reply, success
  // or failure, can neither replace a newer answer nor schedule another retry.
  // A browser message cannot be withdrawn; it is only ignored.
  function createSessionStateReader({
    request,
    onState,
    onFailure,
    retryDelays = READ_RETRY_DELAYS_MS,
    attemptTimeout = READ_ATTEMPT_TIMEOUT_MS,
    setTimer = (callback, delay) => setTimeout(callback, delay),
    clearTimer = (timer) => clearTimeout(timer),
    reportError = (error) => console.error("Surfaced could not apply the session pause state", error),
  } = {}) {
    if (typeof request !== "function" || typeof onState !== "function" || typeof onFailure !== "function") {
      throw new TypeError("request, onState and onFailure functions are required");
    }

    let token = 0;
    // The current attempt's timeout, or the delay before the next attempt.
    let timer = null;
    let pending = false;

    function clearPendingTimer() {
      if (timer !== null) {
        clearTimer(timer);
        timer = null;
      }
    }

    function cancel() {
      token += 1;
      clearPendingTimer();
      pending = false;
    }

    function attempt(reason, index) {
      token += 1;
      const current = token;
      clearPendingTimer();

      function fail(error) {
        if (current !== token) {
          return;
        }
        token += 1;
        clearPendingTimer();
        const delay = retryDelays[index];
        const final = delay === undefined;
        if (final) {
          pending = false;
        } else {
          timer = setTimer(() => {
            timer = null;
            attempt(reason, index + 1);
          }, delay);
        }
        onFailure(error, { attempt: index + 1, final, reason });
      }

      timer = setTimer(() => {
        timer = null;
        fail(createSessionError("SESSION_STATE_TIMEOUT"));
      }, attemptTimeout);

      Promise.resolve()
        .then(request)
        .then((response) => {
          const state = response?.ok === true ? parseSessionState(response) : null;
          if (!state) {
            throw createSessionError(
              response?.ok === true ? "SESSION_STATE_MALFORMED" : response?.error || "SESSION_STATE_UNAVAILABLE"
            );
          }
          return state;
        })
        .then((state) => {
          if (current !== token) {
            return;
          }
          token += 1;
          clearPendingTimer();
          pending = false;
          onState(state, reason);
        }, fail)
        .catch(reportError);
    }

    function start(reason) {
      cancel();
      pending = true;
      attempt(reason, 0);
    }

    return Object.freeze({
      cancel,
      start,
      get pending() {
        return pending;
      },
    });
  }

  function createSessionPauseController({
    storageArea,
    tabsApi,
    actionApi,
    runtimeApi,
  } = {}) {
    if (!storageArea || typeof storageArea.get !== "function" || typeof storageArea.set !== "function") {
      throw new TypeError("A session storage area with get() and set() is required");
    }

    let state = null;
    let operationQueue = Promise.resolve();

    function enqueue(operation) {
      const result = operationQueue
        .catch(() => undefined)
        .then(operation);

      operationQueue = result.then(
        () => undefined,
        () => undefined
      );

      return result;
    }

    async function broadcast(nextState) {
      const message = {
        type: MESSAGE_TYPES.changed,
        paused: nextState.paused,
        resumeCount: nextState.resumeCount,
      };

      let tabs = [];
      try {
        tabs = typeof tabsApi?.query === "function"
          ? await tabsApi.query({})
          : [];
      } catch (error) {
        tabs = [];
      }

      const tabOperations = tabs
        .filter((tab) => Number.isInteger(tab?.id))
        .flatMap((tab) => {
          const operations = [];

          if (typeof actionApi?.setBadgeText === "function") {
            operations.push(
              Promise.resolve()
                .then(() => actionApi.setBadgeText({ text: "", tabId: tab.id }))
                .catch(() => undefined)
            );
          }

          if (typeof tabsApi?.sendMessage === "function") {
            operations.push(
              Promise.resolve()
                .then(() => tabsApi.sendMessage(tab.id, message))
                .catch(() => undefined)
            );
          }

          return operations;
        });

      await Promise.all(tabOperations);

      // Content scripts receive the tab broadcast above. Extension pages such as
      // simultaneously open popups receive the runtime copy.
      if (typeof runtimeApi?.sendMessage === "function") {
        await Promise.resolve()
          .then(() => runtimeApi.sendMessage(message))
          .catch(() => undefined);
      }
    }

    async function readState() {
      if (state === null) {
        let stored;
        try {
          stored = await storageArea.get([SESSION_KEY, RESUME_COUNT_KEY]);
        } catch (error) {
          throw createSessionError("SESSION_STORAGE_READ_FAILED", error);
        }
        state = {
          paused: normalizeStoredState(stored),
          resumeCount: normalizeStoredResumeCount(stored),
        };
      }

      return { ...state };
    }

    function getState() {
      return enqueue(readState);
    }

    function setPaused(nextPaused) {
      const normalizedPaused = nextPaused === true;

      return enqueue(async () => {
        const current = await readState();
        // Every real resume starts a fresh cycle. Counting resumes lets a page
        // that missed both broadcasts, such as one restored from the
        // back/forward cache, recognize the complete cycle it skipped.
        const nextState = {
          paused: normalizedPaused,
          resumeCount: current.paused && !normalizedPaused
            ? current.resumeCount + 1
            : current.resumeCount,
        };

        try {
          await storageArea.set({
            [SESSION_KEY]: nextState.paused,
            [RESUME_COUNT_KEY]: nextState.resumeCount,
          });
        } catch (error) {
          throw createSessionError("SESSION_STORAGE_WRITE_FAILED", error);
        }

        state = nextState;
        await broadcast(state);
        return { ...state };
      });
    }

    function handleMessage(message) {
      if (!message || ![MESSAGE_TYPES.get, MESSAGE_TYPES.set].includes(message.type)) {
        return null;
      }

      const operation = message.type === MESSAGE_TYPES.get
        ? getState()
        : setPaused(message.paused);

      return operation
        .then((state) => ({ ok: true, ...state }))
        .catch((error) => ({
          ok: false,
          error: error?.code || "SESSION_STATE_FAILED",
        }));
    }

    return Object.freeze({
      broadcast,
      getState,
      handleMessage,
      setPaused,
    });
  }

  return Object.freeze({
    SESSION_KEY,
    RESUME_COUNT_KEY,
    MESSAGE_TYPES,
    READ_ATTEMPT_TIMEOUT_MS,
    READ_RETRY_DELAYS_MS,
    createSessionPauseController,
    createSessionStateReader,
    normalizeStoredResumeCount,
    normalizeStoredState,
    parseSessionState,
  });
});
