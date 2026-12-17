"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { test } = require("node:test");
const settings = require("../shared/settings.js");
const settingsImportPage = require("../shared/settings-import/settings-import.js");

const { KEYS, MESSAGE_TYPES } = settings;

const importedSettings = {
  [KEYS.threshold]: 20.5,
  [KEYS.text]: "Imported local reminder",
  [KEYS.enabled]: false,
  [KEYS.disabledDomains]: ["quiet.example"],
  [KEYS.siteOverrides]: { "deep.example": 12 },
};

// The settings the background reports as current, unless a test says otherwise.
const currentSettings = {
  [KEYS.threshold]: 7,
  [KEYS.text]: "Time to look up",
  [KEYS.enabled]: true,
  [KEYS.disabledDomains]: ["news.example"],
  [KEYS.siteOverrides]: { "shop.example": 9 },
};

function envelope(overrides = {}) {
  return {
    format: settings.SETTINGS_EXPORT_FORMAT,
    formatVersion: settings.SETTINGS_EXPORT_FORMAT_VERSION,
    exportedAt: "2026-07-16T12:00:00.000Z",
    settings: importedSettings,
    ...overrides,
  };
}

function snapshot({ threshold = 7, text = "Time to look up", enabled = true, disabled = [], overrides = {} } = {}) {
  return settings.validateSettingsSnapshot({
    [KEYS.threshold]: threshold,
    [KEYS.text]: text,
    [KEYS.enabled]: enabled,
    [KEYS.disabledDomains]: disabled,
    [KEYS.siteOverrides]: overrides,
  });
}

function readLocale(locale) {
  return JSON.parse(fs.readFileSync(path.resolve(__dirname, `../shared/_locales/${locale}/messages.json`), "utf8"));
}

// Resolves $NAME$ placeholders the way browser.i18n does.
function formatMessage(entry, substitutions) {
  if (!entry) return "";
  return entry.message.replace(/\$([A-Z0-9_]+)\$/gi, (match, name) => {
    const content = entry.placeholders?.[name.toLowerCase()]?.content || "";
    const index = /^\$(\d+)$/.exec(content)?.[1];
    return index && substitutions[Number(index) - 1] !== undefined ? String(substitutions[Number(index) - 1]) : match;
  });
}

// A small stand-in for the DOM the import page touches. It keeps the browser
// rules the write lock builds on: a disabled control ignores click(), a label
// forwards an uncancelled click to its control, and a button activates on
// Enter and Space unless keydown is cancelled. Static markup is parsed flat by
// id; elements the page creates form a real tree. Real mouse, touch and
// keyboard input and layout are exercised in tests/browser-smoke.mjs.
class FakeElement {
  constructor(documentApi, tagName, attributeSource = "") {
    this.ownerDocument = documentApi;
    this.tagName = tagName.toUpperCase();
    this.attributes = new Map();
    for (const [, name, value] of attributeSource.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) {
      this.attributes.set(name, value ?? "");
    }
    this.listeners = new Map();
    this.dataset = {};
    this.childNodes = [];
    this.parentNode = null;
    this.ownText = "";
    this.className = this.attributes.get("class") || "";
    this.type = this.attributes.get("type") || "";
    this.value = "";
    this.files = null;
    this.disabled = false;
  }

  get id() { return this.getAttribute("id"); }
  get hidden() { return this.attributes.has("hidden"); }
  set hidden(value) {
    if (value) this.attributes.set("hidden", "");
    else this.attributes.delete("hidden");
  }

  get textContent() { return this.ownText + this.childNodes.map((child) => child.textContent).join(""); }
  set textContent(value) {
    this.childNodes.forEach((child) => { child.parentNode = null; });
    this.childNodes = [];
    this.ownText = String(value);
  }

  append(...nodes) {
    nodes.forEach((node) => {
      node.remove();
      node.parentNode = this;
      this.childNodes.push(node);
    });
  }

  replaceChildren(...nodes) {
    this.textContent = "";
    this.append(...nodes);
  }

  remove() {
    if (!this.parentNode) return;
    this.parentNode.childNodes = this.parentNode.childNodes.filter((child) => child !== this);
    this.parentNode = null;
  }

  contains(node) {
    for (let current = node; current; current = current.parentNode) {
      if (current === this) return true;
    }
    return false;
  }

  // Descendants the page created, by class name.
  findAll(className) {
    const found = [];
    const visit = (node) => node.childNodes.forEach((child) => {
      if (child.className.split(" ").includes(className)) found.push(child);
      visit(child);
    });
    visit(this);
    return found;
  }

  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  removeAttribute(name) { this.attributes.delete(name); }

  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(listener);
  }

  dispatch(type, properties = {}) {
    const event = {
      type,
      target: this,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      ...properties,
    };
    (this.listeners.get(type) || []).forEach((listener) => listener(event));
    return event;
  }

  focus() { this.ownerDocument.activeElement = this; }

  click() {
    if (this.disabled) return;
    if (this.dispatch("click").defaultPrevented) return;
    if (this.tagName === "LABEL") {
      this.ownerDocument.getElementById(this.getAttribute("for"))?.click();
    } else if (this.tagName === "INPUT" && this.getAttribute("type") === "file") {
      this.ownerDocument.fileChooserOpens += 1;
    }
  }

  press(key) {
    const keydown = this.dispatch("keydown", { key });
    if (!keydown.defaultPrevented && this.tagName === "BUTTON" && ["Enter", " "].includes(key)) this.click();
  }
}

function createImportDocument() {
  const elements = new Map();
  const documentApi = {
    activeElement: null,
    fileChooserOpens: 0,
    documentElement: { lang: "" },
    title: "",
    getElementById: (id) => elements.get(id) || null,
    createElement: (tagName) => new FakeElement(documentApi, tagName),
  };
  const root = new FakeElement(documentApi, "div", 'id="settingsImportRoot"');
  Object.defineProperty(root, "innerHTML", {
    set(html) {
      for (const [, tagName, attributes] of html.matchAll(/<([a-z][a-z0-9]*)\b([^>]*)>/gi)) {
        const element = new FakeElement(documentApi, tagName, attributes);
        if (element.id) elements.set(element.id, element);
      }
    },
  });
  elements.set(root.id, root);
  return documentApi;
}

// Mounts the real import page. Every runtime message stays pending until the
// test settles it, so a read or a write can be held open for as long as a test
// needs.
function mountImportPage({ locale = "en", handleMessage } = {}) {
  const messages = readLocale(locale);
  const missingMessages = [];
  const sent = [];
  const storageListeners = [];
  const documentApi = createImportDocument();
  const browserApi = {
    i18n: {
      getMessage(key, substitutions = []) {
        if (!messages[key]) missingMessages.push(key);
        return formatMessage(messages[key], substitutions);
      },
      getUILanguage: () => locale,
    },
    runtime: {
      sendMessage(message) {
        if (handleMessage) return handleMessage(message);
        const call = { message, settled: false };
        call.promise = new Promise((resolve, reject) => Object.assign(call, {
          resolve(value) { call.settled = true; resolve(value); },
          reject(error) { call.settled = true; reject(error); },
        }));
        sent.push(call);
        return call.promise;
      },
    },
    storage: {
      onChanged: { addListener: (listener) => storageListeners.push(listener) },
    },
  };
  const api = settingsImportPage.mountSettingsImportPage({ browserApi, documentApi });
  return {
    api,
    documentApi,
    el: (id) => documentApi.getElementById(id),
    messages,
    message: (key, ...substitutions) => formatMessage(messages[key], substitutions),
    missingMessages,
    sent,
    storageListenerCount: () => storageListeners.length,
    // Models a settings write elsewhere, such as in the popup.
    storageChanged(keys = [KEYS.threshold], area = "local") {
      const changes = Object.fromEntries(keys.map((key) => [key, { newValue: null }]));
      storageListeners.forEach((listener) => listener(changes, area));
    },
  };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

const isGet = (call) => call.message.type === MESSAGE_TYPES.get;
const isReplace = (call) => call.message.type === MESSAGE_TYPES.replace;
const pendingGets = (page) => page.sent.filter((call) => isGet(call) && !call.settled);
const replaceCalls = (page) => page.sent.filter(isReplace);

// Answers the oldest pending settings read.
async function answerGet(page, value = currentSettings, { ok = true } = {}) {
  const call = pendingGets(page)[0];
  assert.ok(call, "a settings read is pending");
  call.resolve(ok ? { ok: true, schemaVersion: 1, settings: value } : value);
  await settle();
  return call;
}

function backupFile(settingsOverrides = {}, { name = "surfaced-settings.json", exportedAt, deferred = false } = {}) {
  const source = JSON.stringify(envelope({
    settings: { ...importedSettings, ...settingsOverrides },
    ...(exportedAt ? { exportedAt } : {}),
  }));
  const file = { name, size: Buffer.byteLength(source) };
  if (deferred) {
    file.text = () => new Promise((resolve) => { file.release = () => resolve(source); });
  } else {
    file.text = async () => source;
  }
  return file;
}

function selectFile(page, file) {
  const input = page.el("settingsImportFile");
  input.files = [file];
  input.dispatch("change");
}

// Chooses a backup and, unless told otherwise, answers the comparison read.
async function chooseFile(page, settingsOverrides = {}, { current = currentSettings, answer = true, ...fileOptions } = {}) {
  selectFile(page, backupFile(settingsOverrides, fileOptions));
  await settle();
  if (answer && pendingGets(page).length > 0) await answerGet(page, current);
}

function visiblePanel(page) {
  const visible = ["importStart", "importPreview", "importSuccess"].filter((id) => !page.el(id).hidden);
  assert.equal(visible.length, 1, `exactly one import panel is visible: ${visible.join(", ")}`);
  return visible[0];
}

function writeLockState(page) {
  return {
    replace: page.el("replaceSettings").getAttribute("aria-disabled"),
    cancel: page.el("cancelImport").getAttribute("aria-disabled"),
    chooseOther: page.el("chooseOtherFileLabel").getAttribute("aria-disabled"),
    fileInputDisabled: page.el("settingsImportFile").disabled,
    replaceBusy: page.el("replaceSettings").getAttribute("aria-busy"),
    previewBusy: page.el("importPreview").getAttribute("aria-busy"),
    progress: page.el("importProgress").textContent,
  };
}

const UNLOCKED = Object.freeze({
  replace: null,
  cancel: null,
  chooseOther: null,
  fileInputDisabled: false,
  replaceBusy: null,
  previewBusy: null,
  progress: "",
});

function lockedState(page, progressKey = "settingsImportSaving") {
  return {
    replace: "true",
    cancel: "true",
    chooseOther: "true",
    fileInputDisabled: true,
    replaceBusy: "true",
    previewBusy: "true",
    progress: page.messages[progressKey].message,
  };
}

// The comparison as a reader sees it, row by row.
function comparisonView(page) {
  const row = (id) => (page.el(id).dataset.state === "changed"
    ? { status: page.el(`${id}Status`).textContent, now: page.el(`${id}Before`).textContent, after: page.el(`${id}After`).textContent }
    : { status: page.el(`${id}Status`).textContent, same: page.el(`${id}Same`).textContent });
  return {
    shown: !page.el("comparison").hidden,
    summary: page.el("comparisonSummary").textContent,
    threshold: row("changeThreshold"),
    text: row("changeText"),
    enabled: row("changeEnabled"),
    sites: row("changeSites"),
    breakdown: ["siteBreakdownRemoved", "siteBreakdownChanged", "siteBreakdownAdded"]
      .filter((id) => !page.el(id).hidden)
      .map((id) => page.el(id).textContent),
  };
}

function siteDetailRows(page) {
  return page.el("siteDetails").findAll("site-change").map((item) => item.childNodes.map((node) => node.textContent));
}

async function expandSiteDetails(page) {
  const toggle = page.el("siteDetailsToggle");
  assert.equal(toggle.hidden, false, "site changes can be expanded");
  toggle.press("Enter");
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  assert.equal(page.el("siteDetails").hidden, false);
}

test("persistent import page parses a valid file through the shared validator", async () => {
  const source = JSON.stringify(envelope());
  const parsed = await settingsImportPage.readSettingsFile({
    size: Buffer.byteLength(source),
    async text() { return source; },
  });

  assert.deepEqual(parsed.settings, importedSettings);
});

test("persistent import page rejects an oversized file before reading it", async () => {
  let reads = 0;
  await assert.rejects(
    settingsImportPage.readSettingsFile({
      size: settings.SETTINGS_IMPORT_MAX_BYTES + 1,
      async text() {
        reads += 1;
        return JSON.stringify(envelope());
      },
    }),
    (error) => error?.code === "IMPORT_FILE_TOO_LARGE"
  );
  assert.equal(reads, 0);
});

test("persistent import page translates file read and validation failures to localized message keys", async () => {
  await assert.rejects(
    settingsImportPage.readSettingsFile({
      size: 20,
      async text() { throw new Error("read failed"); },
    }),
    (error) => error?.code === "IMPORT_FILE_READ_FAILED"
  );

  assert.equal(settingsImportPage.importErrorMessageKey({ code: "IMPORT_JSON_INVALID" }), "settingsImportErrorJson");
  assert.equal(settingsImportPage.importErrorMessageKey({ code: "IMPORT_HOSTNAME_DUPLICATE" }), "settingsImportErrorDuplicateHost");
  assert.equal(settingsImportPage.importErrorMessageKey({ code: "IMPORT_THRESHOLD_INVALID" }), "settingsImportErrorValues");
  assert.equal(settingsImportPage.importErrorMessageKey({ code: "STORAGE_WRITE_FAILED" }), "settingsImportErrorWrite");
  assert.equal(
    settingsImportPage.importErrorMessageKey({ code: "SETTINGS_GENERATION_UNAVAILABLE" }),
    "settingsImportErrorWrite",
    "an import that cannot be numbered is a save failure, not a damaged file"
  );
  assert.equal(settingsImportPage.importErrorMessageKey({ code: "IMPORT_ENVELOPE_INVALID" }), "settingsImportErrorStructure");
});

test("popup import action uses explicit new-tab and same-tab platform modes", async () => {
  const popupModule = await import(pathToFileURL(path.resolve(__dirname, "../shared/popup/popup-core.mjs")).href);
  const created = [];
  const assigned = [];
  const browserApi = {
    runtime: { getURL: (value) => `moz-extension://surfaced/${value}` },
    tabs: { async create(details) { created.push(details); return { id: 3 }; } },
  };

  await popupModule.openSettingsImportPage({ mode: "new-tab", browserApi });
  await popupModule.openSettingsImportPage({
    mode: "same-tab",
    browserApi,
    locationApi: { assign(url) { assigned.push(url); } },
  });

  assert.deepEqual(created, [{
    url: "moz-extension://surfaced/settings-import/index.html",
    active: true,
  }]);
  assert.deepEqual(assigned, ["moz-extension://surfaced/settings-import/index.html"]);
});

test("popup no longer contains an active file picker or import processing state", () => {
  const popupSource = fs.readFileSync(path.resolve(__dirname, "../shared/popup/popup-core.mjs"), "utf8");
  assert.doesNotMatch(popupSource, /type:\s*["']file["']/);
  assert.doesNotMatch(popupSource, /pendingImportedSettings|parseSettingsImport|SETTINGS_IMPORT_MAX_BYTES/);
  assert.match(popupSource, /settingsImportPageOpenError/);
});

// ── Comparison model ────────────────────────────────────────────────────────

test("different backups with the same site counts name the sites that differ", () => {
  const current = snapshot({ disabled: ["a.example", "b.example"], overrides: { "c.example": 9, "d.example": 12 } });
  const imported = snapshot({ disabled: ["a.example", "e.example"], overrides: { "c.example": 9, "f.example": 12 } });
  const diff = settingsImportPage.compareSettings(current, imported);

  assert.equal(diff.sites.beforeCount, 4);
  assert.equal(diff.sites.afterCount, 4, "the totals alone look unchanged");
  assert.deepEqual(diff.sites.removed.map((entry) => entry.hostname), ["b.example", "d.example"]);
  assert.deepEqual(diff.sites.added.map((entry) => entry.hostname), ["e.example", "f.example"]);
  assert.deepEqual(diff.sites.changed, []);
  assert.equal(diff.sites.affected, 4);
  assert.equal(diff.identical, false);
  assert.deepEqual(diff.sites.removed[1], {
    hostname: "d.example",
    before: { disabled: false, threshold: 12 },
    after: { disabled: false, threshold: null },
  }, "the site that loses its override is identifiable");
});

test("a hostname with both rules counts once, and losing one rule is a change, not a removal", () => {
  const current = snapshot({
    disabled: ["both.example", "off.example", "flip.example"],
    overrides: { "both.example": 10, "flip.example": 4, "value.example": 5 },
  });
  const imported = snapshot({
    disabled: ["both.example", "flip.example"],
    overrides: { "flip.example": 6, "value.example": 5.5, "off.example": 3 },
  });
  const diff = settingsImportPage.compareSettings(current, imported);

  assert.equal(diff.sites.beforeCount, 4, "both.example and flip.example each count once");
  assert.equal(diff.sites.afterCount, 4);
  assert.deepEqual(diff.sites.removed, [], "no site loses all of its rules");
  assert.deepEqual(diff.sites.added, []);
  assert.deepEqual(diff.sites.changed, [
    { hostname: "both.example", before: { disabled: true, threshold: 10 }, after: { disabled: true, threshold: null } },
    { hostname: "flip.example", before: { disabled: true, threshold: 4 }, after: { disabled: true, threshold: 6 } },
    { hostname: "off.example", before: { disabled: true, threshold: null }, after: { disabled: false, threshold: 3 } },
    { hostname: "value.example", before: { disabled: false, threshold: 5 }, after: { disabled: false, threshold: 5.5 } },
  ]);
  assert.equal(diff.sites.affected, 4);
});

test("identical settings compare as identical", () => {
  const current = snapshot({ disabled: ["a.example"], overrides: { "a.example": 3 } });
  const diff = settingsImportPage.compareSettings(current, snapshot({ disabled: ["a.example"], overrides: { "a.example": 3 } }));
  assert.equal(diff.identical, true);
  assert.equal(diff.sites.affected, 0);
  assert.equal(diff.threshold.changed || diff.text.changed || diff.enabled.changed, false);
});

test("export dates follow the UI language and long text is cut between graphemes", () => {
  const exportedAt = "2026-11-28T17:42:00.000Z";
  const date = new Date(exportedAt);
  for (const locale of ["en", "pl", "fr"]) {
    assert.equal(
      settingsImportPage.formatExportDate(exportedAt, locale),
      new Intl.DateTimeFormat(locale, { dateStyle: "long", timeStyle: "short" }).format(date)
    );
  }
  assert.match(settingsImportPage.formatExportDate(exportedAt, "pl"), /listopada 2026/);
  assert.equal(settingsImportPage.formatExportDate("not a date", "en"), "not a date");

  const family = "👩‍👩‍👧";
  const shortened = settingsImportPage.shortenText(family.repeat(300), 280);
  assert.equal(shortened, `${family.repeat(280)}…`);
  assert.equal(settingsImportPage.shortenText("Short"), "Short");
});

test("confirmation replies are classified without guessing", () => {
  const outcome = settingsImportPage.confirmationOutcome;
  assert.deepEqual(outcome({ ok: true }), { kind: "applied" });
  assert.deepEqual(outcome({ ok: false, error: "SETTINGS_CHANGED" }), { kind: "changed" });
  assert.deepEqual(outcome({ ok: false, error: "STORAGE_WRITE_FAILED" }), { kind: "refused", messageKey: "settingsImportErrorWrite" });
  assert.deepEqual(outcome({ ok: false, error: "STORAGE_READ_FAILED" }), { kind: "refused", messageKey: "settingsImportErrorWrite" });
  assert.deepEqual(outcome({ ok: false, error: "IMPORT_HOSTNAME_INVALID" }), { kind: "refused", messageKey: "settingsImportErrorHostname" });
  assert.deepEqual(outcome({ ok: false, error: "IMPORT_SETTINGS_UNKNOWN_FIELDS" }), { kind: "refused", messageKey: "settingsImportErrorStructure" });
  for (const reply of [undefined, null, "ok", {}, { ok: "yes" }]) {
    assert.deepEqual(outcome(reply), { kind: "unknown" }, `${JSON.stringify(reply)} settles nothing`);
  }
  assert.equal(
    settingsImportPage.importErrorMessageKey(new Error("Could not establish connection. Receiving end does not exist.")),
    "settingsImportErrorWrite",
    "a transport error is never reported as a damaged backup"
  );
});

// ── Preview ─────────────────────────────────────────────────────────────────

test("the preview names the file and its export date and compares every setting with the current one", async () => {
  const page = mountImportPage();
  selectFile(page, backupFile({}, { name: "surfaced-settings-2026-11-28.json", exportedAt: "2026-11-28T17:42:00.000Z" }));
  await settle();

  assert.equal(visiblePanel(page), "importStart", "nothing is previewed before the current settings are known");
  assert.equal(page.el("importProgress").textContent, page.messages.settingsImportChecking.message);
  assert.deepEqual(page.sent.map((call) => call.message), [{ type: MESSAGE_TYPES.get, forImport: true }], "previewing only reads");

  await answerGet(page);
  assert.equal(visiblePanel(page), "importPreview");
  assert.equal(page.documentApi.activeElement, page.el("previewTitle"));
  assert.equal(page.el("previewEyebrow").textContent, "Not applied yet");
  assert.equal(page.el("previewEyebrow").hidden, false);
  assert.equal(page.el("backupFileName").textContent, "surfaced-settings-2026-11-28.json");
  assert.equal(page.el("backupExportedAt").textContent, `Exported ${settingsImportPage.formatExportDate("2026-11-28T17:42:00.000Z", "en")}`);
  assert.equal(page.el("importProgress").textContent, "");
  assert.deepEqual(comparisonView(page), {
    shown: true,
    summary: page.messages.settingsImportSummaryChanged.message,
    threshold: { status: "Changed", now: "7 screens", after: "20.5 screens" },
    text: { status: "Changed", now: "Time to look up", after: "Imported local reminder" },
    enabled: { status: "Changed", now: "Yes", after: "No" },
    sites: { status: "Changed", now: "2 sites", after: "2 sites" },
    breakdown: ["Removed: 2", "New: 2"],
  });
  assert.equal(page.el("siteDetailsToggle").getAttribute("aria-expanded"), "false");
  assert.equal(page.el("siteDetails").hidden, true);
  assert.equal(page.el("siteDetails").childNodes.length, 0, "collapsed details build no rows");
  assert.equal(page.el("replaceSettings").hidden, false);
  assert.equal(page.el("retryCheck").hidden, true);
  assert.equal(replaceCalls(page).length, 0);
  assert.deepEqual(page.missingMessages, []);
});

test("expanded site details explain every kind of site change", async () => {
  const page = mountImportPage();
  const current = snapshot({
    disabled: ["both.example", "gone.example", "video.example"],
    overrides: { "both.example": 10, "shop.example": 12, "video.example": 4 },
  });
  await chooseFile(page, {
    [KEYS.threshold]: 7,
    [KEYS.text]: "Time to look up",
    [KEYS.enabled]: true,
    [KEYS.disabledDomains]: ["both.example", "social.example"],
    [KEYS.siteOverrides]: { "docs.example": 9, "shop.example": 15, "video.example": 4 },
  }, { current });

  const view = comparisonView(page);
  assert.deepEqual(view.threshold, { status: "Unchanged", same: "7 screens" });
  assert.deepEqual(view.sites, { status: "Changed", now: "4 sites", after: "5 sites" });
  assert.deepEqual(view.breakdown, ["Removed: 1", "Changed: 3", "New: 2"]);

  await expandSiteDetails(page);
  assert.deepEqual(page.el("siteDetails").findAll("site-group__title").map((title) => title.textContent), [
    "Removed site settings (1)",
    "Changed site settings (3)",
    "New site settings (2)",
  ]);
  assert.deepEqual(siteDetailRows(page), [
    ["gone.example", "Becomes enabled"],
    ["both.example", "Stays disabled", "Custom threshold removed (now 10 screens)"],
    ["shop.example", "Custom threshold: now 12 screens, after import 15 screens"],
    ["video.example", "Becomes enabled", "Custom threshold stays 4 screens"],
    ["docs.example", "Custom threshold added: 9 screens"],
    ["social.example", "Becomes disabled"],
  ]);

  page.el("siteDetailsToggle").click();
  assert.equal(page.el("siteDetailsToggle").getAttribute("aria-expanded"), "false");
  assert.equal(page.el("siteDetails").hidden, true);
  assert.equal(page.el("siteDetails").childNodes.length, 0, "collapsing drops the rows again");
});

test("identical settings say so and offer no site details", async () => {
  const page = mountImportPage();
  await chooseFile(page, {}, { current: importedSettings });
  assert.deepEqual(comparisonView(page), {
    shown: true,
    summary: "This backup matches your current settings. Replacing them changes nothing.",
    threshold: { status: "Unchanged", same: "20.5 screens" },
    text: { status: "Unchanged", same: "Imported local reminder" },
    enabled: { status: "Unchanged", same: "No" },
    sites: { status: "Unchanged", same: "2 sites" },
    breakdown: [],
  });
  assert.equal(page.el("comparison").dataset.identical, "true");
  assert.equal(page.el("siteDetailsToggle").hidden, true);
  assert.equal(page.el("replaceSettings").hidden, false, "an identical backup can still be applied");
});

test("a large backup builds no rows while collapsed and shows every site in bounded batches", async () => {
  const page = mountImportPage();
  const count = 1300;
  const hostnames = Array.from({ length: count }, (_, index) => `h${String(index).padStart(4, "0")}.example`);
  await chooseFile(page, {
    [KEYS.disabledDomains]: hostnames,
    [KEYS.siteOverrides]: {},
  }, { current: snapshot() });

  assert.deepEqual(comparisonView(page).breakdown, ["New: 1,300"]);
  assert.equal(page.el("siteDetails").childNodes.length, 0);

  await expandSiteDetails(page);
  const { SITE_DETAILS_FIRST_BATCH: first, SITE_DETAILS_BATCH: batch } = settingsImportPage;
  assert.equal(siteDetailRows(page).length, first);
  let more = page.el("siteDetails").findAll("site-group__more")[0];
  assert.equal(more.textContent, `Show more (${(count - first).toLocaleString("en")} left)`);

  more.press("Enter");
  const rows = page.el("siteDetails").findAll("site-change");
  assert.equal(rows.length, first + batch);
  assert.equal(page.documentApi.activeElement, rows[first], "focus moves to the first newly shown site");
  assert.equal(rows[first].getAttribute("tabindex"), "-1");

  let clicks = 1;
  while ((more = page.el("siteDetails").findAll("site-group__more")[0])) {
    more.click();
    clicks += 1;
  }
  assert.equal(clicks, Math.ceil((count - first) / batch));
  assert.deepEqual(siteDetailRows(page).map(([hostname]) => hostname), hostnames, "every site is reachable, in order");
});

// ── Stale and failed reads ──────────────────────────────────────────────────

test("a quick second file wins even when the first one's reads finish later", async () => {
  const page = mountImportPage();
  const slowFile = backupFile({ [KEYS.threshold]: 3 }, { name: "old.json", deferred: true });
  selectFile(page, slowFile);
  await settle();
  selectFile(page, backupFile({ [KEYS.threshold]: 11 }, { name: "new.json" }));
  await settle();
  slowFile.release();
  await settle();

  assert.equal(pendingGets(page).length, 1, "the abandoned file never asks for a comparison");
  await answerGet(page);
  assert.equal(page.el("backupFileName").textContent, "new.json");
  assert.equal(comparisonView(page).threshold.after, "11 screens");

  // Two files whose comparison reads overlap: the older read answers last.
  selectFile(page, backupFile({ [KEYS.threshold]: 4 }, { name: "a.json" }));
  await settle();
  selectFile(page, backupFile({ [KEYS.threshold]: 5 }, { name: "b.json" }));
  await settle();
  const [readA, readB] = pendingGets(page);
  readB.resolve({ ok: true, settings: currentSettings });
  await settle();
  readA.resolve({ ok: true, settings: snapshot({ threshold: 99 }) });
  await settle();
  assert.equal(page.el("backupFileName").textContent, "b.json");
  assert.deepEqual(comparisonView(page).threshold, { status: "Changed", now: "7 screens", after: "5 screens" });
  assert.deepEqual(page.api.getPendingSettings()[KEYS.threshold], 5);

  // Cancelling while a comparison is pending drops it too.
  selectFile(page, backupFile({ [KEYS.threshold]: 6 }, { name: "c.json" }));
  await settle();
  page.el("cancelImport").click();
  await answerGet(page);
  assert.equal(visiblePanel(page), "importStart");
  assert.equal(page.api.getPendingSettings(), null);
  assert.equal(replaceCalls(page).length, 0);
});

test("a failed comparison read is never shown as defaults and can be retried", async () => {
  for (const failure of [
    { reject: new Error("Receiving end does not exist") },
    { reply: { ok: false, phase: "read", error: "STORAGE_READ_FAILED" } },
    { reply: { ok: true, settings: { [KEYS.threshold]: 7 } } },
    { reply: undefined },
  ]) {
    const page = mountImportPage();
    await chooseFile(page, {}, { answer: false });
    const read = pendingGets(page)[0];
    if (failure.reject) read.reject(failure.reject);
    else read.resolve(failure.reply);
    await settle();

    const label = JSON.stringify(failure.reply ?? String(failure.reject));
    assert.equal(visiblePanel(page), "importPreview", `${label}: the backup stays in view`);
    assert.equal(page.el("comparison").hidden, true, `${label}: no comparison is shown`);
    assert.equal(page.api.getComparison(), null);
    assert.equal(page.el("replaceSettings").hidden, true, `${label}: replacing is unavailable`);
    assert.equal(page.el("retryCheck").hidden, false);
    assert.equal(page.el("retryCheck").textContent, "Try again");
    assert.equal(page.el("importError").textContent, page.messages.settingsImportErrorCompare.message);
    assert.equal(page.documentApi.activeElement, page.el("importError"));
    assert.equal(page.el("backupFileName").textContent, "surfaced-settings.json");

    page.el("retryCheck").press("Enter");
    assert.deepEqual(pendingGets(page)[0].message, { type: MESSAGE_TYPES.get, forImport: true });
    assert.equal(page.el("importProgress").textContent, page.messages.settingsImportComparing.message);
    assert.equal(page.el("importError").hidden, true);
    await answerGet(page);
    assert.equal(page.el("comparison").hidden, false);
    assert.equal(page.el("replaceSettings").hidden, false);
    assert.equal(page.el("retryCheck").hidden, true);
    assert.equal(page.documentApi.activeElement, page.el("replaceSettings"));
    assert.equal(page.el("importProgress").textContent, "");
    assert.equal(replaceCalls(page).length, 0);
  }
});

test("preview, manual retry and cancel preserve a failed popup edit for the popup's Retry", async () => {
  let stored = structuredClone(currentSettings);
  let fail = true;
  let writes = 0;
  const store = settings.createSettingsStore({
    async get() { return stored; },
    async set(snapshot) {
      writes += 1;
      if (fail) throw new Error("Injected storage failure");
      stored = snapshot;
    },
  });
  const handle = settings.createSettingsMessageHandler(store);
  const failed = await handle({ type: MESSAGE_TYPES.update, patch: { [KEYS.threshold]: 19 }, generation: 0 });
  assert.equal(failed.ok, false);
  assert.equal(store.getState()[KEYS.threshold], 19);
  assert.equal(stored[KEYS.threshold], 7);
  const page = mountImportPage({ handleMessage: handle });
  await chooseFile(page, {}, { answer: false });
  assert.equal(page.el("comparison").hidden, true);
  assert.equal(page.el("importError").textContent, page.messages.settingsImportErrorPendingEdit.message);

  page.el("retryCheck").click();
  await settle();
  assert.equal(page.el("importError").textContent, page.messages.settingsImportErrorPendingEdit.message);
  page.el("cancelImport").click();
  assert.equal(visiblePanel(page), "importStart");
  assert.equal(writes, 1, "the comparison attempted no settings writes");

  const forced = await handle({ type: MESSAGE_TYPES.get, retry: true });
  assert.equal(forced.phase, "write", "a forced read also preserves the edit");
  fail = false;
  assert.equal((await handle({ type: MESSAGE_TYPES.retry, phase: "write" })).ok, true);
  assert.equal(stored[KEYS.threshold], 19);
  await chooseFile(page, {}, { answer: false });
  assert.equal(comparisonView(page).threshold.now, "19 screens");
});

test("an import comparison can read a rolled-back replacement but still protects an earlier failed edit", async () => {
  const store = settings.createSettingsStore({
    async get() { return currentSettings; },
    async set() { throw new Error("Injected storage failure"); },
  });
  const handle = settings.createSettingsMessageHandler(store);
  const replace = { type: MESSAGE_TYPES.replace, settings: importedSettings };
  const read = { type: MESSAGE_TYPES.get, forImport: true };
  assert.equal((await handle(replace)).error, "STORAGE_WRITE_FAILED");
  assert.deepEqual((await handle(read)).settings, currentSettings);
  assert.equal((await handle({ type: MESSAGE_TYPES.update, patch: { [KEYS.threshold]: 19 } })).ok, false);
  assert.equal((await handle(replace)).error, "STORAGE_WRITE_FAILED");
  assert.equal((await handle(read)).error, "SETTINGS_WRITE_UNSAVED");
  assert.equal(store.getState()[KEYS.threshold], 19);
});

// ── Settings that change while the preview is open ─────────────────────────

test("the comparison is read once per file and does not follow storage changes", async () => {
  const page = mountImportPage();
  await chooseFile(page);
  assert.equal(page.storageListenerCount(), 0, "the page does not listen for storage changes");
  page.storageChanged([KEYS.threshold]);
  page.storageChanged([KEYS.siteOverrides]);
  assert.equal(pendingGets(page).length, 0, "nothing is read again on its own");
  assert.deepEqual(comparisonView(page).threshold, { status: "Changed", now: "7 screens", after: "20.5 screens" });
  assert.equal(page.el("replaceSettings").hidden, false);

  page.el("replaceSettings").click();
  assert.deepEqual(replaceCalls(page)[0].message, {
    type: MESSAGE_TYPES.replace,
    settings: importedSettings,
    expected: currentSettings,
  }, "the confirmation names the settings the visible comparison was built on");
});

// The real background store answers the page, so the test sees what is
// written and whether the import generation moves.
function createImportBackground(initial = currentSettings) {
  const storage = {
    data: structuredClone(initial),
    sets: [],
    async get() { return structuredClone(this.data); },
    async set(snapshot) {
      this.sets.push(structuredClone(snapshot));
      Object.assign(this.data, structuredClone(snapshot));
    },
  };
  const session = {
    values: {},
    async get(key) { return key in this.values ? { [key]: this.values[key] } : {}; },
    async set(values) { Object.assign(this.values, values); },
  };
  const store = settings.createSettingsStore(storage, { generationArea: session });
  const handle = settings.createSettingsMessageHandler(store);
  const messages = [];
  return {
    storage,
    session,
    handle,
    messages,
    handleMessage(message) {
      messages.push(message);
      return handle(message);
    },
    reads: () => messages.filter((message) => message.type === MESSAGE_TYPES.get).length,
    replaces: () => messages.filter((message) => message.type === MESSAGE_TYPES.replace).length,
  };
}

async function settleAll() {
  for (let turn = 0; turn < 10; turn += 1) await settle();
}

test("a popup edit after choosing a file keeps the preview; the stale confirmation writes nothing and needs a new review", async () => {
  const background = createImportBackground();
  const page = mountImportPage({ handleMessage: (message) => background.handleMessage(message) });
  selectFile(page, backupFile());
  await settleAll();
  assert.equal(background.reads(), 1);
  assert.deepEqual(comparisonView(page).threshold, { status: "Changed", now: "7 screens", after: "20.5 screens" });

  // The popup changes the threshold. The preview stays as the user saw it.
  assert.equal((await background.handle({ type: MESSAGE_TYPES.update, patch: { [KEYS.threshold]: 9 }, generation: 0 })).ok, true);
  await settleAll();
  assert.equal(background.reads(), 1, "the page reads nothing on its own");
  assert.deepEqual(comparisonView(page).threshold, { status: "Changed", now: "7 screens", after: "20.5 screens" });
  assert.equal(page.el("replaceSettings").hidden, false);

  // Replace: the background refuses before writing or numbering the import.
  page.el("replaceSettings").click();
  await settleAll();
  assert.deepEqual(background.storage.sets.map((write) => write[KEYS.threshold]), [9], "the import wrote nothing");
  assert.deepEqual(background.session.values, {}, "the import generation did not move");
  assert.equal(background.reads(), 2, "the page read the settings once more");
  assert.deepEqual(comparisonView(page).threshold, { status: "Changed", now: "9 screens", after: "20.5 screens" });
  assert.equal(page.el("importError").textContent, page.messages.settingsImportErrorChanged.message);
  assert.equal(page.el("reviewComparison").getAttribute("aria-describedby"), "importError");
  assert.equal(page.el("replaceSettings").hidden, true, "no confirmation without a review");
  assert.equal(page.documentApi.activeElement, page.el("reviewComparison"));
  page.el("replaceSettings").click();
  await settleAll();
  assert.equal(background.replaces(), 1, "a hidden Replace sends nothing");

  // The settings change again after the review: the check still holds.
  page.el("reviewComparison").click();
  assert.equal(page.documentApi.activeElement, page.el("previewTitle"));
  assert.equal((await background.handle({ type: MESSAGE_TYPES.update, patch: { [KEYS.text]: "Edited again" } })).ok, true);
  page.el("replaceSettings").click();
  await settleAll();
  assert.equal(background.replaces(), 2);
  assert.equal(background.storage.sets.length, 2, "the second stale confirmation wrote nothing either");
  assert.deepEqual(background.session.values, {});
  assert.equal(comparisonView(page).text.now, "Edited again");
  assert.equal(page.el("replaceSettings").hidden, true);

  // Only a confirmation of the comparison on screen imports, once.
  page.el("reviewComparison").click();
  page.el("replaceSettings").click();
  await settleAll();
  assert.equal(visiblePanel(page), "importSuccess");
  assert.equal(background.replaces(), 3, "nothing was sent again automatically");
  assert.deepEqual(background.storage.data, importedSettings);
  assert.equal(background.storage.sets.length, 3);
  assert.deepEqual(background.session.values, { [settings.SETTINGS_GENERATION_KEY]: 1 });
});

test("a confirmation refused because the settings changed shows the new comparison and waits for another click", async () => {
  const page = mountImportPage();
  await chooseFile(page);
  page.el("replaceSettings").click();
  replaceCalls(page)[0].resolve({ ok: false, phase: "write", error: "SETTINGS_CHANGED", settings: currentSettings });
  await settle();

  assert.deepEqual(writeLockState(page), lockedState(page, "settingsImportComparing"), "the page stays locked while it compares again");
  assert.deepEqual(pendingGets(page)[0].message, { type: MESSAGE_TYPES.get, forImport: true });
  const changed = { ...currentSettings, [KEYS.disabledDomains]: ["news.example", "quiet.example"] };
  await answerGet(page, changed);

  assert.deepEqual(writeLockState(page), UNLOCKED);
  assert.equal(visiblePanel(page), "importPreview");
  assert.equal(page.el("importError").textContent, page.messages.settingsImportErrorChanged.message);
  assert.equal(page.documentApi.activeElement, page.el("reviewComparison"));
  assert.deepEqual(comparisonView(page).breakdown, ["Removed: 2", "New: 1"], "quiet.example now matches the backup");
  assert.equal(replaceCalls(page).length, 1, "nothing is sent again on its own");

  page.el("reviewComparison").click();
  page.el("replaceSettings").click();
  assert.deepEqual(replaceCalls(page)[1].message.expected, changed);
  replaceCalls(page)[1].resolve({ ok: true, settings: importedSettings });
  await settle();
  assert.equal(visiblePanel(page), "importSuccess");
});

test("a refused write keeps the comparison it showed and reads nothing", async () => {
  const page = mountImportPage();
  await chooseFile(page);
  page.el("replaceSettings").click();
  page.storageChanged([KEYS.text]);
  replaceCalls(page)[0].resolve({ ok: false, phase: "write", error: "STORAGE_WRITE_FAILED" });
  await settle();
  assert.equal(page.el("importError").textContent, page.messages.settingsImportErrorWrite.message);
  assert.equal(pendingGets(page).length, 0);
  assert.deepEqual(writeLockState(page), UNLOCKED);
  assert.equal(page.el("replaceSettings").hidden, false);
  assert.equal(page.documentApi.activeElement, page.el("replaceSettings"));
  page.el("replaceSettings").click();
  assert.deepEqual(replaceCalls(page)[1].message.expected, currentSettings);
});

test("a retried comparison read owns progress, including failure, cancel and file changes", async () => {
  for (const result of ["success", "failure", "cancel", "new file"]) {
    const page = mountImportPage();
    await chooseFile(page, {}, { answer: false });
    await answerGet(page, undefined, { ok: false });
    page.el("retryCheck").click();
    const manual = pendingGets(page)[0];
    assert.equal(page.el("importProgress").textContent, page.messages.settingsImportComparing.message);
    page.el("retryCheck").click();
    assert.equal(pendingGets(page).length, 1, "Try again is unavailable while its read is pending");

    if (result === "cancel") {
      page.el("cancelImport").click();
    } else if (result === "new file") {
      await chooseFile(page, {}, { answer: false, name: "new.json" });
      assert.equal(page.el("importProgress").textContent, page.messages.settingsImportChecking.message);
    }

    manual.resolve(result === "failure" ? undefined : { ok: true, settings: { ...currentSettings, [KEYS.threshold]: 17 } });
    await settle();
    if (result === "new file") {
      assert.equal(page.el("importProgress").textContent, page.messages.settingsImportChecking.message);
      assert.equal(page.el("comparison").hidden, true, "the older file's read shows nothing");
      await answerGet(page);
      assert.equal(page.el("backupFileName").textContent, "new.json");
      assert.equal(comparisonView(page).threshold.now, "7 screens");
    }
    if (result === "success") {
      assert.equal(comparisonView(page).threshold.now, "17 screens");
      assert.equal(page.documentApi.activeElement, page.el("replaceSettings"));
    }
    if (result === "failure") {
      assert.equal(page.el("comparison").hidden, true);
      assert.equal(page.el("retryCheck").hidden, false);
      assert.equal(page.documentApi.activeElement, page.el("retryCheck"));
    }
    if (result === "cancel") assert.equal(visiblePanel(page), "importStart");
    assert.equal(page.el("importProgress").textContent, "");
  }
});

// ── Confirmation without a usable answer ───────────────────────────────────

test("an unanswered confirmation reports the checked settings and leaves the outcome unconfirmed", async () => {
  for (const [current, key] of [
    [importedSettings, "settingsImportUnconfirmedMatch"],
    [currentSettings, "settingsImportUnconfirmedDifferent"],
  ]) {
    const page = mountImportPage();
    await chooseFile(page);
    page.el("replaceSettings").click();
    replaceCalls(page)[0].resolve(undefined);
    await settle();
    assert.deepEqual(writeLockState(page), lockedState(page, "settingsImportVerifying"));
    assert.equal(page.el("previewEyebrow").hidden, true);
    assert.deepEqual(pendingGets(page)[0].message, { type: MESSAGE_TYPES.get, forImport: true });
    await answerGet(page, current);
    assert.equal(visiblePanel(page), "importPreview");
    assert.equal(page.el("importError").textContent, page.messages[key].message);
    assert.equal(page.el("replaceSettings").hidden, true);
    assert.equal(page.el("retryCheck").hidden, false);
    assert.deepEqual(writeLockState(page), UNLOCKED);
    assert.equal(replaceCalls(page).length, 1);
  }

  // Neither the write nor the read answers: the outcome stays unknown.
  const unknown = mountImportPage();
  await chooseFile(unknown);
  unknown.el("replaceSettings").click();
  replaceCalls(unknown)[0].reject(new Error("Could not establish connection. Receiving end does not exist."));
  await settle();
  pendingGets(unknown)[0].reject(new Error("Could not establish connection. Receiving end does not exist."));
  await settle();
  assert.equal(visiblePanel(unknown), "importPreview");
  assert.equal(unknown.el("importError").textContent, unknown.messages.settingsImportErrorUnconfirmed.message);
  assert.equal(unknown.el("replaceSettings").hidden, true, "no confirmation while the outcome is unknown");
  assert.equal(unknown.el("retryCheck").textContent, "Check again");
  assert.equal(unknown.documentApi.activeElement, unknown.el("importError"));
  assert.equal(unknown.el("previewEyebrow").hidden, true);
  assert.equal(unknown.el("comparison").hidden, true);
  assert.deepEqual(writeLockState(unknown), UNLOCKED);
  unknown.storageChanged([KEYS.threshold]);
  assert.equal(pendingGets(unknown).length, 0, "an unknown outcome is checked only on request");

  unknown.el("retryCheck").click();
  assert.deepEqual(writeLockState(unknown), lockedState(unknown, "settingsImportVerifying"));
  await answerGet(unknown, importedSettings);
  assert.equal(visiblePanel(unknown), "importPreview");
  assert.equal(unknown.el("importError").textContent, unknown.messages.settingsImportUnconfirmedMatch.message);
  assert.equal(replaceCalls(unknown).length, 1, "the import was never sent twice");
});

// ── Write lock while a confirmed import saves ───────────────────────────────

test("cancelling before confirmation sends nothing and returns to the start", async () => {
  const page = mountImportPage();
  await chooseFile(page);
  assert.equal(visiblePanel(page), "importPreview");
  assert.equal(page.documentApi.activeElement, page.el("previewTitle"));
  assert.deepEqual(writeLockState(page), UNLOCKED);

  page.el("cancelImport").click();

  assert.equal(visiblePanel(page), "importStart");
  assert.equal(page.api.getPendingSettings(), null);
  assert.equal(replaceCalls(page).length, 0, "cancel before confirmation must not request a write");
  assert.equal(page.documentApi.activeElement, page.el("chooseFileLabel"));
});

test("a confirmed import cannot be cancelled, swapped or confirmed again while it saves", async () => {
  const page = mountImportPage();
  await chooseFile(page);
  const replaceButton = page.el("replaceSettings");
  const cancelButton = page.el("cancelImport");
  const chooseOtherLabel = page.el("chooseOtherFileLabel");
  const sentBefore = page.sent.length;

  replaceButton.focus();
  replaceButton.click();

  // The request leaves in the confirmation turn, so closing the tab right away
  // still hands the complete snapshot to the background.
  assert.equal(page.sent.length, sentBefore + 1);
  assert.deepEqual(replaceCalls(page)[0].message, {
    type: MESSAGE_TYPES.replace,
    settings: importedSettings,
    expected: currentSettings,
  });
  assert.deepEqual(writeLockState(page), lockedState(page));
  assert.equal(page.el("previewEyebrow").hidden, true, "\"not applied yet\" is not shown while saving");
  assert.equal(page.documentApi.activeElement, replaceButton, "focus stays on the busy confirmation");

  replaceButton.click();
  replaceButton.press("Enter");
  replaceButton.press(" ");
  assert.equal(replaceCalls(page).length, 1, "repeated confirmation must not send a second write");

  cancelButton.click();
  cancelButton.press("Enter");
  cancelButton.press(" ");
  page.api.showStart();
  assert.equal(visiblePanel(page), "importPreview", "cancel is unavailable while the write is pending");

  assert.equal(chooseOtherLabel.dispatch("click").defaultPrevented, true, "a label click is not forwarded to the file input");
  chooseOtherLabel.click();
  for (const key of ["Enter", " "]) {
    assert.equal(chooseOtherLabel.dispatch("keydown", { key }).defaultPrevented, true);
    page.el("chooseFileLabel").press(key);
  }
  assert.equal(page.documentApi.fileChooserOpens, 0, "no file chooser opens while the write is pending");

  await chooseFile(page, { [KEYS.threshold]: 3 }, { answer: false });
  assert.equal(pendingGets(page).length, 0, "a late file change is ignored");
  assert.equal(page.el("changeThresholdAfter").textContent, "20.5 screens", "a late file change cannot replace the preview");
  assert.deepEqual(page.api.getPendingSettings(), importedSettings);
  assert.deepEqual(writeLockState(page), lockedState(page));

  replaceCalls(page)[0].resolve({ ok: true, settings: importedSettings });
  await settle();

  assert.equal(visiblePanel(page), "importSuccess");
  assert.equal(page.el("importError").hidden, true);
  assert.equal(page.documentApi.activeElement, page.el("successTitle"));
  assert.deepEqual(writeLockState(page), UNLOCKED);
  assert.equal(page.api.getPendingSettings(), null);
  assert.equal(replaceCalls(page).length, 1);

  page.el("importAnother").click();
  assert.equal(visiblePanel(page), "importStart");
  assert.equal(page.documentApi.activeElement, page.el("chooseFileLabel"));
  page.el("chooseFileLabel").press("Enter");
  assert.equal(page.documentApi.fileChooserOpens, 1, "a new import can choose a file again");
  await chooseFile(page, { [KEYS.threshold]: 3 });
  assert.equal(page.el("changeThresholdAfter").textContent, "3 screens");
  assert.deepEqual(writeLockState(page), UNLOCKED);
});

test("a failed write keeps the preview and restores retry, cancel and another file", async () => {
  const page = mountImportPage();
  await chooseFile(page);
  const replaceButton = page.el("replaceSettings");

  replaceButton.click();
  replaceCalls(page)[0].resolve({ ok: false, phase: "write", error: "STORAGE_WRITE_FAILED" });
  await settle();

  assert.equal(visiblePanel(page), "importPreview");
  assert.equal(page.el("importError").hidden, false);
  assert.equal(page.el("importError").textContent, page.messages.settingsImportErrorWrite.message);
  assert.equal(page.documentApi.activeElement, replaceButton, "focus returns to the retry action");
  assert.deepEqual(writeLockState(page), UNLOCKED);
  assert.equal(page.el("previewEyebrow").hidden, false, "nothing was applied, and the page says so again");
  assert.deepEqual(page.api.getPendingSettings(), importedSettings);
  assert.equal(pendingGets(page).length, 0, "a confirmed failure needs no extra read");

  page.el("chooseOtherFileLabel").press("Enter");
  assert.equal(page.documentApi.fileChooserOpens, 1, "another file can be chosen after a failure");
  page.el("chooseOtherFileLabel").click();
  assert.equal(page.documentApi.fileChooserOpens, 2);

  replaceButton.click();
  assert.equal(replaceCalls(page).length, 2, "the same preview can be confirmed again");
  assert.deepEqual(replaceCalls(page)[1].message.settings, importedSettings);
  assert.equal(page.el("importError").hidden, true, "a retry clears the previous error");
  assert.deepEqual(writeLockState(page), lockedState(page));

  replaceCalls(page)[1].resolve({ ok: false, phase: "write", error: "SETTINGS_REPLACE_PENDING" });
  await settle();
  assert.equal(page.el("importError").textContent, page.messages.settingsImportErrorWrite.message);

  page.el("cancelImport").press("Enter");
  assert.equal(visiblePanel(page), "importStart", "cancel works again after a failure");
  assert.equal(page.el("importError").hidden, true);
  assert.equal(page.api.getPendingSettings(), null);
  assert.equal(page.documentApi.activeElement, page.el("chooseFileLabel"));
  assert.equal(replaceCalls(page).length, 2);
});

test("preview, saving, checking and failure copy is localized in English, Polish and French", async () => {
  const english = readLocale("en");
  for (const locale of ["en", "pl", "fr"]) {
    const page = mountImportPage({ locale });
    await chooseFile(page);
    assert.notEqual(page.el("previewEyebrow").textContent, "Jeszcze bez zmian");
    page.el("replaceSettings").click();

    const saving = page.el("importProgress").textContent;
    assert.equal(saving, readLocale(locale).settingsImportSaving.message);
    assert.match(saving, /…$/, `${locale}: the saving status reads as ongoing`);
    assert.equal(page.el("previewEyebrow").hidden, true, `${locale}: the preview label is hidden while saving`);
    assert.equal(page.el("importProgress").getAttribute("role"), "status");

    replaceCalls(page)[0].reject(new Error("closed"));
    await settle();
    assert.match(page.el("importProgress").textContent, /…$/, `${locale}: checking the outcome reads as ongoing`);
    await answerGet(page, importedSettings);
    assert.equal(visiblePanel(page), "importPreview");
    assert.equal(page.el("importError").textContent, page.messages.settingsImportUnconfirmedMatch.message);
    assert.deepEqual(page.missingMessages, [], `${locale}: the import page uses only defined messages`);

    if (locale !== "en") {
      for (const key of [
        "settingsImportSaving", "settingsImportPreviewEyebrow", "settingsImportChecking",
        "settingsImportVerifying", "settingsImportErrorUnconfirmed", "settingsImportErrorCompare",
        "settingsImportReviewAction", "settingsImportShowFullText", "settingsImportHideFullText",
        "settingsImportUnconfirmedMatch", "settingsImportUnconfirmedDifferent",
        "settingsImportErrorPendingEdit", "settingsImportUnconfirmedPendingEdit",
      ]) {
        assert.notEqual(readLocale(locale)[key].message, english[key].message, `${locale}: ${key} is translated`);
      }
    }
  }

  const polish = mountImportPage({ locale: "pl" });
  await chooseFile(polish, {
    [KEYS.disabledDomains]: ["a.example", "b.example", "c.example", "d.example", "e.example"],
    [KEYS.siteOverrides]: { "f.example": 2 },
  });
  assert.equal(polish.el("changeSitesBefore").textContent, "2 strony");
  assert.equal(polish.el("changeSitesAfter").textContent, "6 stron");
  assert.equal(polish.el("changeThresholdAfter").textContent, "20,5 ekranu");
});

// ── Backups Surfaced could not export again (ADR-010) ──────────────────────
const MAX_BYTES = settings.SETTINGS_IMPORT_MAX_BYTES;
const utf8Bytes = (text) => Buffer.byteLength(text, "utf8");

// An external backup that writes the threshold as 1e3, which the
// exporter writes back as 1000, one byte longer. At 262,143 bytes the compact
// re-export is exactly 262,144 bytes; at 262,144 bytes it is one byte over.
function exponentBackupSource(inputBytes) {
  const backup = settings.createSettingsExport(
    { [KEYS.threshold]: 1000, [KEYS.text]: "Ż🌊" },
    { exportedAt: "2026-12-15T00:00:00.000Z" }
  );
  backup.settings[KEYS.text] += "a".repeat(inputBytes + 1 - utf8Bytes(JSON.stringify(backup)));
  const source = JSON.stringify(backup).replace('"scrollNotifierThreshold":1000', '"scrollNotifierThreshold":1e3');
  assert.equal(utf8Bytes(source), inputBytes);
  return source;
}

// 13,000 disabled sites: 210,151 bytes compact, 301,207 indented.
function largeSiteListSource() {
  return JSON.stringify(settings.createSettingsExport({
    [KEYS.text]: "Jedno zdanie",
    [KEYS.disabledDomains]: Array.from({ length: 13000 }, (_, index) => `h${index}.example`),
  }, { exportedAt: "2026-12-15T00:00:00.000Z" }));
}

function sourceFile(source, { name = "external-backup.json", deferred = false } = {}) {
  const file = { name, size: utf8Bytes(source) };
  if (deferred) {
    file.text = () => new Promise((resolve) => { file.release = () => resolve(source); });
  } else {
    file.text = async () => source;
  }
  return file;
}

const tooLargeToExport = () => sourceFile(exponentBackupSource(MAX_BYTES), { name: "too-large-to-export.json" });

async function chooseSource(page, file, { current = currentSettings } = {}) {
  selectFile(page, file);
  await settle();
  if (pendingGets(page).length > 0) await answerGet(page, current);
}

function exportLimitWarning(page) {
  return {
    shown: !page.el("exportLimitWarning").hidden,
    text: page.el("exportLimitWarningText").textContent,
    describedBy: page.el("replaceSettings").getAttribute("aria-describedby"),
  };
}

const NO_WARNING = Object.freeze({ shown: false, describedBy: null });
const withoutText = ({ shown, describedBy }) => ({ shown, describedBy });

function assertWarningShown(page, label) {
  assert.deepEqual(exportLimitWarning(page), {
    shown: true,
    text: page.messages.settingsImportExportLimitWarning.message,
    describedBy: "exportLimitWarningText",
  }, label);
}

test("the import page asks the exporter whether settings could be exported again, and warns only about size", () => {
  const { exceedsExportLimit } = settingsImportPage;
  const parse = (source) => settings.parseSettingsImport(source).settings;

  assert.equal(exceedsExportLimit(importedSettings), false, "an ordinary backup");
  assert.equal(exceedsExportLimit(parse(largeSiteListSource())), false, "13,000 sites fit as compact JSON");
  assert.equal(exceedsExportLimit(parse(exponentBackupSource(MAX_BYTES - 1))), false, "re-exported at exactly 262,144 bytes");
  assert.equal(exceedsExportLimit(parse(exponentBackupSource(MAX_BYTES))), true, "re-exported at 262,145 bytes");

  // Only the exporter's size error is a reason to warn.
  const failWith = (error) => () => { throw error; };
  assert.equal(exceedsExportLimit(importedSettings, failWith(Object.assign(new Error("x"), { code: "EXPORT_FILE_TOO_LARGE" }))), true);
  assert.equal(exceedsExportLimit(importedSettings, failWith(Object.assign(new Error("x"), { code: "EXPORT_DATE_INVALID" }))), false);
  assert.equal(exceedsExportLimit(importedSettings, failWith(new RangeError("Invalid string length"))), false);
  assert.equal(exceedsExportLimit(importedSettings, failWith(undefined)), false);

  // A new export date, not the backup's own: a short exportedAt in the file
  // must not hide that a normal export would be longer.
  const backup = JSON.parse(exponentBackupSource(MAX_BYTES - 1));
  const shortDate = JSON.stringify({ ...backup, exportedAt: "2026" })
    .replace('"scrollNotifierThreshold":1000', '"scrollNotifierThreshold":1e3');
  const padded = shortDate.replace('"scrollNotifierText":"Ż🌊', `"scrollNotifierText":"Ż🌊${"a".repeat(20)}`);
  assert.equal(utf8Bytes(padded), MAX_BYTES - 1);
  assert.equal(exceedsExportLimit(parse(padded)), true, "with a normal 24-character export date it no longer fits");
});

test("a valid backup that could not be exported again warns before confirmation and still imports with one click", async () => {
  const page = mountImportPage();
  await chooseSource(page, sourceFile(exponentBackupSource(MAX_BYTES - 1), { name: "fits.json" }));
  assert.equal(visiblePanel(page), "importPreview");
  assert.deepEqual(withoutText(exportLimitWarning(page)), NO_WARNING, "262,143 bytes can be exported again");

  await chooseSource(page, tooLargeToExport());
  assert.equal(visiblePanel(page), "importPreview");
  assert.equal(page.el("importError").hidden, true, "the warning is not an error");
  assert.equal(page.el("replaceSettings").hidden, false);
  assertWarningShown(page, "262,144 bytes would need 262,145 to export again");
  assert.match(page.el("exportLimitWarning").className, /\bcaution\b/);
  assert.doesNotMatch(page.el("exportLimitWarning").className, /message--error/);

  page.el("replaceSettings").click();
  assert.equal(replaceCalls(page).length, 1, "one click confirms, as for any other backup");
  assert.equal(replaceCalls(page)[0].message.settings[KEYS.threshold], 1000);
  assert.deepEqual(replaceCalls(page)[0].message.expected, currentSettings);
  replaceCalls(page)[0].resolve({ ok: true, settings: replaceCalls(page)[0].message.settings });
  await settle();
  assert.equal(visiblePanel(page), "importSuccess");
  assert.deepEqual(withoutText(exportLimitWarning(page)), NO_WARNING, "a completed import clears the warning");

  page.el("importAnother").click();
  assert.deepEqual(withoutText(exportLimitWarning(page)), NO_WARNING);

  // A 13,000-site backup fits as compact JSON and needs no warning.
  await chooseSource(page, sourceFile(largeSiteListSource(), { name: "13000-sites.json" }));
  assert.equal(visiblePanel(page), "importPreview");
  assert.deepEqual(withoutText(exportLimitWarning(page)), NO_WARNING);
});

test("the warning stays with its backup through refused confirmations, review and recovery, without new serialization", async () => {
  const page = mountImportPage();
  await chooseSource(page, tooLargeToExport());
  assertWarningShown(page, "initial preview");

  const originalStringify = JSON.stringify;
  let stringifyCalls = 0;
  JSON.stringify = (...args) => {
    stringifyCalls += 1;
    return originalStringify(...args);
  };
  try {
    // A confirmation refused because the settings changed: the new
    // comparison, then Review changes.
    page.el("replaceSettings").click();
    replaceCalls(page)[0].resolve({ ok: false, phase: "write", error: "SETTINGS_CHANGED" });
    await settle();
    assertWarningShown(page, "while the comparison is read again");
    await answerGet(page, { ...currentSettings, [KEYS.threshold]: 9 });
    assert.equal(page.el("reviewComparison").hidden, false);
    assert.equal(page.documentApi.activeElement, page.el("reviewComparison"));
    assertWarningShown(page, "after a stale comparison was refused");
    page.el("reviewComparison").click();
    assertWarningShown(page, "after review");

    // A failed read after a second refusal withdraws the comparison, not the warning.
    page.el("replaceSettings").click();
    replaceCalls(page)[1].resolve({ ok: false, phase: "write", error: "SETTINGS_CHANGED" });
    await settle();
    pendingGets(page)[0].reject(new Error("worker stopped"));
    await settle();
    assert.equal(page.el("comparison").hidden, true);
    assertWarningShown(page, "after a failed read");
    page.el("retryCheck").click();
    await answerGet(page, { ...currentSettings, [KEYS.threshold]: 10 });
    assert.equal(page.el("comparison").hidden, false);
    assert.equal(page.el("reviewComparison").hidden, false, "recovery still asks for a review");
    assertWarningShown(page, "after recovery");

    // An unanswered confirmation keeps the same backup on screen.
    page.el("reviewComparison").click();
    page.el("replaceSettings").click();
    replaceCalls(page)[2].reject(new Error("closed"));
    await settle();
    await answerGet(page, { ...currentSettings, [KEYS.threshold]: 10 });
    assert.equal(page.el("importError").textContent, page.messages.settingsImportUnconfirmedDifferent.message);
    assertWarningShown(page, "after an unconfirmed outcome");
  } finally {
    JSON.stringify = originalStringify;
  }
  assert.equal(stringifyCalls, 0, "exportability is worked out once, when the file is read");
});

test("cancel, another file and a failed file clear the warning", async () => {
  const page = mountImportPage();
  await chooseSource(page, tooLargeToExport());
  assertWarningShown(page, "first backup");
  page.el("cancelImport").click();
  assert.equal(visiblePanel(page), "importStart");
  assert.deepEqual(withoutText(exportLimitWarning(page)), NO_WARNING, "cancel");

  await chooseSource(page, tooLargeToExport());
  assertWarningShown(page, "chosen again");
  await chooseFile(page, {}, { name: "normal.json" });
  assert.equal(page.el("backupFileName").textContent, "normal.json");
  assert.deepEqual(withoutText(exportLimitWarning(page)), NO_WARNING, "another, ordinary backup");

  await chooseSource(page, tooLargeToExport());
  assertWarningShown(page, "chosen a third time");
  // Choosing a file clears the warning at once, before the new file is read.
  const pending = sourceFile(JSON.stringify(envelope()), { name: "slow.json", deferred: true });
  selectFile(page, pending);
  await settle();
  assert.deepEqual(withoutText(exportLimitWarning(page)), NO_WARNING, "while the next file is read");
  pending.release();
  await settle();
  await answerGet(page);
  assert.deepEqual(withoutText(exportLimitWarning(page)), NO_WARNING);

  await chooseSource(page, tooLargeToExport());
  await chooseSource(page, sourceFile("{ invalid JSON", { name: "broken.json" }));
  assert.equal(page.el("importError").textContent, page.messages.settingsImportErrorJson.message);
  assert.deepEqual(withoutText(exportLimitWarning(page)), NO_WARNING, "an invalid file");
});

test("an older file's late work never brings back its warning, nor hides the newer file's", async () => {
  // The older, non-exportable file finishes reading after a normal one.
  const page = mountImportPage();
  const slow = sourceFile(exponentBackupSource(MAX_BYTES), { name: "old-too-large.json", deferred: true });
  selectFile(page, slow);
  await settle();
  selectFile(page, backupFile({}, { name: "new-normal.json" }));
  await settle();
  slow.release();
  await settle();
  assert.equal(pendingGets(page).length, 1, "the abandoned file never asks for a comparison");
  await answerGet(page);
  assert.equal(page.el("backupFileName").textContent, "new-normal.json");
  assert.deepEqual(withoutText(exportLimitWarning(page)), NO_WARNING);

  // Two comparison reads overlap and the older one answers last.
  selectFile(page, tooLargeToExport());
  await settle();
  selectFile(page, backupFile({}, { name: "normal-b.json" }));
  await settle();
  let [readA, readB] = pendingGets(page);
  readB.resolve({ ok: true, settings: currentSettings });
  await settle();
  readA.resolve({ ok: true, settings: currentSettings });
  await settle();
  assert.equal(page.el("backupFileName").textContent, "normal-b.json");
  assert.deepEqual(withoutText(exportLimitWarning(page)), NO_WARNING, "the older file's read restores nothing");

  // The reverse: the newer file needs the warning and the older read is late.
  selectFile(page, backupFile({}, { name: "normal-c.json" }));
  await settle();
  selectFile(page, tooLargeToExport());
  await settle();
  [readA, readB] = pendingGets(page);
  readB.resolve({ ok: true, settings: currentSettings });
  await settle();
  readA.resolve({ ok: true, settings: currentSettings });
  await settle();
  assert.equal(page.el("backupFileName").textContent, "too-large-to-export.json");
  assertWarningShown(page, "the newer file keeps its warning");

  // A comparison read still pending when the user cancels.
  page.el("cancelImport").click();
  selectFile(page, tooLargeToExport());
  await settle();
  page.el("cancelImport").click();
  await answerGet(page);
  assert.equal(visiblePanel(page), "importStart");
  assert.deepEqual(withoutText(exportLimitWarning(page)), NO_WARNING);
});

test("the warning and the size limit read naturally in English, Polish and French", async () => {
  const english = readLocale("en");
  for (const locale of ["en", "pl", "fr"]) {
    const messages = readLocale(locale);
    const page = mountImportPage({ locale });
    await chooseSource(page, tooLargeToExport());
    assertWarningShown(page, locale);
    assert.deepEqual(page.missingMessages, [], `${locale}: the warning uses only defined messages`);
    if (locale !== "en") {
      assert.notEqual(messages.settingsImportExportLimitWarning.message, english.settingsImportExportLimitWarning.message);
    }

    // The limit includes 256 KiB itself: no "smaller than" or "less than".
    const limitCopy = [messages.settingsImportAcceptedFormat.message, messages.settingsImportErrorTooLarge.message];
    limitCopy.forEach((text) => {
      assert.match(text, /256 Ki[Bo]\b/, `${locale}: names 256 KiB: ${text}`);
      assert.doesNotMatch(text, /smaller|less than|mniejsz|poniżej|moins de|inférieur/i, `${locale}: ${text}`);
    });
    assert.match(messages.settingsImportErrorTooLarge.message, /262[,  ]144/, `${locale}: states the exact byte limit`);
  }
});
