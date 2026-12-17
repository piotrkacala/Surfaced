"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { test } = require("node:test");

const repoRoot = path.resolve(__dirname, "..");

async function importModule(relativePath) {
  return import(pathToFileURL(path.join(repoRoot, relativePath)).href);
}

test("capture messages are derived directly from the canonical English locale", async () => {
  const canonical = JSON.parse(fs.readFileSync(
    path.join(repoRoot, "shared/_locales/en/messages.json"),
    "utf8"
  ));
  const { EN_MESSAGES } = await importModule("tools/capture/shared/en-messages.mjs");

  assert.deepEqual(
    EN_MESSAGES,
    Object.fromEntries(Object.entries(canonical).map(([key, entry]) => [key, entry.message]))
  );
});

test("all shipped locales have canonical key and placeholder parity", () => {
  const locales = ["en", "pl", "fr"].map((locale) => JSON.parse(fs.readFileSync(
    path.join(repoRoot, `shared/_locales/${locale}/messages.json`),
    "utf8"
  )));
  const [canonical, ...translations] = locales;
  const canonicalKeys = Object.keys(canonical).sort();

  translations.forEach((locale) => {
    assert.deepEqual(Object.keys(locale).sort(), canonicalKeys);
    canonicalKeys.forEach((key) => {
      assert.deepEqual(
        Object.fromEntries(Object.entries(locale[key].placeholders || {}).map(([name, value]) => [name, value.content])),
        Object.fromEntries(Object.entries(canonical[key].placeholders || {}).map(([name, value]) => [name, value.content])),
        `${key}: placeholder parity`
      );
    });
  });

  locales.forEach((locale) => {
    canonicalKeys.forEach((key) => {
      assert.equal(typeof locale[key].message, "string", `${key}: message must be a string`);
      assert.notEqual(locale[key].message.trim(), "", `${key}: message must not be empty`);
    });
  });
});

test("the manifest description fits the Chrome Web Store summary limit in every locale", () => {
  // Chrome Web Store shows the manifest description as the listing summary
  // and accepts at most 132 characters.
  for (const locale of ["en", "pl", "fr"]) {
    const { extensionDescription } = JSON.parse(fs.readFileSync(
      path.join(repoRoot, `shared/_locales/${locale}/messages.json`),
      "utf8"
    ));
    const length = [...extensionDescription.message].length;
    assert.ok(length <= 132, `${locale}: description is ${length} characters`);
  }
});

test("every literal runtime and manifest localization reference exists in every locale", () => {
  const localeData = ["en", "pl", "fr"].map((locale) => JSON.parse(fs.readFileSync(
    path.join(repoRoot, `shared/_locales/${locale}/messages.json`),
    "utf8"
  )));
  const sourceFiles = [
    "shared/content.js",
    "shared/popup/popup-core.mjs",
    "shared/settings-import/settings-import.js",
    "android/manifest.json",
    "desktop/manifest.json",
    "chrome/manifest.json",
  ];
  const references = new Set();

  sourceFiles.forEach((relativePath) => {
    const source = fs.readFileSync(path.join(repoRoot, relativePath), "utf8");
    for (const match of source.matchAll(/(?:getMessage|msg)\(\s*["']([A-Za-z0-9]+)["'](?!\s*\+)/g)) {
      references.add(match[1]);
    }
    for (const match of source.matchAll(/__MSG_([A-Za-z0-9]+)__/g)) {
      references.add(match[1]);
    }
  });

  for (const reference of references) {
    localeData.forEach((locale) => assert.ok(locale[reference], `missing locale key: ${reference}`));
  }
});

test("capture tooling resolves French and Polish browser locales with English fallback", async () => {
  const { EN_MESSAGES, getMessages } = await importModule("tools/capture/shared/en-messages.mjs");
  assert.equal(getMessages("fr-FR").settingsExportAction, "Exporter les paramètres");
  assert.equal(getMessages("pl-PL").settingsExportAction, "Eksportuj ustawienia");
  assert.equal(getMessages("de-DE"), EN_MESSAGES);
});

test("capture asNumber uses fallback for absent and empty values while preserving zero", async () => {
  const { asNumber } = await importModule("tools/capture/shared/capture-state.mjs");

  for (const value of [null, undefined, "", "   "]) {
    assert.equal(asNumber(value, 7), 7, String(value));
  }

  assert.equal(asNumber("invalid", 7), 7);
  assert.equal(asNumber(0, 7), 0);
  assert.equal(asNumber("0", 7), 0);
  assert.equal(asNumber("5.5", 7), 5.5);
});

test("S1 localizes the whole composition and keeps the original English output", async () => {
  const { getStaticScene, capturePageOptions, STATIC_SCENES } = await importModule("tools/capture/scene-definitions.mjs");
  const name = "desktop-reminder-context";
  const filename = "amo-s1-desktop-reminder-context.png";
  const captions = {
    en: ["A reminder after 7 screens", "You choose the number of screens.\nYou can always keep scrolling."],
    pl: ["Przypomnienie po 7 ekranach", "Ty wybierasz liczbę ekranów.\nMożesz przewijać dalej."],
    fr: ["Un rappel après 7 écrans", "Vous choisissez le nombre d’écrans.\nVous pouvez continuer à faire défiler la page."],
  };
  assert.equal(getStaticScene(name), STATIC_SCENES[name]);
  for (const [locale, [headline, subtitle]] of Object.entries(captions)) {
    const scene = getStaticScene(name, locale);
    const { params } = scene;
    assert.equal(scene.output, locale === "en" ? filename : `${locale}/${filename}`);
    assert.deepEqual(capturePageOptions(scene), {
      viewport: { width: 640, height: 400 }, deviceScaleFactor: 2, reducedMotion: "reduce", colorScheme: "light", locale,
    });
    assert.equal(`${params.title} ${params.accent}`, headline);
    assert.ok(params.accent.startsWith("7 "));
    assert.equal(params.subtitle, subtitle);
    assert.equal(params.threshold, "7");
    assert.equal(params.scrollScreens, "7");
    assert.equal(Object.hasOwn(params, "text"), false, "let the production locale supply the first reminder");
    for (const field of ["feedMeta", "feedTitle", "feedCopy"]) {
      assert.ok(params[field]);
      if (locale !== "en") assert.notEqual(params[field], getStaticScene(name).params[field]);
    }
    const png = fs.readFileSync(path.join(repoRoot, "screenshots", scene.output));
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1280, 800]);
  }
  assert.equal(getStaticScene(name).params.locale, "en");
  assert.throws(() => getStaticScene(name, "de"), /No de translation/);
});

test("the complete gallery and Chrome tile have matching locale paths, copy and PNG sizes", async () => {
  const { getStaticScene, STATIC_SCENES, PRIMARY_STATIC_SCENE_IDS } = await importModule("tools/capture/scene-definitions.mjs");
  const tile = "chrome-small-promo-tile";
  for (const id of [...PRIMARY_STATIC_SCENE_IDS, tile]) {
    const original = STATIC_SCENES[id];
    const subtitles = new Set();
    for (const locale of ["en", "pl", "fr"]) {
      const { output, params } = getStaticScene(id, locale);
      assert.equal(output, locale === "en" ? original.output : `${locale}/${original.output}`);
      assert.equal(params.locale, locale);
      assert.ok(params.title && params.accent && params.subtitle);
      subtitles.add(params.subtitle);
      if (id === "desktop-custom-preview") assert.ok(params.text);
      else assert.equal(params.text, undefined, "use the production default");
      const png = fs.readFileSync(path.join(repoRoot, "screenshots", output));
      assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], id === tile ? [440, 280] : [1280, 800]);
    }
    assert.equal(subtitles.size, 3, `${id} needs distinct translations`);
    assert.equal(getStaticScene(id).params.locale, "en");
  }
  assert.equal(new Set(["en", "pl", "fr"].map(locale => getStaticScene("desktop-custom-preview", locale).params.text)).size, 3);
  assert.equal(getStaticScene("android-popup").colorScheme, "dark");
  assert.throws(() => getStaticScene(tile, "de"), /No de translation/);
});

test("the 2:1 GitHub preview and original depth animation remain independent", async () => {
  const { getStaticScene, MOTION_SCENES } = await importModule("tools/capture/scene-definitions.mjs");
  const preview = getStaticScene("github-social-preview");
  const png = fs.readFileSync(path.join(repoRoot, "screenshots", preview.output));
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1280, 640]);
  assert.throws(() => getStaticScene("github-social-preview", "pl"), /No pl translation/);
  const frame = MOTION_SCENES["anim-reminder-depth"].build(1);
  assert.equal(frame.params.motion, "depth");
  assert.equal(frame.params.scene, undefined);
  assert.equal(frame.params.title, "A gentle cue for endless scroll");
  assert.equal(frame.params.softPage, "1");
});

test("the scrolling demo holds at seven for the click and continues to fourteen in small steps", async () => {
  const { scrollingFrame } = await importModule("tools/capture/keep-scrolling.mjs");
  const { MOTION_SCENES } = await importModule("tools/capture/scene-definitions.mjs");
  const scene = MOTION_SCENES["anim-keep-scrolling"];
  assert.equal(scene.params.threshold, "7");
  assert.equal(scene.params.text, undefined);
  assert.equal(scene.frames, 120);
  for (const count of [32, scene.frames]) {
    const frames = Array.from({ length: count }, (_, i) => scrollingFrame(i / (count - 1)));
    assert.equal(frames[0].screens, 4);
    assert.equal(frames.at(-1).screens, 14);
    const click = frames.findIndex(frame => frame.dismissed);
    assert.equal(frames[click].screens, 7);
    assert.equal(frames[click].approach, 1);
    assert.ok(frames[click].pointer);
    assert.ok(frames.slice(click).every(frame => frame.dismissed));
    assert.ok(frames.slice(click).some(frame => frame.screens > 7 && frame.screens < 14));
    frames.slice(1).forEach(({ screens }, i) => {
      assert.ok(screens >= frames[i].screens && screens - frames[i].screens <= 2);
    });
  }
});

test("Chrome summaries match the package and AMO summaries fit their separate limit", () => {
  const chrome = fs.readFileSync(path.join(repoRoot, "docs/marketing/chrome-web-store-listing-copy.md"), "utf8");
  const amo = fs.readFileSync(path.join(repoRoot, "docs/marketing/amo-listing-copy.md"), "utf8");
  const summary = chrome.split("### Summary\n")[1].split("\n### ")[0];
  for (const [locale, language] of Object.entries({ en: "English", pl: "Polish", fr: "French" })) {
    const messages = JSON.parse(fs.readFileSync(path.join(repoRoot, `shared/_locales/${locale}/messages.json`), "utf8"));
    assert.ok(summary.split("\n").includes(`- ${language}: \`${messages.extensionDescription.message}\``));
    const amoSummary = amo.split(`## ${language}\n`)[1].split("### Summary\n")[1].split("\n### ")[0].trim();
    assert.ok(amoSummary && [...amoSummary].length <= 250, `${language} AMO summary`);
  }
});
