"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  DEFAULT_THRESHOLD,
  KEYS,
  MESSAGE_TYPES,
  SETTINGS_GENERATION_KEY,
  THRESHOLD_DRAFT_MESSAGE_TYPES: DRAFT,
  createSettingsMessageHandler,
  createSettingsStore,
  createThresholdDraftCoordinator,
  thresholdDraftKey,
} = require("../shared/settings.js");

const DEFAULT_TEXT = "You've drifted pretty far. Come up for air.";
const GLOBAL = Object.freeze({ scope: "global" });
const SITE = Object.freeze({ scope: "site", hostname: "news.example" });

function defaults(overrides = {}) {
  return {
    [KEYS.threshold]: DEFAULT_THRESHOLD,
    [KEYS.text]: DEFAULT_TEXT,
    [KEYS.enabled]: true,
    [KEYS.disabledDomains]: [],
    [KEYS.siteOverrides]: {},
    ...overrides,
  };
}

function createFakeStorage(initial, { setFailures = 0, setDelay = 0 } = {}) {
  const data = structuredClone(initial);
  const setCalls = [];
  let heldSet = null;

  return {
    data,
    setCalls,
    holdNextSet() {
      heldSet = { release: null };
      return heldSet;
    },
    async get(keys) {
      return Object.fromEntries(keys
        .filter((key) => Object.prototype.hasOwnProperty.call(data, key))
        .map((key) => [key, structuredClone(data[key])]));
    },
    async set(values) {
      const snapshot = structuredClone(values);
      setCalls.push(snapshot);
      if (heldSet) {
        const held = heldSet;
        heldSet = null;
        await new Promise((resolve) => {
          held.release = resolve;
        });
      }
      if (setDelay > 0) {
        await new Promise((resolve) => setTimeout(resolve, setDelay));
      }
      if (setFailures > 0) {
        setFailures -= 1;
        throw new Error("storage.set failed");
      }
      Object.assign(data, snapshot);
    },
  };
}

function createSessionArea({ getFailures = 0 } = {}) {
  const values = {};
  return {
    values,
    async get(key) {
      if (getFailures > 0) {
        getFailures -= 1;
        throw new Error("storage.session.get failed");
      }
      return Object.prototype.hasOwnProperty.call(values, key) ? { [key]: values[key] } : {};
    },
    async set(next) {
      Object.assign(values, structuredClone(next));
    },
  };
}

// The test delivers every port message and the disconnect itself, so the
// order of draft messages, settings messages, and imports is explicit.
function createManualPort() {
  const messageListeners = [];
  const disconnectListeners = [];
  const received = [];
  return {
    received,
    port: {
      postMessage: (message) => received.push(structuredClone(message)),
      onMessage: { addListener: (listener) => messageListeners.push(listener) },
      onDisconnect: { addListener: (listener) => disconnectListeners.push(listener) },
    },
    deliver(message) {
      messageListeners.forEach((listener) => listener(structuredClone(message)));
    },
    disconnect() {
      disconnectListeners.forEach((listener) => listener());
    },
  };
}

async function settle(store) {
  for (let turn = 0; turn < 5; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  await store.whenIdle();
  await new Promise((resolve) => setImmediate(resolve));
}

function startBackground(storage, session) {
  const store = createSettingsStore(storage, { defaultText: DEFAULT_TEXT, generationArea: session });
  const thresholdDrafts = createThresholdDraftCoordinator(store);
  const broadcasts = [];
  const handle = createSettingsMessageHandler(store, {
    thresholdDrafts,
    onReplaced: (settings, generation) => broadcasts.push({ settings, generation }),
  });
  return { store, thresholdDrafts, handle, broadcasts };
}

async function setup({ storageOptions = {}, initial = defaults(), session = createSessionArea() } = {}) {
  const storage = createFakeStorage(initial, storageOptions);
  const background = startBackground(storage, session);
  const loaded = await background.handle({ type: MESSAGE_TYPES.get });
  let sessionCount = 0;

  // Models one popup: drafts travel on its port, commits as settings messages.
  function openPopup() {
    const sessionId = `popup-${(sessionCount += 1)}`;
    const port = createManualPort();
    background.thresholdDrafts.connect(port.port);
    let nextId = 0;

    return {
      sessionId,
      port,
      draftMessage(target, value, generation, id = (nextId += 1)) {
        return { type: DRAFT.draft, session: sessionId, target, id, value, generation };
      },
      draft(target, value, generation = 0) {
        const message = this.draftMessage(target, value, generation);
        port.deliver(message);
        return message.id;
      },
      commitMessage(target, value, generation = 0, id = (nextId += 1)) {
        const draft = { session: sessionId, target, id };
        return target.scope === "global"
          ? { type: MESSAGE_TYPES.update, patch: { [KEYS.threshold]: value }, generation, draft }
          : {
            type: MESSAGE_TYPES.updateSite,
            intent: { hostname: target.hostname, override: value },
            generation,
            draft,
          };
      },
      close() {
        port.disconnect();
      },
    };
  }

  return { storage, session, ...background, loaded, openPopup };
}

const importMessage = (settings) => ({ type: MESSAGE_TYPES.replace, settings });
const writtenThresholds = (storage) => storage.setCalls.map((write) => write[KEYS.threshold]);

test("draft keys identify the global threshold and a canonical site", () => {
  assert.equal(thresholdDraftKey(GLOBAL), "global");
  assert.equal(thresholdDraftKey({ scope: "site", hostname: "News.Example." }), "site:news.example");
  assert.equal(thresholdDraftKey({ scope: "site", hostname: "bad host" }), null);
  assert.equal(thresholdDraftKey({ scope: "other" }), null);
  assert.equal(thresholdDraftKey(null), null);
});

test("the background greets each draft port so a popup can tell it restarted", async () => {
  const { openPopup } = await setup();
  assert.deepEqual(openPopup().port.received, [{ type: DRAFT.ready }]);
});

test("every settings reply names the import generation, starting at zero", async () => {
  const { loaded, handle } = await setup();
  assert.equal(loaded.generation, 0);
  assert.equal((await handle({ type: MESSAGE_TYPES.update, patch: { [KEYS.text]: "New" } })).generation, 0);
});

test("typed drafts are never written, and closing commits only the last valid one", async () => {
  const { openPopup, storage, store, thresholdDrafts } = await setup();
  const popup = openPopup();

  popup.draft(GLOBAL, 1);
  popup.draft(GLOBAL, 12);
  await settle(store);
  assert.equal(storage.setCalls.length, 0, "the intermediate 1 and 12 stay in memory");
  assert.equal(thresholdDrafts.pendingCount(), 1);

  popup.close();
  await settle(store);
  assert.deepEqual(writtenThresholds(storage), [12]);
  assert.equal(thresholdDrafts.pendingCount(), 0);
});

for (const closeAfterMs of [0, 50, 100]) {
  test(`a fractional draft mirrored before the popup closes after ${closeAfterMs} ms is committed`, async () => {
    const { openPopup, storage, store } = await setup({ storageOptions: { setDelay: 25 } });
    const popup = openPopup();
    const fractional = 5.25 + closeAfterMs / 1000;

    popup.draft(GLOBAL, fractional);
    await new Promise((resolve) => setTimeout(resolve, closeAfterMs));
    popup.close();
    await settle(store);

    assert.equal(storage.data[KEYS.threshold], fractional);
    assert.equal(storage.setCalls.length, 1);
  });
}

test("an empty, incomplete, or invalid draft clears the pending value", async () => {
  for (const invalid of [null, 0, -2, Number.NaN, Number.POSITIVE_INFINITY, "12", undefined]) {
    const { openPopup, storage, store } = await setup();
    const popup = openPopup();
    popup.draft(GLOBAL, 12);
    popup.draft(GLOBAL, invalid);
    popup.close();
    await settle(store);
    assert.equal(storage.setCalls.length, 0, `closing after ${String(invalid)} keeps the saved value`);
  }
});

test("a draft message older than one already seen is ignored", async () => {
  const { openPopup, storage, store } = await setup();
  const popup = openPopup();
  const older = popup.draftMessage(GLOBAL, 12, 0);
  const newer = popup.draftMessage(GLOBAL, 13, 0);

  popup.port.deliver(newer);
  popup.port.deliver(older);
  popup.close();
  await settle(store);
  assert.deepEqual(writtenThresholds(storage), [13]);
});

test("a commit consumes its own mirrored draft, whichever arrives first, without a second write", async () => {
  for (const commitFirst of [false, true]) {
    const { openPopup, handle, storage, store } = await setup();
    const popup = openPopup();
    const mirror = popup.draftMessage(GLOBAL, 12, 0);
    const commit = popup.commitMessage(GLOBAL, 12, 0, mirror.id);

    if (commitFirst) {
      assert.equal((await handle(commit)).ok, true);
      popup.port.deliver(mirror);
    } else {
      popup.port.deliver(mirror);
      assert.equal((await handle(commit)).ok, true);
    }
    popup.close();
    await settle(store);
    assert.deepEqual(writtenThresholds(storage), [12], `commit first: ${commitFirst}`);
  }
});

test("a delayed commit acknowledgement cannot clear a newer draft of the same popup", async () => {
  const { openPopup, handle, storage, store } = await setup();
  const popup = openPopup();
  const committed = popup.commitMessage(GLOBAL, 12, 0);

  // The popup committed 12, then kept typing 13 before the commit arrived.
  popup.draft(GLOBAL, 13);
  assert.equal((await handle(committed)).ok, true);
  popup.close();
  await settle(store);
  assert.deepEqual(writtenThresholds(storage), [12, 13]);
});

test("turning a custom value off wins over its commit, even if the mirrored draft arrives last", async () => {
  const { openPopup, handle, storage, store } = await setup({
    initial: defaults({ [KEYS.siteOverrides]: { "news.example": 9 } }),
  });
  const popup = openPopup();
  const mirror = popup.draftMessage(SITE, 3, 0);
  const commit = popup.commitMessage(SITE, 3, 0, mirror.id);
  const switchOff = {
    type: MESSAGE_TYPES.updateSite,
    intent: { hostname: "news.example", override: null },
    draft: { session: popup.sessionId, target: SITE, id: mirror.id + 1 },
  };

  await handle(commit);
  await handle(switchOff);
  popup.port.deliver(mirror);
  popup.close();
  await settle(store);
  assert.deepEqual(storage.data[KEYS.siteOverrides], {});
});

test("a draft delivered after a completed import cannot replace it", async () => {
  const { openPopup, handle, storage, store, broadcasts } = await setup();
  const popup = openPopup();
  const delayed = popup.draftMessage(GLOBAL, 12, 0);
  const imported = defaults({ [KEYS.threshold]: 20.5, [KEYS.text]: "Imported" });

  const response = await handle(importMessage(imported));
  assert.deepEqual([response.ok, response.generation], [true, 1]);
  assert.deepEqual(broadcasts.map(({ generation }) => generation), [1]);

  popup.port.deliver(delayed);
  popup.close();
  await settle(store);
  assert.deepEqual(storage.data, imported);
  assert.equal(storage.setCalls.length, 1, "only the import writes");
});

test("a draft received before a completed import is dropped when the popup closes", async () => {
  const { openPopup, handle, storage, store } = await setup();
  const popup = openPopup();
  const imported = defaults({ [KEYS.threshold]: 20.5 });

  popup.draft(GLOBAL, 12);
  await handle(importMessage(imported));
  popup.close();
  await settle(store);
  assert.deepEqual(storage.data, imported);
  assert.equal(storage.setCalls.length, 1);
});

test("a commit begun before an import is superseded without a write, even if the import kept 7", async () => {
  const { openPopup, handle, storage } = await setup();
  const popup = openPopup();
  const imported = defaults({ [KEYS.threshold]: 7, [KEYS.text]: "Same threshold, newer import" });

  await handle(importMessage(imported));
  const stale = await handle(popup.commitMessage(GLOBAL, 12, 0));
  assert.deepEqual(
    [stale.ok, stale.superseded, stale.generation, stale.settings[KEYS.threshold]],
    [true, true, 1, 7]
  );
  assert.equal((await handle(popup.commitMessage(SITE, 8, 0))).superseded, true);
  assert.deepEqual(storage.data, imported, "an import back to the same 7 still wins");
  assert.equal(storage.setCalls.length, 1);
});

test("a new edit after the popup learns the imported generation applies", async () => {
  const { openPopup, handle, storage, store } = await setup();
  await handle(importMessage(defaults({ [KEYS.threshold]: 20.5 })));

  const popup = openPopup();
  const response = await handle(popup.commitMessage(GLOBAL, 21, 1));
  assert.deepEqual([response.ok, response.superseded, storage.data[KEYS.threshold]], [true, undefined, 21]);
  popup.draft(SITE, 4, 1);
  popup.close();
  await settle(store);
  assert.deepEqual(storage.data[KEYS.siteOverrides], { "news.example": 4 });
});

test("a failed import keeps the generation and the draft, and announces nothing", async () => {
  const { openPopup, handle, storage, store, broadcasts, session } = await setup({
    storageOptions: { setFailures: 1 },
  });
  const popup = openPopup();

  popup.draft(GLOBAL, 12);
  const failed = await handle(importMessage(defaults({ [KEYS.threshold]: 20.5 })));
  assert.deepEqual([failed.ok, failed.generation], [false, 0]);
  assert.deepEqual(broadcasts, []);
  // The reserved number is returned; a written 0 and no counter both read as 0.
  assert.equal(session.values[SETTINGS_GENERATION_KEY] ?? 0, 0);

  popup.close();
  await settle(store);
  assert.equal(storage.data[KEYS.threshold], 12);
});

test("closing during a pending import yields to the import", async () => {
  const { openPopup, handle, storage, store } = await setup();
  const popup = openPopup();
  const imported = defaults({ [KEYS.threshold]: 3 });

  popup.draft(GLOBAL, 12);
  const held = storage.holdNextSet();
  const replacing = handle(importMessage(imported));
  popup.draft(GLOBAL, 14);
  popup.close();
  for (let turn = 0; turn < 5; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  held.release();
  assert.equal((await replacing).ok, true);
  await settle(store);
  assert.deepEqual(storage.data, imported);
  assert.equal(storage.setCalls.length, 1);
});

test("the last commit to the same threshold wins, whether it is explicit or a popup closing", async () => {
  for (const finish of ["close", "commit"]) {
    const { openPopup, handle, storage, store } = await setup();
    const first = openPopup();
    const second = openPopup();

    first.draft(GLOBAL, 12);
    assert.equal((await handle(second.commitMessage(GLOBAL, 9, 0))).ok, true);
    if (finish === "close") {
      first.close();
    } else {
      await handle(first.commitMessage(GLOBAL, 12, 0));
    }
    await settle(store);
    assert.deepEqual(writtenThresholds(storage), [9, 12], `the first popup's later ${finish} wins`);
  }
});

test("a draft another popup's commit overtook still gives way to a later import", async () => {
  const { openPopup, handle, storage, store } = await setup();
  const first = openPopup();
  const second = openPopup();
  const imported = defaults({ [KEYS.threshold]: 20.5 });

  first.draft(GLOBAL, 12);
  await handle(second.commitMessage(GLOBAL, 9, 0));
  await handle(importMessage(imported));
  // The first popup has not refreshed yet: its blur commit and its close both
  // name the generation before the import.
  assert.equal((await handle(first.commitMessage(GLOBAL, 12, 0))).superseded, true);
  first.close();
  await settle(store);
  assert.deepEqual(storage.data, imported);
  assert.deepEqual(writtenThresholds(storage), [9, 20.5]);
});

test("drafts of separate popups for independent thresholds both commit", async () => {
  const { openPopup, storage, store } = await setup();
  const first = openPopup();
  const second = openPopup();

  first.draft(GLOBAL, 12);
  second.draft(SITE, 2);
  first.close();
  second.close();
  await settle(store);
  assert.equal(storage.data[KEYS.threshold], 12);
  assert.deepEqual(storage.data[KEYS.siteOverrides], { "news.example": 2 });
});

test("site drafts commit as overrides independent of the global threshold", async () => {
  const { openPopup, handle, storage, store } = await setup({
    initial: defaults({ [KEYS.siteOverrides]: { "forum.example": 11.5 } }),
  });
  const popup = openPopup();

  popup.draft(GLOBAL, 9);
  popup.draft(SITE, 0.004);
  popup.close();
  await settle(store);
  assert.deepEqual([storage.data[KEYS.threshold], storage.data[KEYS.siteOverrides]], [
    9,
    { "forum.example": 11.5, "news.example": 0.004 },
  ]);

  await handle({ type: MESSAGE_TYPES.updateSite, intent: { hostname: "news.example", override: null } });
  assert.deepEqual(storage.data[KEYS.siteOverrides], { "forum.example": 11.5 });
  assert.equal(storage.data[KEYS.threshold], 9);
});

test("the import generation survives a service worker restart", async () => {
  const session = createSessionArea();
  const { openPopup, handle, storage } = await setup({ session });
  const imported = defaults({ [KEYS.threshold]: 20.5 });
  const stalePopup = openPopup();
  await handle(importMessage(imported));
  assert.deepEqual(session.values, { [SETTINGS_GENERATION_KEY]: 1 });

  // A fresh background reads the session generation, so a draft from before
  // the import is still rejected after the restart, and a new one is kept.
  const restarted = startBackground(storage, session);
  const port = createManualPort();
  restarted.thresholdDrafts.connect(port.port);
  port.deliver(stalePopup.draftMessage(GLOBAL, 12, 0));
  port.disconnect();
  await settle(restarted.store);
  assert.deepEqual(storage.data, imported);

  const freshPort = createManualPort();
  restarted.thresholdDrafts.connect(freshPort.port);
  freshPort.deliver({ type: DRAFT.draft, session: "after-restart", target: GLOBAL, id: 1, value: 15, generation: 1 });
  freshPort.disconnect();
  await settle(restarted.store);
  assert.equal(storage.data[KEYS.threshold], 15);
  assert.equal((await restarted.handle({ type: MESSAGE_TYPES.get })).generation, 1);
});

test("a popup re-mirrors its draft to a restarted background, which commits it on close", async () => {
  const session = createSessionArea();
  const { openPopup, storage } = await setup({ session });
  const popup = openPopup();
  const mirrored = popup.draftMessage(GLOBAL, 15, 0);
  popup.port.deliver(mirrored);

  // The old worker stops without seeing a disconnect; the popup sends the same
  // draft, with the same id, to the new one.
  const restarted = startBackground(storage, session);
  const port = createManualPort();
  restarted.thresholdDrafts.connect(port.port);
  port.deliver(mirrored);
  assert.equal(restarted.thresholdDrafts.pendingCount(), 1);
  port.disconnect();
  await settle(restarted.store);
  assert.equal(storage.data[KEYS.threshold], 15);
});

test("a failed close commit leaves a write error whose retry persists the draft", async () => {
  const { openPopup, handle, storage, store } = await setup({ storageOptions: { setFailures: 1 } });
  const popup = openPopup();

  popup.draft(GLOBAL, 12);
  popup.close();
  await settle(store);
  assert.equal(store.status, "write-error");
  const reopened = await handle({ type: MESSAGE_TYPES.get });
  assert.deepEqual([reopened.ok, reopened.phase, reopened.settings[KEYS.threshold]], [false, "write", 12]);
  assert.equal((await handle({ type: MESSAGE_TYPES.retry, phase: "write" })).ok, true);
  assert.equal(storage.data[KEYS.threshold], 12);
});

test("edits without a generation, such as reminder text, still apply after an import", async () => {
  const { handle, storage } = await setup();
  await handle(importMessage(defaults({ [KEYS.threshold]: 20.5 })));
  const response = await handle({ type: MESSAGE_TYPES.update, patch: { [KEYS.text]: "After import" } });
  assert.deepEqual([response.ok, response.superseded, response.generation], [true, undefined, 1]);
  assert.deepEqual([storage.data[KEYS.text], storage.data[KEYS.threshold]], ["After import", 20.5]);
});

test("messages with an unknown target, session, or id are ignored", async () => {
  const { openPopup, storage, store, thresholdDrafts } = await setup();
  const popup = openPopup();

  popup.draft({ scope: "site", hostname: "bad host" }, 3);
  popup.draft({ scope: "elsewhere" }, 3);
  popup.port.deliver({ type: DRAFT.draft, target: GLOBAL, id: 1, value: 3, generation: 0 });
  popup.port.deliver({ type: DRAFT.draft, session: popup.sessionId, target: GLOBAL, id: 0.5, value: 3, generation: 0 });
  popup.port.deliver({ type: "commit", session: popup.sessionId, target: GLOBAL, id: 9, value: 3 });
  assert.equal(thresholdDrafts.pendingCount(), 0);
  popup.close();
  await settle(store);
  assert.equal(storage.setCalls.length, 0);
});

// ── Session generation failures and overlapping imports ─────────────────────

function createControlledSessionArea({ getFailures = 0, persistentGetFailure = false, setFailures = 0 } = {}) {
  const values = {};
  const setCalls = [];
  let heldSet = null;
  return {
    values,
    setCalls,
    holdNextSet() {
      heldSet = { release: null, applied: false };
      return heldSet;
    },
    async get(key) {
      if (persistentGetFailure || getFailures > 0) {
        getFailures = Math.max(0, getFailures - 1);
        throw new Error("storage.session.get failed");
      }
      return Object.prototype.hasOwnProperty.call(values, key) ? { [key]: values[key] } : {};
    },
    async set(next) {
      setCalls.push(structuredClone(next));
      if (setFailures > 0) {
        setFailures -= 1;
        throw new Error("storage.session.set failed");
      }
      // The value is recorded at once; only its confirmation may be held.
      Object.assign(values, structuredClone(next));
      if (heldSet) {
        const held = heldSet;
        heldSet = null;
        held.applied = true;
        await new Promise((resolve) => {
          held.release = resolve;
        });
      }
    },
  };
}

async function waitFor(predicate) {
  for (let turn = 0; turn < 50 && !predicate(); turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(predicate(), true);
}

test("a draft from before an import is rejected after a restart whose first counter read fails", async () => {
  const session = createControlledSessionArea();
  const { openPopup, handle, storage } = await setup({ session });
  const popup = openPopup();
  const delayed = popup.draftMessage(GLOBAL, 12, 0);
  const imported = defaults({ [KEYS.threshold]: 20.5 });
  assert.equal((await handle(importMessage(imported))).ok, true);
  assert.deepEqual(session.values, { [SETTINGS_GENERATION_KEY]: 1 });

  // The worker restarts; its first storage.session read fails, later ones work.
  const flaky = createControlledSessionArea({ getFailures: 1 });
  Object.assign(flaky.values, session.values);
  const restarted = startBackground(storage, flaky);
  const port = createManualPort();
  restarted.thresholdDrafts.connect(port.port);
  port.deliver(delayed);
  port.disconnect();
  await settle(restarted.store);

  assert.deepEqual(writtenThresholds(storage), [20.5]);
  assert.deepEqual(storage.data, imported);
  assert.equal(restarted.store.generation, 1, "the store recovers the real counter");
});

test("after a failed counter read, the next read recovers and validates edits against it", async () => {
  const session = createControlledSessionArea({ getFailures: 1 });
  session.values[SETTINGS_GENERATION_KEY] = 3;
  const { handle, storage, loaded } = await setup({ session });
  assert.equal(loaded.ok, true, "settings still load while the counter is unreadable");
  assert.equal(loaded.generation, null, "an unverified counter is not reported as a generation");

  const stale = await handle({ type: MESSAGE_TYPES.update, patch: { [KEYS.threshold]: 12 }, generation: 0 });
  assert.deepEqual([stale.superseded, stale.generation], [true, 3]);
  const current = await handle({ type: MESSAGE_TYPES.update, patch: { [KEYS.threshold]: 13 }, generation: 3 });
  assert.deepEqual([current.ok, current.superseded, current.generation], [true, undefined, 3]);
  assert.deepEqual(writtenThresholds(storage), [13]);
});

test("a persistently unreadable counter blocks generation-sensitive writes but not other settings", async () => {
  const session = createControlledSessionArea({ persistentGetFailure: true });
  const { openPopup, handle, storage, store, broadcasts } = await setup({ session });

  const commit = await handle({ type: MESSAGE_TYPES.update, patch: { [KEYS.threshold]: 12 }, generation: 0 });
  assert.deepEqual([commit.ok, commit.error, commit.generation], [false, "SETTINGS_GENERATION_UNAVAILABLE", null]);
  const popup = openPopup();
  popup.draft(GLOBAL, 12, 0);
  popup.close();
  await settle(store);
  const imported = await handle(importMessage(defaults({ [KEYS.threshold]: 20.5 })));
  assert.deepEqual([imported.ok, imported.error], [false, "SETTINGS_GENERATION_UNAVAILABLE"]);
  assert.deepEqual(broadcasts, []);
  assert.equal(storage.setCalls.length, 0, "no threshold edit or import is accepted unverified");

  const text = await handle({ type: MESSAGE_TYPES.update, patch: { [KEYS.text]: "Still usable" } });
  assert.equal(text.ok, true);
  assert.equal((await handle({ type: MESSAGE_TYPES.get })).ok, true);
  assert.equal(storage.data[KEYS.text], "Still usable");
});

// A popup that opened while the counter could not be read knows no generation.
// Its edits are refused openly, never taken as superseded, and a write retry
// cannot turn the refusal into a save of the old value.
test("an edit begun without a known generation is refused, not superseded, once the counter reads", async () => {
  const session = createControlledSessionArea({ getFailures: 1 });
  const { handle, storage, store, openPopup, loaded } = await setup({ session, initial: defaults() });
  assert.deepEqual([loaded.ok, loaded.generation], [true, null]);

  const refused = await handle({ type: MESSAGE_TYPES.update, patch: { [KEYS.threshold]: 12 }, generation: null });
  assert.deepEqual(
    [refused.ok, refused.error, refused.superseded, refused.settings[KEYS.threshold]],
    [false, "SETTINGS_GENERATION_UNAVAILABLE", undefined, 7]
  );
  const site = await handle(openPopup().commitMessage(SITE, 9, null));
  assert.equal(site.error, "SETTINGS_GENERATION_UNAVAILABLE");
  const popup = openPopup();
  popup.draft(GLOBAL, 12, null);
  popup.close();
  await settle(store);

  const retried = await handle({ type: MESSAGE_TYPES.retry, phase: "write" });
  assert.deepEqual([retried.ok, retried.error], [false, "SETTINGS_WRITE_NOT_PENDING"]);
  assert.equal(storage.setCalls.length, 0, "neither the refused edits nor the retry write anything");

  // A fresh read reports the generation, and the edit made again applies.
  const reread = await handle({ type: MESSAGE_TYPES.get, retry: true });
  assert.deepEqual([reread.ok, reread.generation], [true, 0]);
  assert.equal((await handle({ type: MESSAGE_TYPES.update, patch: { [KEYS.threshold]: 12 }, generation: 0 })).ok, true);
  assert.deepEqual(writtenThresholds(storage), [12]);
});

test("a counter lost after the popup opened refuses its edit until a read recovers it", async () => {
  const session = createControlledSessionArea();
  const { storage, openPopup, loaded } = await setup({ session });
  assert.equal(loaded.generation, 0);

  // The worker restarts; its counter reads fail twice: on its first settings
  // read and on the commit. The popup still names generation 0.
  const flaky = createControlledSessionArea({ getFailures: 2 });
  const restarted = startBackground(storage, flaky);
  const commit = openPopup().commitMessage(GLOBAL, 12, 0);
  const refused = await restarted.handle(commit);
  assert.deepEqual([refused.ok, refused.error, refused.generation], [false, "SETTINGS_GENERATION_UNAVAILABLE", null]);
  const retried = await restarted.handle({ type: MESSAGE_TYPES.retry, phase: "write" });
  assert.equal(retried.error, "SETTINGS_WRITE_NOT_PENDING");
  assert.equal(storage.setCalls.length, 0);

  const reread = await restarted.handle({ type: MESSAGE_TYPES.get, retry: true });
  assert.deepEqual([reread.ok, reread.generation, reread.settings[KEYS.threshold]], [true, 0, 7]);
  assert.equal((await restarted.handle(openPopup().commitMessage(GLOBAL, 12, 0))).ok, true);
  assert.deepEqual(writtenThresholds(storage), [12]);
});

test("a counter that has never been written is a successful read of generation zero", async () => {
  const session = createControlledSessionArea();
  const { handle, loaded, storage } = await setup({ session });
  assert.equal(loaded.generation, 0);
  assert.equal((await handle({ type: MESSAGE_TYPES.update, patch: { [KEYS.threshold]: 12 }, generation: 0 })).ok, true);
  assert.deepEqual(writtenThresholds(storage), [12]);
});

test("an import whose counter cannot be recorded fails before anything changes", async () => {
  const session = createControlledSessionArea({ setFailures: 1 });
  const { openPopup, handle, storage, store, broadcasts } = await setup({ session });
  const popup = openPopup();
  popup.draft(GLOBAL, 12, 0);

  const failed = await handle(importMessage(defaults({ [KEYS.threshold]: 20.5 })));
  assert.deepEqual([failed.ok, failed.error, failed.generation], [false, "STORAGE_WRITE_FAILED", 0]);
  assert.deepEqual([storage.setCalls.length, store.getState()[KEYS.threshold], broadcasts], [0, DEFAULT_THRESHOLD, []]);

  popup.close();
  await settle(store);
  assert.deepEqual(writtenThresholds(storage), [12], "the draft still commits after the failed import");
  const retried = await handle(importMessage(defaults({ [KEYS.threshold]: 20.5 })));
  assert.deepEqual([retried.ok, retried.generation, session.values[SETTINGS_GENERATION_KEY]], [true, 1, 1]);
});

test("an import whose settings write fails returns the counter it reserved", async () => {
  const session = createControlledSessionArea();
  const { handle, storage, broadcasts } = await setup({ session, storageOptions: { setFailures: 1 } });
  const failed = await handle(importMessage(defaults({ [KEYS.threshold]: 20.5 })));
  assert.deepEqual([failed.ok, failed.generation], [false, 0]);
  assert.deepEqual(session.values, { [SETTINGS_GENERATION_KEY]: 0 });
  assert.deepEqual(broadcasts, []);
  assert.equal(storage.data[KEYS.threshold], DEFAULT_THRESHOLD);
});

test("overlapping imports are rejected until the first one is fully recorded", async () => {
  const session = createControlledSessionArea();
  const { handle, storage, broadcasts } = await setup({ session });
  const first = defaults({ [KEYS.threshold]: 20.5 });
  const second = defaults({ [KEYS.threshold]: 30 });

  const held = session.holdNextSet();
  const importingFirst = handle(importMessage(first));
  await waitFor(() => held.applied);
  const overlapping = await handle(importMessage(second));
  assert.deepEqual([overlapping.ok, overlapping.error], [false, "SETTINGS_REPLACE_PENDING"]);

  held.release();
  const firstResponse = await importingFirst;
  const secondResponse = await handle(importMessage(second));
  assert.deepEqual(
    [firstResponse.settings[KEYS.threshold], firstResponse.generation, secondResponse.settings[KEYS.threshold], secondResponse.generation],
    [20.5, 1, 30, 2],
    "each response pairs its own snapshot with its own generation"
  );
  assert.deepEqual(
    broadcasts.map(({ settings, generation }) => [settings[KEYS.threshold], generation]),
    [[20.5, 1], [30, 2]]
  );
  assert.deepEqual([storage.data[KEYS.threshold], session.values[SETTINGS_GENERATION_KEY]], [30, 2]);
  assert.deepEqual(session.setCalls.map((call) => call[SETTINGS_GENERATION_KEY]), [1, 2], "the counter never regresses");
});

test("threshold edits wait out a pending import and then meet its generation", async () => {
  const session = createControlledSessionArea();
  const { handle, storage } = await setup({ session });
  const held = session.holdNextSet();
  const importing = handle(importMessage(defaults({ [KEYS.threshold]: 20.5 })));
  await waitFor(() => held.applied);
  const during = await handle({ type: MESSAGE_TYPES.update, patch: { [KEYS.threshold]: 12 }, generation: 0 });
  assert.deepEqual([during.ok, during.error], [false, "SETTINGS_REPLACE_PENDING"]);
  held.release();
  await importing;
  const after = await handle({ type: MESSAGE_TYPES.update, patch: { [KEYS.threshold]: 12 }, generation: 0 });
  assert.equal(after.superseded, true);
  assert.deepEqual(writtenThresholds(storage), [20.5]);
});
