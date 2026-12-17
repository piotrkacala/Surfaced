"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { test } = require("node:test");
const {
  THRESHOLD_SCHEDULE_MULTIPLIERS,
  createThresholdSchedule,
  formatThresholdDecimal,
  thresholdDecimalParts,
} = require("../shared/settings.js");
const { createDepthMarkStyles, createReminderStyles } = require("../shared/reminder-view.js");

const repoRoot = path.resolve(__dirname, "..");

function readLocale(locale) {
  return JSON.parse(fs.readFileSync(path.join(repoRoot, `shared/_locales/${locale}/messages.json`), "utf8"));
}

test("the schedule is the threshold and its double and triple", () => {
  assert.deepEqual(THRESHOLD_SCHEDULE_MULTIPLIERS, [1, 2, 3]);
  assert.deepEqual(createThresholdSchedule(7), ["7", "14", "21"]);
  assert.deepEqual(createThresholdSchedule(12), ["12", "24", "36"]);
  assert.deepEqual(createThresholdSchedule(5.5), ["5.5", "11", "16.5"]);
  assert.deepEqual(createThresholdSchedule(20), ["20", "40", "60"]);
});

test("schedule multiples are exact decimals without binary noise", () => {
  // 0.1 * 3 is 0.30000000000000004 in binary floating point.
  assert.deepEqual(createThresholdSchedule(0.1), ["0.1", "0.2", "0.3"]);
  assert.deepEqual(createThresholdSchedule(0.004), ["0.004", "0.008", "0.012"]);
  assert.deepEqual(createThresholdSchedule(7.25), ["7.25", "14.5", "21.75"]);
  assert.deepEqual(createThresholdSchedule(1e-7), ["0.0000001", "0.0000002", "0.0000003"]);
  assert.deepEqual(createThresholdSchedule(123456.789), ["123456.789", "246913.578", "370370.367"]);
  assert.deepEqual(createThresholdSchedule(1e9), ["1000000000", "2000000000", "3000000000"]);
});

test("a schedule too long to read is not rounded and never overflows", () => {
  // More than nine significant digits, too many digits in all, or no valid threshold.
  for (const value of [0.333333333333, 1 / 3, 0.30000000000000004, 999999999, 1e21, Number.MAX_VALUE, 1e-12]) {
    assert.equal(createThresholdSchedule(value), null, String(value));
  }
  for (const value of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, "7", null, undefined]) {
    assert.equal(createThresholdSchedule(value), null, String(value));
  }
});

test("decimal parts read the shortest form, including scientific notation", () => {
  assert.deepEqual(thresholdDecimalParts(5.5), { coefficient: 55n, exponent: -1 });
  assert.deepEqual(thresholdDecimalParts(1e21), { coefficient: 1n, exponent: 21 });
  assert.deepEqual(thresholdDecimalParts(1.5e-7), { coefficient: 15n, exponent: -8 });
  assert.deepEqual(thresholdDecimalParts(Number.MAX_VALUE), { coefficient: 17976931348623157n, exponent: 292 });
});

test("schedule values use the locale's decimal separator and grouping", () => {
  assert.deepEqual(createThresholdSchedule(5.5).map((value) => formatThresholdDecimal(value, "pl-PL")), ["5,5", "11", "16,5"]);
  assert.deepEqual(createThresholdSchedule(5.5).map((value) => formatThresholdDecimal(value, "fr-FR")), ["5,5", "11", "16,5"]);
  assert.deepEqual(createThresholdSchedule(5.5).map((value) => formatThresholdDecimal(value, "en-US")), ["5.5", "11", "16.5"]);
  assert.equal(formatThresholdDecimal("0.0000003", "pl-PL"), "0,0000003");
  assert.equal(formatThresholdDecimal("1234.5", "pl-PL"), "1234,5");
  assert.equal(formatThresholdDecimal("370370.367", "pl-PL").replace(/\s/g, " "), "370 370,367");
  assert.equal(formatThresholdDecimal("370370.367", "en-US"), "370,370.367");
});

test("the popup's zone marks use the reminder's colors without changing the reminder", () => {
  const marks = createDepthMarkStyles();
  const reminder = createReminderStyles();
  for (const color of ["#0b8aa3", "#2f63c4", "#3f3d9e", "#5fcfe1", "#84a9ff", "#aaa7ff"]) {
    assert.ok(marks.includes(color), `${color} in the marks`);
    assert.ok(reminder.includes(color), `${color} still in the reminder`);
  }
  assert.match(marks, /\.depth-mark__icon\[data-depth="3"\][^}]*--depth-tint: var\(--depth-accent\)/);
  assert.match(marks, /@media \(prefers-color-scheme: dark\)/);
  assert.match(marks, /@media \(forced-colors: active\)/);
  // The marks are still: no entrance animation of their own.
  assert.doesNotMatch(marks, /animation/);
  assert.doesNotMatch(reminder, /depth-mark/);
});

test("schedule and site copy exists in every locale and carries no numbers", () => {
  const keys = [
    "popupSiteDescriptionDefault",
    "popupSiteDescriptionCustom",
    "popupSiteDescriptionOff",
    "popupThresholdDefaultRole",
    "popupThresholdSchedule",
    "popupRemindersOffTitle",
    "popupRemindersOffDetail",
  ];
  for (const locale of ["en", "pl", "fr"]) {
    const messages = readLocale(locale);
    for (const key of keys) {
      assert.ok(messages[key]?.message, `${locale}.${key}`);
      if (key !== "popupThresholdSchedule") {
        assert.doesNotMatch(messages[key].message, /\d/, `${locale}.${key} names no threshold`);
      }
    }
    assert.match(messages.popupThresholdSchedule.message, /\$SCHEDULE\$/);
    assert.equal(messages.popupThresholdSchedule.placeholders.schedule.content, "$1");
    // Replaced by the contextual site descriptions and the reminder levels.
    assert.equal(messages.popupSiteDescription, undefined, `${locale} drops the generic site description`);
    assert.equal(messages.popupSiteOverrideInputLabel, undefined, `${locale} drops the site value caption`);
  }
});

test("Polish copy uses a decimal comma and names the site list plainly", () => {
  const messages = readLocale("pl");
  assert.equal(messages.popupThresholdCustomHint.message, "Możesz też wpisać własną wartość, np. 5,5 lub 20.");
  assert.equal(messages.siteManagerClose.message, "Zamknij listę ustawień stron");
});

test("the capture stub resolves named placeholders like the browser", async () => {
  const { getMessagePlaceholders } = await import(
    pathToFileURL(path.join(repoRoot, "tools/capture/shared/en-messages.mjs")).href
  );
  assert.deepEqual(getMessagePlaceholders("pl-PL").popupThresholdSchedule, { schedule: "$1" });
  assert.deepEqual(getMessagePlaceholders("de-DE").popupSiteTitle, { host: "$1" });
});
