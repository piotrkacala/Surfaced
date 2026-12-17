"use strict";

const assert = require("node:assert/strict");
const { describe, test } = require("node:test");
const {
  MESSAGE_TYPES,
  READ_ATTEMPT_TIMEOUT_MS,
  READ_RETRY_DELAYS_MS,
  RESUME_COUNT_KEY,
  SESSION_KEY,
  createSessionPauseController,
  createSessionStateReader,
  parseSessionState,
} = require("../shared/session-pause.js");
const { STORAGE_KEYS } = require("../shared/settings.js");

function createSessionStorage(initial = {}, { getFailures = 0, setFailures = 0 } = {}) {
  const data = { ...initial };
  const getCalls = [];
  const setCalls = [];

  return {
    data,
    getCalls,
    setCalls,
    async get(key) {
      getCalls.push(key);
      if (getFailures > 0) {
        getFailures -= 1;
        throw new Error("session get failed");
      }
      const keys = Array.isArray(key) ? key : [key];
      return Object.fromEntries(keys
        .filter((entry) => Object.prototype.hasOwnProperty.call(data, entry))
        .map((entry) => [entry, data[entry]]));
    },
    async set(values) {
      setCalls.push({ ...values });
      if (setFailures > 0) {
        setFailures -= 1;
        throw new Error("session set failed");
      }
      Object.assign(data, values);
    },
  };
}

function createHarness(storage, { rejectingTabId = null, queryFailure = false } = {}) {
  const tabMessages = [];
  const badgeCalls = [];
  const runtimeMessages = [];
  const tabs = [{ id: 1 }, { id: 2 }, { id: 3 }, { url: "about:config" }];

  const controller = createSessionPauseController({
    storageArea: storage,
    tabsApi: {
      async query() {
        if (queryFailure) throw new Error("tabs unavailable");
        return tabs;
      },
      async sendMessage(tabId, message) {
        tabMessages.push({ tabId, message });
        if (tabId === rejectingTabId) throw new Error("no receiver");
      },
    },
    actionApi: {
      async setBadgeText(details) {
        badgeCalls.push(details);
      },
    },
    runtimeApi: {
      async sendMessage(message) {
        runtimeMessages.push(message);
      },
    },
  });

  return { badgeCalls, controller, runtimeMessages, tabMessages };
}

describe("session pause background controller", () => {
  test("empty session storage starts unpaused without writing persistent state", async () => {
    const storage = createSessionStorage();
    const { controller } = createHarness(storage);

    assert.deepEqual(await controller.handleMessage({ type: MESSAGE_TYPES.get }), {
      ok: true,
      paused: false,
      resumeCount: 0,
    });
    assert.deepEqual(storage.getCalls, [[SESSION_KEY, RESUME_COUNT_KEY]]);
    assert.deepEqual(storage.setCalls, []);
    assert.equal(STORAGE_KEYS.includes(SESSION_KEY), false);
    assert.equal(STORAGE_KEYS.includes(RESUME_COUNT_KEY), false);
  });

  test("pause reaches every existing tab, clears badges, and tolerates a missing receiver", async () => {
    const storage = createSessionStorage();
    const { badgeCalls, controller, runtimeMessages, tabMessages } = createHarness(storage, {
      rejectingTabId: 2,
    });

    const response = await controller.handleMessage({
      type: MESSAGE_TYPES.set,
      paused: true,
    });

    assert.deepEqual(response, { ok: true, paused: true, resumeCount: 0 });
    assert.equal(storage.data[SESSION_KEY], true);
    assert.deepEqual(tabMessages.map(({ tabId }) => tabId), [1, 2, 3]);
    assert.deepEqual(badgeCalls, [
      { text: "", tabId: 1 },
      { text: "", tabId: 2 },
      { text: "", tabId: 3 },
    ]);
    tabMessages.forEach(({ message }) => {
      assert.deepEqual(message, { type: MESSAGE_TYPES.changed, paused: true, resumeCount: 0 });
    });
    assert.deepEqual(runtimeMessages, [{ type: MESSAGE_TYPES.changed, paused: true, resumeCount: 0 }]);
  });

  test("a new content script queries the same paused state and manual resume broadcasts false", async () => {
    const storage = createSessionStorage({ [SESSION_KEY]: true });
    const { controller, tabMessages } = createHarness(storage);

    assert.deepEqual(await controller.handleMessage({ type: MESSAGE_TYPES.get }), {
      ok: true,
      paused: true,
      resumeCount: 0,
    });

    assert.deepEqual(await controller.handleMessage({
      type: MESSAGE_TYPES.set,
      paused: false,
    }), { ok: true, paused: false, resumeCount: 1 });
    assert.equal(storage.data[SESSION_KEY], false);
    assert.equal(tabMessages.every(({ message }) => message.paused === false), true);
  });

  test("only a real resume increments the persisted resume count", async () => {
    const storage = createSessionStorage();
    const { controller, tabMessages } = createHarness(storage);
    const setPaused = async (paused) => (
      await controller.handleMessage({ type: MESSAGE_TYPES.set, paused })
    ).resumeCount;

    assert.equal(await setPaused(false), 0, "resuming an active session is not a resume");
    assert.equal(await setPaused(true), 0);
    assert.equal(await setPaused(true), 0, "pausing again changes nothing");
    assert.equal(await setPaused(false), 1);
    assert.equal(await setPaused(false), 1, "a repeated resume does not start another cycle");
    assert.equal(await setPaused(true), 1);
    assert.equal(await setPaused(false), 2);
    assert.equal(storage.data[RESUME_COUNT_KEY], 2);
    assert.deepEqual(tabMessages.at(-1).message, {
      type: MESSAGE_TYPES.changed,
      paused: false,
      resumeCount: 2,
    });
  });

  test("a restarted background continues the resume count from storage.session", async () => {
    const storage = createSessionStorage({ [SESSION_KEY]: true, [RESUME_COUNT_KEY]: 4 });
    const { controller } = createHarness(storage);

    assert.deepEqual(await controller.handleMessage({
      type: MESSAGE_TYPES.set,
      paused: false,
    }), { ok: true, paused: false, resumeCount: 5 });
    assert.deepEqual(storage.setCalls, [{ [SESSION_KEY]: false, [RESUME_COUNT_KEY]: 5 }]);

    for (const invalid of [-1, 1.5, "3", null]) {
      const invalidStorage = createSessionStorage({ [SESSION_KEY]: false, [RESUME_COUNT_KEY]: invalid });
      assert.equal((await createHarness(invalidStorage).controller.getState()).resumeCount, 0);
    }
  });

  test("a change after a background restart fails explicitly when the state cannot be read", async () => {
    const storage = createSessionStorage({ [SESSION_KEY]: true, [RESUME_COUNT_KEY]: 4 }, { getFailures: 1 });
    const { controller, tabMessages } = createHarness(storage);

    assert.deepEqual(await controller.handleMessage({
      type: MESSAGE_TYPES.set,
      paused: false,
    }), { ok: false, error: "SESSION_STORAGE_READ_FAILED" });
    assert.deepEqual(storage.setCalls, []);
    assert.deepEqual(tabMessages, []);
  });

  test("a tab-query failure cannot roll back a successful session state change", async () => {
    const storage = createSessionStorage();
    const { controller, runtimeMessages } = createHarness(storage, { queryFailure: true });

    assert.deepEqual(await controller.handleMessage({
      type: MESSAGE_TYPES.set,
      paused: true,
    }), { ok: true, paused: true, resumeCount: 0 });
    assert.equal(storage.data[SESSION_KEY], true);
    assert.deepEqual(runtimeMessages, [{ type: MESSAGE_TYPES.changed, paused: true, resumeCount: 0 }]);
  });

  test("storage.session read and write failures are explicit and have no local fallback", async () => {
    const readStorage = createSessionStorage({}, { getFailures: 1 });
    const readHarness = createHarness(readStorage);
    assert.deepEqual(await readHarness.controller.handleMessage({ type: MESSAGE_TYPES.get }), {
      ok: false,
      error: "SESSION_STORAGE_READ_FAILED",
    });
    assert.deepEqual(readStorage.setCalls, []);

    const writeStorage = createSessionStorage({}, { setFailures: 1 });
    const writeHarness = createHarness(writeStorage);
    assert.deepEqual(await writeHarness.controller.handleMessage({
      type: MESSAGE_TYPES.set,
      paused: true,
    }), {
      ok: false,
      error: "SESSION_STORAGE_WRITE_FAILED",
    });
    assert.equal(Object.prototype.hasOwnProperty.call(writeStorage.data, SESSION_KEY), false);
    assert.deepEqual(writeHarness.tabMessages, []);
  });

  for (const lifecycle of ["browser restart", "extension reload", "extension update"]) {
    test(`${lifecycle} starts with a fresh unpaused session area`, async () => {
      const oldArea = createSessionStorage({ [SESSION_KEY]: true });
      const oldController = createHarness(oldArea).controller;
      assert.equal((await oldController.getState()).paused, true);

      // The browser owns the lifecycle of storage.session. Each lifecycle event
      // provides a new empty area; the controller never copies from storage.local.
      const freshArea = createSessionStorage();
      const freshController = createHarness(freshArea).controller;
      assert.equal((await freshController.getState()).paused, false);
      assert.deepEqual(freshArea.setCalls, []);
    });
  }
});

// Timers run only when a test says so, in the order they were set.
function createScheduler() {
  const timers = new Map();
  const delays = [];
  let nextId = 1;

  return {
    delays,
    setTimer(callback, delay) {
      const id = nextId;
      nextId += 1;
      timers.set(id, callback);
      delays.push(delay);
      return id;
    },
    clearTimer(id) {
      timers.delete(id);
    },
    get size() {
      return timers.size;
    },
    runNext() {
      const [id, callback] = timers.entries().next().value;
      timers.delete(id);
      callback();
    },
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

// Lets every pending promise reaction run.
const settle = () => new Promise((resolve) => setImmediate(resolve));

function createReaderHarness(replies, options = {}) {
  const scheduler = createScheduler();
  const states = [];
  const failures = [];
  let requests = 0;
  const reader = createSessionStateReader({
    request() {
      const reply = replies[Math.min(requests, replies.length - 1)];
      requests += 1;
      return typeof reply === "function" ? reply() : reply;
    },
    onState: (state, reason) => states.push({ ...state, reason }),
    onFailure: (error, details) => failures.push({ code: error.code ?? error.message, ...details }),
    setTimer: scheduler.setTimer,
    clearTimer: scheduler.clearTimer,
    ...options,
  });

  return {
    failures,
    reader,
    get requests() {
      return requests;
    },
    scheduler,
    states,
  };
}

describe("content-script session state reader", () => {
  // The attempt arms its timeout when it starts, so the timer list is no
  // longer empty. The guarantee is unchanged: no timer has to fire before the
  // answer applies, and the answer clears the timeout.
  test("a successful first read applies at once and clears its timeout", async () => {
    const harness = createReaderHarness([Promise.resolve({ ok: true, paused: true, resumeCount: 2 })]);

    harness.reader.start("session-startup");
    assert.equal(harness.reader.pending, true);
    await settle();

    assert.deepEqual(harness.states, [{ paused: true, resumeCount: 2, reason: "session-startup" }]);
    assert.deepEqual(harness.failures, []);
    assert.deepEqual(harness.scheduler.delays, [READ_ATTEMPT_TIMEOUT_MS]);
    assert.equal(harness.scheduler.size, 0, "no timer is left waiting");
    assert.equal(harness.reader.pending, false);
  });

  test("failed reads retry after 100, 300 and 1000 ms, then stop", async () => {
    const harness = createReaderHarness([Promise.resolve({ ok: false, error: "SESSION_STORAGE_READ_FAILED" })]);

    harness.reader.start("session-startup");
    await settle();
    for (let retry = 0; retry < 3; retry += 1) {
      assert.equal(harness.scheduler.size, 1, "one retry waits at a time");
      harness.scheduler.runNext();
      await settle();
    }

    assert.deepEqual(READ_RETRY_DELAYS_MS, [100, 300, 1000]);
    // Each attempt arms its timeout first; an explicit failure clears it, so
    // only the retry delays, unchanged, are left to run.
    assert.deepEqual(harness.scheduler.delays, [2000, 100, 2000, 300, 2000, 1000, 2000]);
    assert.equal(harness.requests, 4);
    assert.equal(harness.scheduler.size, 0, "no polling after the last attempt");
    assert.deepEqual(harness.failures.map(({ attempt, final }) => [attempt, final]), [
      [1, false],
      [2, false],
      [3, false],
      [4, true],
    ]);
    assert.equal(harness.failures[0].code, "SESSION_STORAGE_READ_FAILED");
    assert.deepEqual(harness.states, []);
    assert.equal(harness.reader.pending, false, "a new series may start later");
  });

  test("rejected, thrown, malformed and missing replies are failures", async () => {
    const harness = createReaderHarness([
      () => Promise.reject(new Error("Could not establish connection")),
      () => {
        throw new Error("Extension context invalidated");
      },
      Promise.resolve({ ok: true, resumeCount: 1 }),
      Promise.resolve(undefined),
    ]);

    harness.reader.start("session-startup");
    await settle();
    while (harness.scheduler.size > 0) {
      harness.scheduler.runNext();
      await settle();
    }

    assert.deepEqual(harness.failures.map(({ code }) => code), [
      "Could not establish connection",
      "Extension context invalidated",
      "SESSION_STATE_MALFORMED",
      "SESSION_STATE_UNAVAILABLE",
    ]);
    assert.deepEqual(harness.states, []);
  });

  test("a retry that succeeds ends the series with the verified state", async () => {
    const harness = createReaderHarness([
      Promise.resolve({ ok: true, paused: "yes" }),
      Promise.resolve({ ok: true, paused: false, resumeCount: -1 }),
    ]);

    harness.reader.start("session-restore");
    await settle();
    harness.scheduler.runNext();
    await settle();

    assert.deepEqual(harness.states, [{ paused: false, resumeCount: null, reason: "session-restore" }]);
    assert.equal(harness.failures.length, 1);
    assert.equal(harness.scheduler.size, 0);
    assert.equal(harness.reader.pending, false);
  });

  test("cancel ignores a reply on its way and clears a waiting retry", async () => {
    const late = deferred();
    const inFlight = createReaderHarness([late.promise]);
    inFlight.reader.start("session-startup");
    inFlight.reader.cancel();
    assert.equal(inFlight.reader.pending, false);
    late.resolve({ ok: true, paused: false, resumeCount: 0 });
    await settle();
    assert.deepEqual(inFlight.states, []);
    assert.deepEqual(inFlight.failures, []);

    const waiting = createReaderHarness([Promise.resolve({ ok: false })]);
    waiting.reader.start("session-startup");
    await settle();
    assert.equal(waiting.scheduler.size, 1);
    waiting.reader.cancel();
    assert.equal(waiting.scheduler.size, 0);
    await settle();
    assert.equal(waiting.requests, 1);
  });

  test("a new series supersedes an older one, whatever order the replies arrive in", async () => {
    const older = deferred();
    const newer = deferred();
    const olderFailure = deferred();
    const unanswered = deferred();
    const harness = createReaderHarness([
      () => older.promise,
      () => newer.promise,
      () => olderFailure.promise,
      () => unanswered.promise,
    ]);

    harness.reader.start("session-startup");
    harness.reader.start("session-restore");
    newer.resolve({ ok: true, paused: true, resumeCount: 3 });
    await settle();
    older.resolve({ ok: true, paused: false, resumeCount: 3 });
    await settle();
    assert.deepEqual(harness.states, [{ paused: true, resumeCount: 3, reason: "session-restore" }]);

    // A failure from a superseded series neither reports nor schedules.
    harness.reader.start("session-visible");
    harness.reader.start("session-restore");
    olderFailure.resolve({ ok: false });
    await settle();
    assert.deepEqual(harness.failures, []);
    // Only the unanswered newest attempt's timeout waits; no retry was added.
    assert.equal(harness.scheduler.size, 1);
    assert.equal(harness.scheduler.delays.at(-1), READ_ATTEMPT_TIMEOUT_MS);
  });

  test("a hung attempt times out after 2 s and the retry answers", async () => {
    const hung = deferred();
    const harness = createReaderHarness([
      () => hung.promise,
      Promise.resolve({ ok: true, paused: true, resumeCount: 1 }),
    ]);

    harness.reader.start("session-startup");
    await settle();
    assert.deepEqual(harness.scheduler.delays, [READ_ATTEMPT_TIMEOUT_MS]);
    assert.equal(harness.requests, 1);

    harness.scheduler.runNext();
    await settle();
    assert.deepEqual(harness.failures.map(({ code, attempt, final }) => [code, attempt, final]), [
      ["SESSION_STATE_TIMEOUT", 1, false],
    ]);
    assert.deepEqual(harness.scheduler.delays, [READ_ATTEMPT_TIMEOUT_MS, 100]);

    harness.scheduler.runNext();
    await settle();
    assert.deepEqual(harness.states, [{ paused: true, resumeCount: 1, reason: "session-startup" }]);
    assert.equal(harness.scheduler.size, 0);
    assert.equal(harness.reader.pending, false);
  });

  test("hung attempts end the series after four timeouts, at most 9.4 s", async () => {
    const harness = createReaderHarness([() => new Promise(() => { })]);

    harness.reader.start("session-restore");
    await settle();
    let elapsed = 0;
    while (harness.scheduler.size > 0) {
      elapsed += harness.scheduler.delays.at(-1);
      harness.scheduler.runNext();
      await settle();
    }

    assert.equal(harness.requests, 4);
    assert.equal(elapsed, 4 * READ_ATTEMPT_TIMEOUT_MS + 100 + 300 + 1000);
    assert.deepEqual(harness.failures.map(({ code }) => code), Array(4).fill("SESSION_STATE_TIMEOUT"));
    assert.equal(harness.failures.at(-1).final, true);
    assert.equal(harness.reader.pending, false, "a lifecycle event may start a new series");
    harness.reader.start("session-visible");
    assert.equal(harness.requests, 4, "the request starts after a microtask");
    await settle();
    assert.equal(harness.requests, 5);
  });

  test("a late success from a timed-out attempt is ignored, before and after a newer answer", async () => {
    const first = deferred();
    const second = deferred();
    const harness = createReaderHarness([() => first.promise, () => second.promise]);

    harness.reader.start("session-restore");
    await settle();
    harness.scheduler.runNext();
    await settle();
    // While the retry waits, the timed-out attempt answers.
    first.resolve({ ok: true, paused: false, resumeCount: 0 });
    await settle();
    assert.deepEqual(harness.states, []);
    assert.equal(harness.scheduler.size, 1, "the retry still waits");

    harness.scheduler.runNext();
    second.resolve({ ok: true, paused: true, resumeCount: 0 });
    await settle();
    assert.deepEqual(harness.states, [{ paused: true, resumeCount: 0, reason: "session-restore" }]);
  });

  test("a late rejection from a timed-out attempt neither reports nor schedules", async () => {
    const first = deferred();
    const harness = createReaderHarness([() => first.promise, () => new Promise(() => { })]);

    harness.reader.start("session-startup");
    await settle();
    harness.scheduler.runNext();
    await settle();
    harness.scheduler.runNext();
    await settle();
    assert.equal(harness.requests, 2);
    assert.equal(harness.failures.length, 1);

    first.reject(new Error("The message port closed before a response was received."));
    await settle();
    assert.equal(harness.failures.length, 1);
    assert.equal(harness.scheduler.size, 1, "only the second attempt's timeout waits");
    assert.equal(harness.scheduler.delays.at(-1), READ_ATTEMPT_TIMEOUT_MS);
  });

  test("cancel and a new series clear a waiting timeout", async () => {
    const hung = deferred();
    const harness = createReaderHarness([() => hung.promise, () => new Promise(() => { })]);

    harness.reader.start("session-startup");
    await settle();
    assert.equal(harness.scheduler.size, 1);
    harness.reader.cancel();
    assert.equal(harness.scheduler.size, 0, "a broadcast clears the timeout");
    hung.resolve({ ok: false });
    await settle();
    assert.deepEqual(harness.failures, []);
    assert.equal(harness.requests, 1);

    harness.reader.start("session-restore");
    await settle();
    harness.reader.start("session-restore");
    await settle();
    assert.equal(harness.scheduler.size, 1, "a restore leaves only its own timeout");
  });

  test("an error while applying an answer is reported instead of left unhandled", async () => {
    const reported = [];
    const harness = createReaderHarness([Promise.resolve({ ok: true, paused: false, resumeCount: 0 })], {
      onState() {
        throw new Error("apply failed");
      },
      reportError: (error) => reported.push(error.message),
    });

    harness.reader.start("session-startup");
    await settle();
    assert.deepEqual(reported, ["apply failed"]);
    assert.equal(harness.scheduler.size, 0);
    assert.deepEqual(harness.failures, [], "an apply error is not a read failure");
  });

  test("only a boolean pause flag makes a usable session state", () => {
    assert.deepEqual(parseSessionState({ paused: true, resumeCount: 4 }), { paused: true, resumeCount: 4 });
    assert.deepEqual(parseSessionState({ paused: false }), { paused: false, resumeCount: null });
    for (const resumeCount of [-1, 1.5, "2", null]) {
      assert.equal(parseSessionState({ paused: false, resumeCount }).resumeCount, null);
    }
    for (const value of [undefined, null, {}, { paused: "true" }, { paused: 1 }, { type: MESSAGE_TYPES.changed }]) {
      assert.equal(parseSessionState(value), null);
    }
  });
});
