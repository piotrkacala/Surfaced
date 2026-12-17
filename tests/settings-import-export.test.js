"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  KEYS,
  MESSAGE_TYPES,
  SETTINGS_EXPORT_FORMAT,
  SETTINGS_EXPORT_FORMAT_VERSION,
  SETTINGS_IMPORT_MAX_BYTES,
  createSettingsExport,
  createSettingsMessageHandler,
  createSettingsStore,
  parseSettingsImport,
  serializeSettingsExport,
  validateSettingsImport,
} = require("../shared/settings.js");
const {
  MESSAGE_TYPES: SESSION_MESSAGE_TYPES,
  SESSION_KEY,
  createSessionPauseController,
} = require("../shared/session-pause.js");

const DEFAULT_TEXT = "You've drifted pretty far. Come up for air.";
const COMPLETE_SETTINGS = {
  [KEYS.threshold]: 20.125,
  [KEYS.text]: "Take a breath before the next page.",
  [KEYS.enabled]: false,
  [KEYS.disabledDomains]: ["News.Example.", "social.example"],
  [KEYS.siteOverrides]: {
    "Quiet.Example.": 5.5,
    "long.example": 100,
  },
};

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function createStorage(initial = {}, { setFailures = 0, setDelay = 0 } = {}) {
  const data = clone(initial);
  const setCalls = [];

  return {
    data,
    setCalls,
    async get(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(
        list
          .filter((key) => Object.prototype.hasOwnProperty.call(data, key))
          .map((key) => [key, clone(data[key])])
      );
    },
    async set(values) {
      setCalls.push(clone(values));
      if (setDelay > 0) {
        await new Promise((resolve) => setTimeout(resolve, setDelay));
      }
      if (setFailures > 0) {
        setFailures -= 1;
        throw new Error("storage.set failed");
      }
      Object.assign(data, clone(values));
    },
  };
}

function exported(settings = COMPLETE_SETTINGS, overrides = {}) {
  return {
    format: SETTINGS_EXPORT_FORMAT,
    formatVersion: SETTINGS_EXPORT_FORMAT_VERSION,
    exportedAt: "2026-07-15T12:00:00.000Z",
    settings,
    ...overrides,
  };
}

function expectImportError(value, code) {
  assert.throws(
    () => typeof value === "string"
      ? parseSettingsImport(value)
      : validateSettingsImport(value),
    (error) => error?.code === code
  );
}

test("all five persistent settings round-trip through the versioned export format", () => {
  const envelope = createSettingsExport(COMPLETE_SETTINGS, {
    exportedAt: new Date("2026-07-15T12:00:00.000Z"),
    defaultText: DEFAULT_TEXT,
  });
  const parsed = parseSettingsImport(JSON.stringify(envelope));

  assert.deepEqual(envelope, {
    format: "surfaced-settings",
    formatVersion: 1,
    exportedAt: "2026-07-15T12:00:00.000Z",
    settings: {
      ...COMPLETE_SETTINGS,
      [KEYS.disabledDomains]: ["news.example", "social.example"],
      [KEYS.siteOverrides]: {
        "long.example": 100,
        "quiet.example": 5.5,
      },
    },
  });
  assert.deepEqual(parsed, envelope);
  assert.deepEqual(Object.keys(envelope.settings), Object.values(KEYS));
  assert.equal(Object.prototype.hasOwnProperty.call(envelope, SESSION_KEY), false);
  assert.equal(Object.prototype.hasOwnProperty.call(envelope.settings, SESSION_KEY), false);
});

test("Unicode reminder text and internationalized hostnames round-trip without data loss", () => {
  const unicodeSettings = {
    ...COMPLETE_SETTINGS,
    [KEYS.text]: "Wynurz się 🌊 — zażółć gęślą jaźń — こんにちは",
    [KEYS.disabledDomains]: ["BÜCHER.de"],
    [KEYS.siteOverrides]: { "ŻÓŁW.example": 8.5 },
  };

  const envelope = createSettingsExport(unicodeSettings, {
    exportedAt: new Date("2026-07-15T12:00:00.000Z"),
    defaultText: DEFAULT_TEXT,
  });
  const parsed = parseSettingsImport(JSON.stringify(envelope));

  assert.equal(parsed.settings[KEYS.text], unicodeSettings[KEYS.text]);
  assert.deepEqual(parsed.settings[KEYS.disabledDomains], ["xn--bcher-kva.de"]);
  assert.deepEqual(parsed.settings[KEYS.siteOverrides], { "xn--w-uga1v8h.example": 8.5 });
});

test("malformed JSON and invalid envelope fields are rejected", () => {
  expectImportError("{ definitely not json", "IMPORT_JSON_INVALID");
  expectImportError([], "IMPORT_ENVELOPE_INVALID");
  expectImportError(exported(COMPLETE_SETTINGS, { format: "some-other-product" }), "IMPORT_FORMAT_INVALID");
  expectImportError(exported(COMPLETE_SETTINGS, { formatVersion: "1" }), "IMPORT_VERSION_INVALID");
  expectImportError(exported(COMPLETE_SETTINGS, { formatVersion: 2 }), "IMPORT_VERSION_UNSUPPORTED");
  expectImportError(exported(COMPLETE_SETTINGS, { exportedAt: "yesterday" }), "IMPORT_DATE_INVALID");
  expectImportError({
    format: SETTINGS_EXPORT_FORMAT,
    formatVersion: SETTINGS_EXPORT_FORMAT_VERSION,
    exportedAt: "2026-07-15T12:00:00.000Z",
  }, "IMPORT_SETTINGS_MISSING");
});

test("unknown envelope fields are ignored but settings require exactly all five known fields", () => {
  const withEnvelopeMetadata = validateSettingsImport(exported(COMPLETE_SETTINGS, {
    deviceLabel: "local backup",
  }));
  assert.equal(Object.prototype.hasOwnProperty.call(withEnvelopeMetadata, "deviceLabel"), false);

  const missing = clone(COMPLETE_SETTINGS);
  delete missing[KEYS.text];
  expectImportError(exported(missing), "IMPORT_SETTINGS_MISSING_FIELDS");

  expectImportError(exported({ ...COMPLETE_SETTINGS, extraPersistentSetting: true }), "IMPORT_SETTINGS_UNKNOWN_FIELDS");
});

test("wrong types for every persistent setting are rejected before writing", () => {
  const cases = [
    [KEYS.threshold, "20", "IMPORT_THRESHOLD_INVALID"],
    [KEYS.threshold, 0, "IMPORT_THRESHOLD_INVALID"],
    [KEYS.text, ["not text"], "IMPORT_TEXT_INVALID"],
    [KEYS.text, "   ", "IMPORT_TEXT_INVALID"],
    [KEYS.enabled, "false", "IMPORT_ENABLED_INVALID"],
    [KEYS.disabledDomains, "example.com", "IMPORT_DISABLED_DOMAINS_INVALID"],
    [KEYS.disabledDomains, ["example.com", 42], "IMPORT_DISABLED_DOMAINS_INVALID"],
    [KEYS.siteOverrides, [], "IMPORT_OVERRIDES_INVALID"],
  ];

  cases.forEach(([key, value, code]) => {
    expectImportError(exported({ ...COMPLETE_SETTINGS, [key]: value }), code);
  });
});

test("duplicate and unsafe hostnames are rejected while safe hostnames are normalized", () => {
  expectImportError(exported({
    ...COMPLETE_SETTINGS,
    [KEYS.disabledDomains]: ["Example.COM.", "example.com"],
  }), "IMPORT_HOSTNAME_DUPLICATE");

  expectImportError(exported({
    ...COMPLETE_SETTINGS,
    [KEYS.disabledDomains]: ["example.com/path"],
  }), "IMPORT_HOSTNAME_INVALID");

  expectImportError(exported({
    ...COMPLETE_SETTINGS,
    [KEYS.siteOverrides]: JSON.parse('{"__proto__":12}'),
  }), "IMPORT_HOSTNAME_INVALID");

  expectImportError(exported({
    ...COMPLETE_SETTINGS,
    [KEYS.siteOverrides]: { "Example.COM.": 12, "example.com": 14 },
  }), "IMPORT_HOSTNAME_DUPLICATE");

  const normalized = validateSettingsImport(exported({
    ...COMPLETE_SETTINGS,
    [KEYS.disabledDomains]: ["BÜCHER.de"],
    [KEYS.siteOverrides]: { "Quiet.Example.": 5.5 },
  }));
  assert.deepEqual(normalized.settings[KEYS.disabledDomains], ["xn--bcher-kva.de"]);
  assert.deepEqual(normalized.settings[KEYS.siteOverrides], { "quiet.example": 5.5 });
});

test("invalid site overrides are rejected without applying ADR-003 defaults", () => {
  for (const threshold of ["12", 0, -1, null, Infinity]) {
    expectImportError(exported({
      ...COMPLETE_SETTINGS,
      [KEYS.siteOverrides]: { "example.com": threshold },
    }), "IMPORT_OVERRIDE_INVALID");
  }

  const valid = validateSettingsImport(exported({
    ...COMPLETE_SETTINGS,
    [KEYS.threshold]: 0.001,
    [KEYS.siteOverrides]: { "example.com": Number.MAX_VALUE },
  }));
  assert.equal(valid.settings[KEYS.threshold], 0.001);
  assert.equal(valid.settings[KEYS.siteOverrides]["example.com"], Number.MAX_VALUE);
});

test("oversized files are rejected before JSON parsing", () => {
  expectImportError(
    "x".repeat(SETTINGS_IMPORT_MAX_BYTES + 1),
    "IMPORT_FILE_TOO_LARGE"
  );
});

test("export serialization never creates a file that the importer rejects for size", () => {
  const serialized = serializeSettingsExport(COMPLETE_SETTINGS, {
    exportedAt: new Date("2026-07-15T12:00:00.000Z"),
    defaultText: DEFAULT_TEXT,
  });
  assert.deepEqual(parseSettingsImport(serialized.text), serialized.envelope);

  assert.throws(
    () => serializeSettingsExport({
      ...COMPLETE_SETTINGS,
      [KEYS.text]: "🌊".repeat(SETTINGS_IMPORT_MAX_BYTES),
    }, { defaultText: DEFAULT_TEXT }),
    (error) => error?.code === "EXPORT_FILE_TOO_LARGE"
  );
});

// ── Exports near the size limit (ADR-010) ──────────────────────────────────
// Every fixture below is measured as real UTF-8 bytes of the text the exporter
// produces, and every accepted text is read back through parseSettingsImport
// without a byteLength hint.
const FIXED_EXPORT = Object.freeze({ exportedAt: new Date("2026-12-15T00:00:00.000Z"), defaultText: DEFAULT_TEXT });
const utf8Bytes = (text) => Buffer.byteLength(text, "utf8");
const indentedForm = (envelope) => `${JSON.stringify(envelope, null, 2)}\n`;
const compactForm = (envelope) => JSON.stringify(envelope);

function exportForms(settings) {
  const envelope = createSettingsExport(settings, FIXED_EXPORT);
  return { envelope, indented: indentedForm(envelope), compact: compactForm(envelope) };
}

// Pads the reminder text with ASCII until the chosen form of the export is
// exactly `target` bytes. Each ASCII letter adds one byte to both forms.
function settingsSizedTo(settings, form, target) {
  const missing = target - utf8Bytes(exportForms(settings)[form]);
  assert.ok(missing >= 0, `the base fixture is already larger than ${target} bytes`);
  const padded = { ...settings, [KEYS.text]: `${settings[KEYS.text]}${"a".repeat(missing)}` };
  assert.equal(utf8Bytes(exportForms(padded)[form]), target);
  return padded;
}

// A large site list: 13,000 disabled sites take 210,151 bytes as compact
// JSON and 301,207 bytes indented.
const LARGE_SITE_LIST = Object.freeze({
  [KEYS.text]: "Jedno zdanie",
  [KEYS.disabledDomains]: Array.from({ length: 13000 }, (_, index) => `h${index}.example`),
});

// All five settings away from their defaults, with enough site rules that the
// indented form no longer fits. Hostnames are in their stored, sorted order.
const LARGE_COMPLETE_SETTINGS = Object.freeze({
  [KEYS.threshold]: 0.75,
  [KEYS.text]: "Wynurz się 🌊 — zażółć gęślą jaźń — こんにちは",
  [KEYS.enabled]: false,
  [KEYS.disabledDomains]: Array.from({ length: 7000 }, (_, index) => `quiet-${index}.example`).sort(),
  [KEYS.siteOverrides]: Object.fromEntries(Array.from({ length: 2300 }, (_, index) => [`deep-${index}.example`, 1.5 + index])),
});

test("an ordinary export stays the same indented file, byte for byte", () => {
  const originalStringify = JSON.stringify;
  const calls = [];
  JSON.stringify = (...args) => {
    calls.push(args.length);
    return originalStringify(...args);
  };
  let serialized;
  try {
    serialized = serializeSettingsExport(COMPLETE_SETTINGS, FIXED_EXPORT);
  } finally {
    JSON.stringify = originalStringify;
  }

  assert.equal(serialized.text, [
    "{",
    '  "format": "surfaced-settings",',
    '  "formatVersion": 1,',
    '  "exportedAt": "2026-12-15T00:00:00.000Z",',
    '  "settings": {',
    '    "scrollNotifierThreshold": 20.125,',
    '    "scrollNotifierText": "Take a breath before the next page.",',
    '    "scrollNotifierEnabled": false,',
    '    "scrollNotifierDisabledDomains": [',
    '      "news.example",',
    '      "social.example"',
    "    ],",
    '    "scrollNotifierSiteOverrides": {',
    '      "long.example": 100,',
    '      "quiet.example": 5.5',
    "    }",
    "  }",
    "}",
    "",
  ].join("\n"));
  assert.equal(serialized.text, indentedForm(serialized.envelope));
  assert.deepEqual(Object.keys(serialized), ["envelope", "text"], "the return contract is unchanged");
  assert.deepEqual(calls, [3], "an export that fits indented is serialized once, never compact");
});

test("indented JSON exactly at the limit is kept, with its final newline", () => {
  const settings = settingsSizedTo(COMPLETE_SETTINGS, "indented", SETTINGS_IMPORT_MAX_BYTES);
  const serialized = serializeSettingsExport(settings, FIXED_EXPORT);

  assert.equal(utf8Bytes(serialized.text), SETTINGS_IMPORT_MAX_BYTES);
  assert.equal(serialized.text, indentedForm(serialized.envelope));
  assert.ok(serialized.text.endsWith("}\n"));
  assert.deepEqual(parseSettingsImport(serialized.text), serialized.envelope);
});

test("indented JSON one byte over the limit falls back to compact JSON of the same envelope", () => {
  const settings = settingsSizedTo(COMPLETE_SETTINGS, "indented", SETTINGS_IMPORT_MAX_BYTES + 1);
  const serialized = serializeSettingsExport(settings, FIXED_EXPORT);

  assert.equal(serialized.text, compactForm(serialized.envelope));
  assert.ok(!serialized.text.endsWith("\n"), "compact JSON has no final newline");
  assert.ok(!serialized.text.includes("\n  "), "compact JSON has no indentation");
  assert.ok(utf8Bytes(serialized.text) < SETTINGS_IMPORT_MAX_BYTES);
  assert.deepEqual(parseSettingsImport(serialized.text), serialized.envelope);
});

test("compact JSON is accepted one byte below and exactly at the limit, and refused one byte over", () => {
  for (const [offset, accepted] of [[-1, true], [0, true], [1, false]]) {
    const target = SETTINGS_IMPORT_MAX_BYTES + offset;
    const settings = settingsSizedTo(LARGE_SITE_LIST, "compact", target);
    assert.ok(utf8Bytes(exportForms(settings).indented) > SETTINGS_IMPORT_MAX_BYTES, "the indented form does not fit");

    if (!accepted) {
      assert.throws(
        () => serializeSettingsExport(settings, FIXED_EXPORT),
        (error) => error?.code === "EXPORT_FILE_TOO_LARGE",
        `${target} bytes of compact JSON are refused`
      );
      continue;
    }
    const serialized = serializeSettingsExport(settings, FIXED_EXPORT);
    assert.equal(utf8Bytes(serialized.text), target);
    assert.equal(serialized.text, compactForm(serialized.envelope));
    assert.deepEqual(parseSettingsImport(serialized.text), serialized.envelope, `${target} bytes import again`);
  }
});

test("export size counts UTF-8 bytes of emoji and non-ASCII text, not UTF-16 code units", () => {
  // Each 🌊 is two UTF-16 code units and four bytes; each Ż is one unit and two
  // bytes. The text alone has about 70,000 more bytes than code units.
  const multibyte = {
    [KEYS.disabledDomains]: Array.from({ length: 6000 }, (_, index) => `h${index}.example`),
    [KEYS.text]: `Ż🌊 ${"🌊".repeat(20000)}${"Żółw ".repeat(5000)}koniec`,
    [KEYS.siteOverrides]: { "xn--w-uga1v8h.example": 8.5, "bücher.example": 2 },
  };
  const exact = settingsSizedTo(multibyte, "compact", SETTINGS_IMPORT_MAX_BYTES);
  assert.ok(utf8Bytes(exportForms(exact).indented) > SETTINGS_IMPORT_MAX_BYTES, "the indented form does not fit");
  const atLimit = serializeSettingsExport(exact, FIXED_EXPORT);
  assert.equal(utf8Bytes(atLimit.text), SETTINGS_IMPORT_MAX_BYTES);
  assert.ok(atLimit.text.length < SETTINGS_IMPORT_MAX_BYTES - 50000, "string length is far below the byte count");
  const parsed = parseSettingsImport(atLimit.text);
  assert.equal(parsed.settings[KEYS.text], exact[KEYS.text]);
  assert.deepEqual(parsed.settings[KEYS.siteOverrides], { "xn--bcher-kva.example": 2, "xn--w-uga1v8h.example": 8.5 });

  // One more two-byte letter: the string grows by one unit and the file by two
  // bytes, which is over the limit although the string is still short.
  const over = { ...exact, [KEYS.text]: `${exact[KEYS.text]}Ż` };
  const overText = compactForm(exportForms(over).envelope);
  assert.equal(utf8Bytes(overText), SETTINGS_IMPORT_MAX_BYTES + 2);
  assert.ok(overText.length < SETTINGS_IMPORT_MAX_BYTES);
  assert.throws(() => serializeSettingsExport(over, FIXED_EXPORT), (error) => error?.code === "EXPORT_FILE_TOO_LARGE");

  // An indented form whose string length fits but whose bytes do not must
  // still fall back to compact JSON.
  const shortIndented = settingsSizedTo({ ...COMPLETE_SETTINGS, [KEYS.text]: "🌊".repeat(60000) }, "indented", SETTINGS_IMPORT_MAX_BYTES + 1);
  assert.ok(exportForms(shortIndented).indented.length < SETTINGS_IMPORT_MAX_BYTES);
  const fallback = serializeSettingsExport(shortIndented, FIXED_EXPORT);
  assert.equal(fallback.text, compactForm(fallback.envelope));
});

test("a 13,000-site backup exports as compact JSON and imports unchanged", () => {
  const source = compactForm(createSettingsExport(LARGE_SITE_LIST, FIXED_EXPORT));
  assert.equal(utf8Bytes(source), 210151);
  const imported = parseSettingsImport(source);
  assert.equal(utf8Bytes(indentedForm(imported)), 301207, "indented, the same backup would not fit");

  const serialized = serializeSettingsExport(imported.settings, FIXED_EXPORT);
  assert.equal(serialized.text, source, "the re-export is the compact file itself");
  assert.deepEqual(parseSettingsImport(serialized.text).settings, imported.settings);
});

test("all five settings survive a compact export and import without loss", () => {
  const forms = exportForms(LARGE_COMPLETE_SETTINGS);
  assert.ok(utf8Bytes(forms.indented) > SETTINGS_IMPORT_MAX_BYTES);
  const serialized = serializeSettingsExport(LARGE_COMPLETE_SETTINGS, FIXED_EXPORT);
  assert.equal(serialized.text, forms.compact);

  const imported = parseSettingsImport(serialized.text);
  assert.deepEqual(imported, serialized.envelope);
  assert.deepEqual(imported.settings, {
    [KEYS.threshold]: 0.75,
    [KEYS.text]: LARGE_COMPLETE_SETTINGS[KEYS.text],
    [KEYS.enabled]: false,
    [KEYS.disabledDomains]: LARGE_COMPLETE_SETTINGS[KEYS.disabledDomains],
    [KEYS.siteOverrides]: LARGE_COMPLETE_SETTINGS[KEYS.siteOverrides],
  });
  // A second round trip writes the same file again.
  assert.equal(serializeSettingsExport(imported.settings, FIXED_EXPORT).text, serialized.text);
});

test("one compact export uses the envelope and export date that it returns", () => {
  const serialized = serializeSettingsExport(LARGE_SITE_LIST, { defaultText: DEFAULT_TEXT });
  assert.equal(serialized.text, compactForm(serialized.envelope));
  assert.equal(JSON.parse(serialized.text).exportedAt, serialized.envelope.exportedAt);
});

// An external backup that writes the threshold as 1e3: JSON.stringify
// writes it back as 1000, one byte longer.
function exponentBackup(inputBytes) {
  const envelope = createSettingsExport({ [KEYS.threshold]: 1000, [KEYS.text]: "Ż🌊" }, FIXED_EXPORT);
  envelope.settings[KEYS.text] += "a".repeat(inputBytes + 1 - utf8Bytes(compactForm(envelope)));
  const source = compactForm(envelope).replace('"scrollNotifierThreshold":1000', '"scrollNotifierThreshold":1e3');
  assert.equal(utf8Bytes(source), inputBytes);
  return source;
}

test("a valid external backup within the limit can need one byte more to export again", () => {
  const fits = parseSettingsImport(exponentBackup(SETTINGS_IMPORT_MAX_BYTES - 1));
  const fitsAgain = serializeSettingsExport(fits.settings, FIXED_EXPORT);
  assert.equal(utf8Bytes(fitsAgain.text), SETTINGS_IMPORT_MAX_BYTES, "262,143 bytes come back as exactly 262,144");

  const imported = parseSettingsImport(exponentBackup(SETTINGS_IMPORT_MAX_BYTES));
  assert.equal(imported.settings[KEYS.threshold], 1000, "the backup itself is valid and accepted");
  assert.equal(utf8Bytes(compactForm(createSettingsExport(imported.settings, FIXED_EXPORT))), SETTINGS_IMPORT_MAX_BYTES + 1);
  assert.throws(
    () => serializeSettingsExport(imported.settings, FIXED_EXPORT),
    (error) => error?.code === "EXPORT_FILE_TOO_LARGE"
  );
});

test("confirmed import performs one complete background-owned write", async () => {
  const initial = createSettingsExport({
    ...COMPLETE_SETTINGS,
    [KEYS.threshold]: 7,
  }, { defaultText: DEFAULT_TEXT }).settings;
  const storage = createStorage(initial);
  const store = createSettingsStore(storage, { defaultText: DEFAULT_TEXT });
  const handle = createSettingsMessageHandler(store);
  await handle({ type: MESSAGE_TYPES.get });

  const imported = parseSettingsImport(JSON.stringify(createSettingsExport(COMPLETE_SETTINGS, {
    defaultText: DEFAULT_TEXT,
  })));
  const response = await handle({ type: MESSAGE_TYPES.replace, settings: imported.settings });

  assert.equal(response.ok, true);
  assert.equal(storage.setCalls.length, 1);
  assert.deepEqual(storage.setCalls[0], imported.settings);
  assert.deepEqual(storage.data, imported.settings);
});

test("an import that names the compared settings is refused when they changed, without writing", async () => {
  const initial = createSettingsExport({ ...COMPLETE_SETTINGS, [KEYS.threshold]: 7 }, { defaultText: DEFAULT_TEXT }).settings;
  const storage = createStorage(initial);
  const store = createSettingsStore(storage, { defaultText: DEFAULT_TEXT });
  const handle = createSettingsMessageHandler(store);
  const compared = (await handle({ type: MESSAGE_TYPES.get })).settings;
  const imported = createSettingsExport(COMPLETE_SETTINGS, { defaultText: DEFAULT_TEXT }).settings;

  // A popup edit lands after the comparison was read and before the import.
  const edit = handle({ type: MESSAGE_TYPES.update, patch: { [KEYS.threshold]: 9 } });
  const refused = await handle({ type: MESSAGE_TYPES.replace, settings: imported, expected: compared });
  await edit;

  assert.equal(refused.ok, false);
  assert.equal(refused.error, "SETTINGS_CHANGED");
  assert.equal(refused.settings[KEYS.threshold], 9, "the refusal carries the settings as they are now");
  assert.deepEqual(storage.setCalls, [{ ...initial, [KEYS.threshold]: 9 }], "only the popup edit was written");
  assert.equal(store.generation, 0, "a refused import does not advance the generation");

  // A malformed expectation never matches.
  const malformed = await handle({ type: MESSAGE_TYPES.replace, settings: imported, expected: { [KEYS.threshold]: 9 } });
  assert.equal(malformed.error, "SETTINGS_CHANGED");

  const current = (await handle({ type: MESSAGE_TYPES.get })).settings;
  const applied = await handle({ type: MESSAGE_TYPES.replace, settings: imported, expected: current });
  assert.equal(applied.ok, true);
  assert.deepEqual(storage.data, imported);
  assert.equal(storage.setCalls.length, 2);

  // Without `expected`, replace keeps its unconditional behavior.
  const unconditional = await handle({ type: MESSAGE_TYPES.replace, settings: initial });
  assert.equal(unconditional.ok, true);
  assert.deepEqual(storage.data, initial);
});

test("settingsEqual compares all five settings and treats incomplete snapshots as different", () => {
  const { settingsEqual } = require("../shared/settings.js");
  const base = createSettingsExport(COMPLETE_SETTINGS, { defaultText: DEFAULT_TEXT }).settings;
  assert.equal(settingsEqual(base, clone(base)), true);
  assert.equal(settingsEqual(base, { ...base, [KEYS.text]: `  ${base[KEYS.text]}  ` }), true, "text is compared trimmed, as stored");
  assert.equal(settingsEqual(base, { ...base, [KEYS.disabledDomains]: [...base[KEYS.disabledDomains]].reverse() }), true);
  for (const [key, value] of [
    [KEYS.threshold, 20.5],
    [KEYS.text, "Other"],
    [KEYS.enabled, true],
    [KEYS.disabledDomains, ["news.example"]],
    [KEYS.siteOverrides, { ...base[KEYS.siteOverrides], "long.example": 99 }],
  ]) {
    assert.equal(settingsEqual(base, { ...base, [key]: value }), false, key);
  }
  const renamed = { ...base[KEYS.siteOverrides] };
  delete renamed["long.example"];
  renamed["other.example"] = 100;
  assert.equal(settingsEqual(base, { ...base, [KEYS.siteOverrides]: renamed }), false, "same count, different hosts");
  assert.equal(settingsEqual(base, null), false);
  assert.equal(settingsEqual(base, { ...base, [KEYS.enabled]: undefined }), false);
});

test("failed import write rolls the background store back and leaves session pause untouched", async () => {
  const initial = createSettingsExport({
    ...COMPLETE_SETTINGS,
    [KEYS.threshold]: 7,
    [KEYS.text]: DEFAULT_TEXT,
  }, { defaultText: DEFAULT_TEXT }).settings;
  const storage = createStorage(initial, { setFailures: 1 });
  const store = createSettingsStore(storage, { defaultText: DEFAULT_TEXT });
  const handle = createSettingsMessageHandler(store);
  await handle({ type: MESSAGE_TYPES.get });

  const sessionStorage = createStorage({ [SESSION_KEY]: true });
  const sessionController = createSessionPauseController({ storageArea: sessionStorage });
  assert.deepEqual(await sessionController.handleMessage({ type: SESSION_MESSAGE_TYPES.get }), {
    ok: true,
    paused: true,
    resumeCount: 0,
  });

  const failed = await handle({ type: MESSAGE_TYPES.replace, settings: createSettingsExport(COMPLETE_SETTINGS, {
    defaultText: DEFAULT_TEXT,
  }).settings });

  assert.equal(failed.ok, false);
  assert.equal(failed.phase, "write");
  assert.equal(storage.setCalls.length, 1);
  assert.deepEqual(storage.data, initial);
  assert.deepEqual(store.getState(), initial);
  assert.deepEqual(failed.settings, initial);

  // Reopening the popup after rollback should show the stored settings.
  // The failed import belongs to the import page. No popup edit is pending.
  const reopened = await handle({ type: MESSAGE_TYPES.get });
  assert.equal(reopened.ok, true, reopened.error);
  assert.deepEqual(reopened.settings, initial);
  assert.equal(storage.setCalls.length, 1);

  assert.equal((await sessionController.getState()).paused, true);
  assert.deepEqual(sessionStorage.setCalls, []);
});

test("size limit accepts the boundary and rejects the first byte over it", () => {
  const text = JSON.stringify(exported(COMPLETE_SETTINGS));
  assert.doesNotThrow(() => parseSettingsImport(text, { byteLength: SETTINGS_IMPORT_MAX_BYTES }));
  assert.throws(
    () => parseSettingsImport(text, { byteLength: SETTINGS_IMPORT_MAX_BYTES + 1 }),
    (error) => error?.code === "IMPORT_FILE_TOO_LARGE"
  );
});

for (const closeAfterMs of [0, 50, 100]) {
  test(`full import continues in the background when popup closes after ${closeAfterMs} ms`, async () => {
    const initial = createSettingsExport({
      ...COMPLETE_SETTINGS,
      [KEYS.threshold]: 7,
      [KEYS.text]: DEFAULT_TEXT,
    }, { defaultText: DEFAULT_TEXT }).settings;
    const storage = createStorage(initial, { setDelay: 25 });
    const store = createSettingsStore(storage, { defaultText: DEFAULT_TEXT });
    const handle = createSettingsMessageHandler(store);
    await handle({ type: MESSAGE_TYPES.get });

    const imported = createSettingsExport({
      ...COMPLETE_SETTINGS,
      [KEYS.threshold]: 30 + closeAfterMs,
      [KEYS.text]: `Imported after ${closeAfterMs} ms 🌊`,
    }, { defaultText: DEFAULT_TEXT }).settings;
    const backgroundResponse = handle({ type: MESSAGE_TYPES.replace, settings: imported });

    assert.equal(storage.setCalls.length, 1, "import storage.set starts in the confirmation turn");
    await new Promise((resolve) => setTimeout(resolve, closeAfterMs));
    const response = await backgroundResponse;

    assert.equal(response.ok, true);
    assert.deepEqual(storage.data, imported);
  });
}
