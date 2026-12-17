"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  formatThresholdForDisplay,
  parseThresholdInput,
} = require("../shared/settings.js");

const LOCALES = ["en-US", "pl-PL", "fr-FR", "en", "pl", "fr", "de-DE", "ar-EG", "not a locale", undefined];

// The values the popup must show and read back exactly (ADR-009), and a few more.
const VALUES = [
  0.004, 0.1, 0.5, 1, 5.5, 7, 7.25, 12, 20, 100, 123.75, 1234.5, 123456.789,
  0.333333333333, 1e-7, 1e21, Number.MAX_VALUE,
  Number.MIN_VALUE, 0.1 + 0.2, 2 ** 53 + 2, 1e-6, 1.2345678901234567e-5, 9.999999999999999e20,
];

test("a threshold is shown in the popup's language with every digit it has", () => {
  const shown = (value, locale) => formatThresholdForDisplay(value, locale);
  assert.deepEqual(
    [5.5, 0.004, 1234.5, 123456.789, 0.333333333333].map((value) => shown(value, "en-US")),
    ["5.5", "0.004", "1234.5", "123456.789", "0.333333333333"]
  );
  for (const locale of ["pl-PL", "fr-FR", "pl", "fr"]) {
    assert.deepEqual(
      [5.5, 0.004, 1234.5, 123456.789, 0.333333333333].map((value) => shown(value, locale)),
      ["5,5", "0,004", "1234,5", "123456,789", "0,333333333333"],
      locale
    );
  }
  // No grouping, no rounding, and scientific notation where the number needs it.
  assert.deepEqual([7, 12, 20, 100, 1].map((value) => shown(value, "pl-PL")), ["7", "12", "20", "100", "1"]);
  assert.equal(shown(1e-7, "pl-PL"), "1e-7");
  assert.equal(shown(1e21, "fr-FR"), "1e+21");
  assert.equal(shown(Number.MAX_VALUE, "en-US"), "1.7976931348623157e+308");
  assert.equal(shown(Number.MAX_VALUE, "pl-PL"), "1,7976931348623157e+308");
  assert.equal(shown(5.5, "not a locale"), "5.5");
});

test("every finite positive threshold reads back as exactly the same number in every locale", () => {
  const random = (() => {
    let seed = 0x2f6b3a1d;
    return () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
  })();
  const values = [...VALUES];
  for (let index = 0; index < 400; index += 1) {
    values.push(random() * 10 ** Math.floor(random() * 40 - 20));
    values.push(Math.round(random() * 1e6) / 1e3);
  }

  for (const locale of LOCALES) {
    for (const value of values.filter((candidate) => candidate > 0)) {
      const text = formatThresholdForDisplay(value, locale);
      assert.ok(Object.is(parseThresholdInput(text, locale), value), `${locale}: ${text} reads back as ${value}`);
    }
  }
});

test("both decimal separators are read where the text is unambiguous", () => {
  for (const locale of ["en-US", "pl-PL", "fr-FR"]) {
    const read = (text) => parseThresholdInput(text, locale);
    assert.equal(read("5,5"), 5.5, `${locale} 5,5`);
    assert.equal(read("5.5"), 5.5, `${locale} 5.5`);
    assert.equal(read("0,004"), 0.004, `${locale} 0,004`);
    assert.equal(read(",5"), 0.5, `${locale} ,5`);
    assert.equal(read(".5"), 0.5, `${locale} .5`);
    assert.equal(read("1,2345"), 1.2345, `${locale} 1,2345`);
    assert.equal(read("12,50"), 12.5, `${locale} 12,50`);
    assert.equal(read("1,5e3"), 1500, `${locale} 1,5e3`);
    assert.equal(read("1e3"), 1000, `${locale} 1e3`);
    assert.equal(read("1E-7"), 1e-7, `${locale} 1E-7`);
    assert.equal(read("1e+21"), 1e21, `${locale} 1e+21`);
    assert.equal(read("+5"), 5, `${locale} +5`);
    assert.equal(read("  7,25 "), 7.25, `${locale} surrounding spaces`);
    assert.equal(read("007"), 7, `${locale} leading zeros are decimal`);
    // A separator with no digits after it is read as the whole number typed so far.
    assert.equal(read("5,"), 5, `${locale} 5,`);
    assert.equal(read("5."), 5, `${locale} 5.`);
  }

  // Where "." is not a grouping symbol, three digits after it are still decimals.
  assert.equal(parseThresholdInput("1.234", "pl-PL"), 1.234);
  assert.equal(parseThresholdInput("1,234", "pl-PL"), 1.234);
  assert.equal(parseThresholdInput("1.234", "fr-FR"), 1.234);
  assert.equal(parseThresholdInput("1.234", "en-US"), 1.234);
});

test("text that could be a group of thousands, or grouped at all, is refused rather than guessed", () => {
  // English groups thousands with ",": "1,234" is neither 1.234 nor 1234.
  for (const text of ["1,234", "12,345", "123,456", "1,000", "1,234e3"]) {
    assert.equal(parseThresholdInput(text, "en-US"), null, `en-US ${text}`);
  }
  // German groups with ".": the same rule, the other way round.
  assert.equal(parseThresholdInput("1.234", "de-DE"), null);
  assert.equal(parseThresholdInput("1,234", "de-DE"), 1.234);
  assert.equal(parseThresholdInput("1.5", "de-DE"), 1.5);

  for (const locale of ["en-US", "pl-PL", "fr-FR"]) {
    for (const text of ["1,234.5", "1.234,5", "1 234,5", "1 234,5", "1 234,5", "1.234.567", "5,5,5", "1_000"]) {
      assert.equal(parseThresholdInput(text, locale), null, `${locale} ${JSON.stringify(text)}`);
    }
  }
});

test("invalid, empty, zero, negative, and overflowing text is never a threshold", () => {
  for (const locale of ["en-US", "pl-PL", "fr-FR"]) {
    for (const text of [
      "", " ", "-", "+", ".", ",", "e", "e5", ".e3", "-2", "-0,5", "−2", "0", "0,0", "0e5", "abc", "5 ekranów",
      "1e400", "1e-400", "Infinity", "NaN", "0x10", "0b11", "1_5", "٥", "５", "1e", "1e+", "--1", "1-",
    ]) {
      assert.equal(parseThresholdInput(text, locale), null, `${locale} ${JSON.stringify(text)}`);
    }
    assert.equal(parseThresholdInput(null, locale), null);
    assert.equal(parseThresholdInput(undefined, locale), null);
  }
});

test("a locale with its own decimal symbol reads it as well as both ASCII ones", () => {
  const decimal = new Intl.NumberFormat("ar-EG").formatToParts(1.5).find((part) => part.type === "decimal").value;
  assert.equal(parseThresholdInput(`5${decimal}5`, "ar-EG"), 5.5);
  assert.equal(parseThresholdInput("5,5", "ar-EG"), 5.5);
  assert.equal(parseThresholdInput("5.5", "ar-EG"), 5.5);
});
