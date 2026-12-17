import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

async function loadPlaywright() {
  try {
    return await import("playwright");
  } catch (error) {
    const explicitPath = process.env.PLAYWRIGHT_MODULE_PATH;
    const nvmGlobalPath = path.resolve(
      path.dirname(process.execPath),
      "../lib/node_modules/playwright/index.mjs"
    );
    return import(pathToFileURL(explicitPath || nvmGlobalPath).href);
  }
}

async function createUnpackedChromeBuild() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "surfaced-chrome-extension-"));
  await fs.cp(path.join(repoRoot, "shared"), directory, { recursive: true });
  await fs.mkdir(path.join(directory, "popup"), { recursive: true });
  await fs.cp(path.join(repoRoot, "desktop", "popup"), path.join(directory, "popup"), { recursive: true });
  await fs.cp(path.join(repoRoot, "chrome"), directory, { recursive: true, force: true });
  await fs.rm(path.join(directory, "popup", "dispatcher.js"), { force: true });
  return directory;
}

async function startLongPageServer() {
  const html = `<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width,initial-scale=1">
        <title>Surfaced extension smoke</title>
        <style>
          html,body { margin: 0; background: #071625; color: #dff5ff; font: 16px/1.6 system-ui; }
          main { min-height: 14000px; padding: 40px; background: linear-gradient(#071625,#10324a); }
          section { min-height: 720px; max-width: 720px; margin: auto; }
          #element-scroll { width: min(760px, 90vw); height: 500px; overflow: auto; margin: 40px auto; border: 2px solid #00d4ff; }
          #element-scroll-content { height: 7000px; background: linear-gradient(#10324a,#071625); }
          #anchor-target { margin-top: 5000px; min-height: 700px; }
        </style>
      </head>
      <body><main>
        <a id="anchor-jump" href="#anchor-target">Jump to anchor target</a>
        <div id="element-scroll" tabindex="0"><div id="element-scroll-content">Scrollable element</div></div>
        ${Array.from({ length: 18 }, (_, index) => (
          `<section><h2>Section ${index + 1}</h2><p>Long local page for Surfaced browser smoke.</p></section>`
        )).join("")}
        <section id="anchor-target"><h2>Anchor target</h2></section>
      </main></body>
    </html>`;

  const server = http.createServer((request, response) => {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(html);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

async function launchContext(chromium, profileDirectory, extensionDirectory) {
  return chromium.launchPersistentContext(profileDirectory, {
    headless: true,
    executablePath: "/usr/bin/chromium",
    viewport: { width: 900, height: 700 },
    // Playwright disables the back/forward cache by default. Keep the browser
    // default so restored pages are exercised like they are for real users.
    ignoreDefaultArgs: ["--disable-back-forward-cache"],
    args: [
      `--disable-extensions-except=${extensionDirectory}`,
      `--load-extension=${extensionDirectory}`,
    ],
  });
}

async function getServiceWorker(context) {
  return context.serviceWorkers()[0]
    || context.waitForEvent("serviceworker", { timeout: 15000 });
}

async function setPersistentSettings(worker, settings) {
  await worker.evaluate((snapshot) => new Promise((resolve, reject) => {
    chrome.storage.local.set(snapshot, () => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve();
    });
  }), settings);
}

async function getPersistentSettings(worker) {
  return worker.evaluate(() => new Promise((resolve, reject) => {
    chrome.storage.local.get(null, (result) => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve(result);
    });
  }));
}

async function waitForPersistentSettings(worker, predicate, label) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const settings = await getPersistentSettings(worker);
    if (predicate(settings)) {
      return settings;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  throw new Error(`Timed out waiting for persistent settings: ${label}`);
}

async function closePopupAfter(popup, delayMs) {
  if (delayMs > 0) {
    await popup.waitForTimeout(delayMs);
  }
  await popup.close();
}

async function openLongPage(context, url) {
  const page = await context.newPage();
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(350);
  return page;
}

async function scrollPastThreshold(page) {
  for (const screens of [0.35, 0.7, 1.05, 1.3]) {
    await page.evaluate((value) => window.scrollTo(0, window.innerHeight * value), screens);
    await page.waitForTimeout(130);
  }
}

async function waitForReminder(page) {
  await page.waitForFunction(() => document.getElementById("surfaced-notification-host"), null, {
    timeout: 8000,
  });
}

async function openPopup(context, extensionOrigin) {
  let lastError;

  for (let attempt = 0; attempt < 10; attempt += 1) {
    const popup = await context.newPage();
    try {
      await popup.goto(`${extensionOrigin}/popup/popup.html`, { waitUntil: "domcontentloaded" });
      await popup.waitForFunction(() => {
        const root = document.getElementById("root")?.shadowRoot;
        return root?.querySelector(".session-section")?.dataset.state === "active"
          && root?.querySelector(".permission-section")?.dataset.state !== "loading";
      }, null, { timeout: 8000 });
      return popup;
    } catch (error) {
      lastError = error;
      await popup.close().catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }

  throw lastError;
}

async function exercisePopupClosePersistence(context, worker, extensionOrigin) {
  const closeDelays = [0, 50, 100];

  for (const [index, delayMs] of closeDelays.entries()) {
    const threshold = 1.25 + (index * 0.25);
    const popup = await openPopup(context, extensionOrigin);
    await popup.evaluate((value) => {
      const input = document.getElementById("root").shadowRoot.querySelector("#globalThresholdValue");
      input.value = String(value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }, threshold);
    await closePopupAfter(popup, delayMs);
    await waitForPersistentSettings(
      worker,
      (settings) => settings.scrollNotifierThreshold === threshold,
      `global mutation after ${delayMs} ms`
    );
  }

  let expectedDisabled = false;
  for (const delayMs of closeDelays) {
    const popup = await openPopup(context, extensionOrigin);
    await popup.evaluate(() => {
      const root = document.getElementById("root").shadowRoot;
      root.querySelector("[aria-controls='siteSettingsManager']").click();
      const toggle = root.querySelector("[data-hostname='manager.example'] [data-manager-action='toggle-enabled']");
      if (!toggle) throw new Error("manager.example toggle is unavailable");
      toggle.click();
    });
    expectedDisabled = !expectedDisabled;
    await closePopupAfter(popup, delayMs);
    await waitForPersistentSettings(
      worker,
      (settings) => settings.scrollNotifierDisabledDomains.includes("manager.example") === expectedDisabled,
      `site-manager mutation after ${delayMs} ms`
    );
  }

  for (const [index, delayMs] of closeDelays.entries()) {
    const threshold = [1.6, 1.3, 1][index];
    const importedSettings = {
      scrollNotifierThreshold: threshold,
      scrollNotifierText: `Zażółć gęślą jaźń 🌊 — ${delayMs} ms`,
      scrollNotifierEnabled: true,
      scrollNotifierDisabledDomains: [],
      scrollNotifierSiteOverrides: { "manager.example": 1 },
    };
    const envelope = {
      format: "surfaced-settings",
      formatVersion: 1,
      exportedAt: "2026-07-15T12:00:00.000Z",
      settings: importedSettings,
    };
    const popup = await openPopup(context, extensionOrigin);
    const importPagePromise = context.waitForEvent("page");
    await popup.evaluate(() => document.getElementById("root").shadowRoot
      .querySelector("#settingsImport").click());
    const importPage = await importPagePromise;
    await importPage.waitForLoadState("domcontentloaded");
    await importPage.locator("#settingsImportFile").setInputFiles({
      name: "surfaced-settings.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(envelope)),
    });
    await importPage.waitForFunction(() => document.getElementById("importPreview").hidden === false);
    await importPage.locator("#replaceSettings").click({ noWaitAfter: true });
    await closePopupAfter(importPage, delayMs);
    await popup.close();
    const stored = await waitForPersistentSettings(
      worker,
      (settings) => settings.scrollNotifierText === importedSettings.scrollNotifierText,
      `full import after ${delayMs} ms`
    );
    assert.deepEqual(stored, importedSettings, `full import must persist all five fields after ${delayMs} ms`);
  }
}

// Holds the confirmed import inside the background's storage write, so the tab
// is closed while the write is still pending rather than after it finished.
async function exerciseImportTabCloseDuringHeldWrite(context, worker, extensionOrigin) {
  await worker.evaluate(() => {
    // Recent Chromium exposes a native browser namespace, so set may be a
    // prototype method that needs its storage area as this.
    const area = browser.storage.local;
    const set = area.set.bind(area);
    globalThis.__surfacedHeldImportWrite = { started: false, release: null };
    area.set = (values) => new Promise((resolve) => {
      globalThis.__surfacedHeldImportWrite = { started: true, release: resolve };
    }).then(() => {
      area.set = set;
      return set(values);
    });
  });

  const importedSettings = {
    scrollNotifierThreshold: 1,
    scrollNotifierText: "Held import 🌊 survives a closed tab",
    scrollNotifierEnabled: true,
    scrollNotifierDisabledDomains: [],
    scrollNotifierSiteOverrides: { "manager.example": 1 },
  };
  const importPage = await context.newPage();
  await importPage.goto(`${extensionOrigin}/settings-import/index.html`, { waitUntil: "domcontentloaded" });
  await importPage.locator("#settingsImportFile").setInputFiles({
    name: "surfaced-settings.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({
      format: "surfaced-settings",
      formatVersion: 1,
      exportedAt: "2026-07-15T12:00:00.000Z",
      settings: importedSettings,
    })),
  });
  await importPage.waitForFunction(() => document.getElementById("importPreview").hidden === false);
  await importPage.locator("#replaceSettings").click();
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (await worker.evaluate(() => globalThis.__surfacedHeldImportWrite.started)) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(await worker.evaluate(() => globalThis.__surfacedHeldImportWrite.started), true, "import write is held");

  await importPage.locator("#cancelImport").click({ force: true });
  const lockedPage = await importPage.evaluate(() => ({
    previewShown: !document.getElementById("importPreview").hidden,
    cancel: document.getElementById("cancelImport").getAttribute("aria-disabled"),
    fileInputDisabled: document.getElementById("settingsImportFile").disabled,
    progress: document.getElementById("importProgress").textContent,
    expectedProgress: chrome.i18n.getMessage("settingsImportSaving"),
  }));
  assert.notEqual(lockedPage.expectedProgress, "", "the packaged locale has the saving status");
  assert.deepEqual(lockedPage, {
    previewShown: true,
    cancel: "true",
    fileInputDisabled: true,
    progress: lockedPage.expectedProgress,
    expectedProgress: lockedPage.expectedProgress,
  }, "the packaged import page locks while the background write is pending");

  await importPage.close();
  await worker.evaluate(() => globalThis.__surfacedHeldImportWrite.release());
  const stored = await waitForPersistentSettings(
    worker,
    (settings) => settings.scrollNotifierText === importedSettings.scrollNotifierText,
    "held import after the tab closed"
  );
  assert.deepEqual(stored, importedSettings, "closing the tab mid-write must not stop the import");
}

const THRESHOLD_DRAFT_SETTINGS = Object.freeze({
  scrollNotifierThreshold: 7,
  scrollNotifierText: "Threshold draft smoke",
  scrollNotifierEnabled: true,
  scrollNotifierDisabledDomains: [],
  scrollNotifierSiteOverrides: { "manager.example": 1 },
});

// Resets through the background store, so its cache and storage agree.
async function replaceSettings(worker, settings) {
  await worker.evaluate((snapshot) => settingsStore.replace(snapshot), settings);
}

async function observeReminderInsertions(page) {
  await page.evaluate(() => {
    window.__surfacedReminderInsertions = 0;
    new MutationObserver((records) => {
      window.__surfacedReminderInsertions += records
        .flatMap((record) => Array.from(record.addedNodes))
        .filter((node) => node.id === "surfaced-notification-host").length;
    }).observe(document.body, { childList: true });
  });
}

async function scrollToScreens(page, screens) {
  for (let value = 0.5; value <= screens; value += 0.5) {
    await page.evaluate((offset) => window.scrollTo(0, window.innerHeight * offset), value);
    await page.waitForTimeout(130);
  }
}

async function openDeepPage(context, url) {
  const page = await openLongPage(context, url);
  await observeReminderInsertions(page);
  await scrollToScreens(page, 4);
  assert.equal(await page.locator("#surfaced-notification-host").count(), 0, `${url}: four screens stay below seven`);
  return page;
}

// Opens the popup page in an inactive tab of the page's window, so the popup
// resolves that page as the current site, as the toolbar popup does.
async function openPopupForPage(context, worker, extensionOrigin, page) {
  const popupPromise = context.waitForEvent("page");
  await worker.evaluate(async ({ pageUrl, popupUrl }) => {
    const [tab] = await chrome.tabs.query({ url: pageUrl });
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.tabs.create({ url: popupUrl, active: false, windowId: tab.windowId });
  }, { pageUrl: page.url(), popupUrl: `${extensionOrigin}/popup/popup.html` });
  const popup = await popupPromise;
  await popup.waitForFunction(() => {
    const root = document.getElementById("root")?.shadowRoot;
    return root?.querySelector(".session-section")?.dataset.state === "active"
      && root?.querySelector(".storage-state")?.hidden;
  }, null, { timeout: 8000 });
  return popup;
}

// Records badge texts and stored threshold values from now on.
async function recordBackgroundEffects(worker) {
  await worker.evaluate(() => {
    globalThis.__surfacedEffects = { badges: [], thresholds: [], overrides: [] };
    if (globalThis.__surfacedEffectsInstalled) {
      return;
    }
    globalThis.__surfacedEffectsInstalled = true;
    const action = chrome.action;
    const setBadgeText = action.setBadgeText.bind(action);
    action.setBadgeText = (details, ...rest) => {
      globalThis.__surfacedEffects.badges.push({ tabId: details.tabId, text: details.text });
      return setBadgeText(details, ...rest);
    };
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "local") return;
      if (changes.scrollNotifierThreshold) {
        globalThis.__surfacedEffects.thresholds.push(changes.scrollNotifierThreshold.newValue);
      }
      if (changes.scrollNotifierSiteOverrides) {
        globalThis.__surfacedEffects.overrides.push(changes.scrollNotifierSiteOverrides.newValue["127.0.0.1"] ?? null);
      }
    });
  });
}

async function backgroundEffects(worker, urls) {
  return worker.evaluate(async (targetUrls) => {
    const tabs = await chrome.tabs.query({});
    const tabIds = new Set(tabs.filter((tab) => targetUrls.includes(tab.url)).map((tab) => tab.id));
    const effects = globalThis.__surfacedEffects;
    return {
      badges: effects.badges.filter((entry) => tabIds.has(entry.tabId)).map((entry) => entry.text),
      thresholds: effects.thresholds,
      overrides: effects.overrides,
    };
  }, urls);
}

async function typeIntoThreshold(popup, selector, text) {
  await popup.locator(selector).click();
  await popup.keyboard.press("ControlOrMeta+A");
  await popup.keyboard.type(text);
}

// Slowly typing 12 over 7 must not apply the intermediate 1 to a
// page four screens deep, whether the 12 is committed by Enter, Tab, or
// closing the popup.
async function exerciseSlowThresholdTyping(context, worker, extensionOrigin, origin) {
  for (const [scope, delayMs, commit] of [
    ["global", 180, "Enter"],
    ["global", 780, "Tab"],
    ["global", 1500, "close"],
    ["site", 180, "close"],
    ["site", 780, "Enter"],
    ["site", 1500, "Tab"],
  ]) {
    const label = `${scope} threshold typed with ${delayMs} ms pauses, committed by ${commit}`;
    await replaceSettings(worker, scope === "site"
      ? {
        ...THRESHOLD_DRAFT_SETTINGS,
        scrollNotifierSiteOverrides: { ...THRESHOLD_DRAFT_SETTINGS.scrollNotifierSiteOverrides, "127.0.0.1": 7 },
      }
      : THRESHOLD_DRAFT_SETTINGS);
    const url = `${origin}/slow-typing-${scope}-${delayMs}`;
    const page = await openDeepPage(context, url);
    const popup = await openPopupForPage(context, worker, extensionOrigin, page);
    const selector = scope === "site" ? "#siteThresholdValue" : "#globalThresholdValue";
    assert.equal(await popup.locator(selector).inputValue(), "7", `${label}: popup shows the saved value`);
    await recordBackgroundEffects(worker);

    await typeIntoThreshold(popup, selector, "1");
    await popup.waitForTimeout(delayMs);
    assert.equal(await page.locator("#surfaced-notification-host").count(), 0, `${label}: no reminder after the first digit`);
    await popup.keyboard.type("2");
    if (commit === "close") {
      await popup.close();
    } else {
      await popup.keyboard.press(commit);
    }

    await waitForPersistentSettings(worker, (settings) => (
      scope === "site"
        ? settings.scrollNotifierSiteOverrides["127.0.0.1"] === 12
        : settings.scrollNotifierThreshold === 12
    ), label);
    await page.waitForTimeout(800);
    const effects = await backgroundEffects(worker, [url]);
    assert.deepEqual({
      insertions: await page.evaluate(() => window.__surfacedReminderInsertions),
      badges: effects.badges.filter(Boolean),
      written: scope === "site" ? effects.overrides : effects.thresholds,
      badge: await badgeTextForUrl(worker, url),
    }, {
      insertions: 0,
      badges: [],
      written: [12],
      badge: "",
    }, `${label}: the intermediate 1 never reaches storage, reminders, or the badge`);

    if (!popup.isClosed()) {
      await popup.close();
    }
    await page.close();
  }
}

// A deliberately lower single-digit threshold still applies once committed.
async function exerciseIntentionalLowerThreshold(context, worker, extensionOrigin, origin) {
  await replaceSettings(worker, THRESHOLD_DRAFT_SETTINGS);
  const url = `${origin}/lower-threshold`;
  const page = await openDeepPage(context, url);
  const popup = await openPopupForPage(context, worker, extensionOrigin, page);
  await recordBackgroundEffects(worker);

  await typeIntoThreshold(popup, "#globalThresholdValue", "2");
  await popup.waitForTimeout(800);
  assert.equal(await page.locator("#surfaced-notification-host").count(), 0, "a typed 2 waits for its commit");
  await popup.keyboard.press("Enter");
  await waitForReminder(page);
  await waitForBadgeText(worker, url, "4", "a committed threshold of 2 shows depth 4");
  await page.waitForTimeout(800);
  const effects = await backgroundEffects(worker, [url]);
  assert.equal(await page.evaluate(() => window.__surfacedReminderInsertions), 1, "the committed threshold shows one reminder");
  assert.deepEqual(effects.thresholds, [2]);
  assert.deepEqual(effects.badges.filter(Boolean), ["4"]);
  await popup.close();
  await page.close();
}

// A tab opened during the draft, and a pause and resume of every tab, still
// see only the saved threshold.
async function exerciseThresholdDraftAcrossTabs(context, worker, extensionOrigin, origin) {
  await replaceSettings(worker, THRESHOLD_DRAFT_SETTINGS);
  const firstUrl = `${origin}/draft-first`;
  const secondUrl = `${origin}/draft-second`;
  const first = await openDeepPage(context, firstUrl);
  const popup = await openPopupForPage(context, worker, extensionOrigin, first);
  await recordBackgroundEffects(worker);

  await typeIntoThreshold(popup, "#globalThresholdValue", "1");
  const second = await openDeepPage(context, secondUrl);
  await second.waitForTimeout(800);
  assert.equal(await second.locator("#surfaced-notification-host").count(), 0, "a tab opened during the draft uses the saved threshold");

  const sessionPopup = await openPopup(context, extensionOrigin);
  await clickSessionAction(sessionPopup, "paused");
  await clickSessionAction(sessionPopup, "active");
  await sessionPopup.close();
  await first.waitForTimeout(800);

  await popup.keyboard.type("2");
  await popup.keyboard.press("Enter");
  await waitForPersistentSettings(worker, (settings) => settings.scrollNotifierThreshold === 12, "draft committed after pause and resume");
  await first.waitForTimeout(800);
  const effects = await backgroundEffects(worker, [firstUrl, secondUrl]);
  assert.deepEqual({
    first: await first.evaluate(() => window.__surfacedReminderInsertions),
    second: await second.evaluate(() => window.__surfacedReminderInsertions),
    badges: effects.badges.filter(Boolean),
    written: effects.thresholds,
  }, { first: 0, second: 0, badges: [], written: [12] }, "no tab consumed the draft");
  await popup.close();
  await Promise.all([first.close(), second.close()]);
}

async function exerciseThresholdDraftPopupLifecycle(context, worker, extensionOrigin) {
  await replaceSettings(worker, THRESHOLD_DRAFT_SETTINGS);
  let popup = await openPopup(context, extensionOrigin);
  await typeIntoThreshold(popup, "#globalThresholdValue", "5.25");
  await popup.close();
  await waitForPersistentSettings(worker, (settings) => settings.scrollNotifierThreshold === 5.25, "fractional draft closed at once");

  popup = await openPopup(context, extensionOrigin);
  assert.equal(
    await popup.locator("#globalThresholdValue").inputValue(),
    await shownThreshold(popup, 5.25),
    "the reopened popup reads the persisted value"
  );
  await typeIntoThreshold(popup, "#globalThresholdValue", "12");
  await popup.keyboard.press("ControlOrMeta+A");
  await popup.keyboard.press("Backspace");
  await popup.close();
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal((await getPersistentSettings(worker)).scrollNotifierThreshold, 5.25, "closing with an emptied field keeps the saved value");
}

// Records every persistent write the background makes from now on.
async function recordStorageWrites(worker) {
  await worker.evaluate(() => {
    globalThis.__surfacedWrites = [];
    if (globalThis.__surfacedWritesInstalled) {
      return;
    }
    globalThis.__surfacedWritesInstalled = true;
    // Recent Chromium exposes a native browser namespace, so set may be a
    // prototype method that needs its storage area as this.
    const area = browser.storage.local;
    const set = area.set.bind(area);
    area.set = (values) => {
      globalThis.__surfacedWrites.push(structuredClone(values));
      return set(values);
    };
  });
}

async function storageWrites(worker) {
  return worker.evaluate(() => globalThis.__surfacedWrites);
}

async function importViaPage(context, extensionOrigin, settings) {
  const importPage = await context.newPage();
  await importPage.goto(`${extensionOrigin}/settings-import/index.html`, { waitUntil: "domcontentloaded" });
  await importPage.locator("#settingsImportFile").setInputFiles({
    name: "surfaced-settings.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({
      format: "surfaced-settings",
      formatVersion: 1,
      exportedAt: "2026-12-13T12:00:00.000Z",
      settings,
    })),
  });
  await importPage.waitForFunction(() => document.getElementById("importPreview").hidden === false);
  await importPage.locator("#replaceSettings").click();
  await importPage.waitForFunction(() => !document.getElementById("importSuccess").hidden);
  await importPage.close();
}

async function popupThresholdState(popup) {
  return popup.evaluate(() => {
    const root = document.getElementById("root").shadowRoot;
    return {
      global: root.querySelector("#globalThresholdValue").value,
      overrideChecked: root.querySelector("#siteOverrideEnabled").checked,
      sitePanelHidden: root.querySelector(".site-override-panel").hidden,
      site: root.querySelector("#siteThresholdValue").value,
    };
  });
}

// The text a popup shows for a threshold: every digit, with the decimal symbol
// of the browser's UI language, which this test does not choose.
async function shownThreshold(popup, value) {
  return popup.evaluate((number) => {
    const decimal = new Intl.NumberFormat(chrome.i18n.getUILanguage())
      .formatToParts(1.5)
      .find((part) => part.type === "decimal").value;
    return String(number).replace(".", decimal);
  }, value);
}

async function waitForPopupGlobal(popup, expected) {
  await popup.waitForFunction((value) => (
    document.getElementById("root").shadowRoot.querySelector("#globalThresholdValue").value === value
  ), expected, { timeout: 8000 });
}

async function changeTextInPopup(popup, worker, text) {
  await popup.locator("#notificationText").fill(text);
  await waitForPersistentSettings(worker, (settings) => settings.scrollNotifierText === text, `text ${text}`);
}

async function tabThrough(popup, selector) {
  await popup.locator(selector).focus();
  await popup.keyboard.press("Tab");
}

// A popup left open during an import from the real import page must show the
// import and must not undo it from an untouched threshold field.
async function exerciseImportReconcilesStalePopup(context, worker, extensionOrigin) {
  await replaceSettings(worker, THRESHOLD_DRAFT_SETTINGS);
  const popup = await openPopup(context, extensionOrigin);
  await recordStorageWrites(worker);
  const imported = {
    ...THRESHOLD_DRAFT_SETTINGS,
    scrollNotifierThreshold: 20.5,
    scrollNotifierText: "Imported while a popup was open",
  };
  const sessionGeneration = () => worker.evaluate(() => (
    browser.storage.session.get("scrollNotifierSettingsGeneration")
      .then((stored) => stored.scrollNotifierSettingsGeneration)
  ));
  const generationBefore = await sessionGeneration();

  await importViaPage(context, extensionOrigin, imported);
  assert.equal(await sessionGeneration(), generationBefore + 1, "the import records its generation in session storage");
  await waitForPopupGlobal(popup, await shownThreshold(popup, 20.5));
  await changeTextInPopup(popup, worker, "Changed after import");
  await tabThrough(popup, "#globalThresholdValue");
  await popup.waitForTimeout(600);

  const stored = await getPersistentSettings(worker);
  assert.deepEqual({
    ui: (await popupThresholdState(popup)).global,
    threshold: stored.scrollNotifierThreshold,
    text: stored.scrollNotifierText,
    writtenThresholds: (await storageWrites(worker)).map((write) => write.scrollNotifierThreshold),
  }, {
    ui: await shownThreshold(popup, 20.5),
    threshold: 20.5,
    text: "Changed after import",
    writtenThresholds: [20.5, 20.5],
  }, "the import and the text change are the only writes");
  await popup.close();
}

async function exerciseImportReconcilesSiteOverride(context, worker, extensionOrigin, origin) {
  for (const [label, overrides, expectedControls] of [
    ["removed", { "manager.example": 1 }, { overrideChecked: false, sitePanelHidden: true }],
    ["replaced", { "manager.example": 1, "127.0.0.1": 10 }, { overrideChecked: true, sitePanelHidden: false, site: "10" }],
  ]) {
    await replaceSettings(worker, {
      ...THRESHOLD_DRAFT_SETTINGS,
      scrollNotifierSiteOverrides: { "manager.example": 1, "127.0.0.1": 8 },
    });
    const page = await openLongPage(context, `${origin}/import-site-${label}`);
    const popup = await openPopupForPage(context, worker, extensionOrigin, page);
    assert.deepEqual(await popupThresholdState(popup), {
      global: "7", overrideChecked: true, sitePanelHidden: false, site: "8",
    });
    await recordStorageWrites(worker);

    await importViaPage(context, extensionOrigin, {
      ...THRESHOLD_DRAFT_SETTINGS,
      scrollNotifierThreshold: 20.5,
      scrollNotifierSiteOverrides: overrides,
    });
    await waitForPopupGlobal(popup, await shownThreshold(popup, 20.5));
    const controls = await popupThresholdState(popup);
    assert.deepEqual(
      Object.fromEntries(Object.keys(expectedControls).map((key) => [key, controls[key]])),
      expectedControls,
      `${label}: the site controls follow the imported override`
    );

    await changeTextInPopup(popup, worker, `Site text, ${label}`);
    if (!controls.sitePanelHidden) {
      await tabThrough(popup, "#siteThresholdValue");
    }
    await tabThrough(popup, "#globalThresholdValue");
    await popup.waitForTimeout(600);
    const stored = await getPersistentSettings(worker);
    assert.deepEqual({
      overrides: stored.scrollNotifierSiteOverrides,
      threshold: stored.scrollNotifierThreshold,
      writes: (await storageWrites(worker)).length,
    }, { overrides, threshold: 20.5, writes: 2 }, `${label}: the stale popup recreates and changes nothing`);

    await popup.evaluate(() => document.getElementById("root").shadowRoot
      .querySelector("[aria-controls='siteSettingsManager']").click());
    const rows = await popup.evaluate(() => Array.from(document.getElementById("root").shadowRoot
      .querySelectorAll(".site-manager__item"), (item) => item.dataset.hostname));
    assert.deepEqual(rows, Object.keys(overrides).sort(), `${label}: the site manager lists the imported sites`);
    await popup.close();
    await page.close();
  }
}

// A draft that another popup's commit overtook still gives way to a later
// import, and a new edit after the import applies.
async function exerciseImportSupersedesOvertakenDraft(context, worker, extensionOrigin) {
  await replaceSettings(worker, THRESHOLD_DRAFT_SETTINGS);
  const first = await openPopup(context, extensionOrigin);
  const second = await openPopup(context, extensionOrigin);
  await recordStorageWrites(worker);

  await typeIntoThreshold(first, "#globalThresholdValue", "12");
  await typeIntoThreshold(second, "#globalThresholdValue", "9");
  await second.keyboard.press("Enter");
  await waitForPersistentSettings(worker, (settings) => settings.scrollNotifierThreshold === 9, "second popup commits 9");
  await importViaPage(context, extensionOrigin, { ...THRESHOLD_DRAFT_SETTINGS, scrollNotifierThreshold: 20.5 });
  await waitForPopupGlobal(first, await shownThreshold(first, 20.5));
  await tabThrough(first, "#globalThresholdValue");
  await first.waitForTimeout(600);
  assert.deepEqual(
    (await storageWrites(worker)).map((write) => write.scrollNotifierThreshold),
    [9, 20.5],
    "the overtaken draft is not written after the import"
  );

  await typeIntoThreshold(first, "#globalThresholdValue", "21");
  await first.keyboard.press("Enter");
  await waitForPersistentSettings(worker, (settings) => settings.scrollNotifierThreshold === 21, "a new edit after the import");
  await Promise.all([first.close(), second.close()]);
}

// Two popups editing the same threshold: the later commit wins, and closing a
// popup counts as committing at that moment.
async function exerciseConcurrentPopupsLastCommitWins(context, worker, extensionOrigin) {
  for (const finish of ["close", "Enter"]) {
    await replaceSettings(worker, THRESHOLD_DRAFT_SETTINGS);
    const first = await openPopup(context, extensionOrigin);
    const second = await openPopup(context, extensionOrigin);
    await recordStorageWrites(worker);

    await typeIntoThreshold(first, "#globalThresholdValue", "12");
    await typeIntoThreshold(second, "#globalThresholdValue", "9");
    await second.keyboard.press("Enter");
    await waitForPersistentSettings(worker, (settings) => settings.scrollNotifierThreshold === 9, `${finish}: 9 first`);
    if (finish === "close") {
      await first.close();
    } else {
      await first.keyboard.press("Enter");
    }
    await waitForPersistentSettings(worker, (settings) => settings.scrollNotifierThreshold === 12, `${finish}: 12 last`);
    assert.deepEqual(
      (await storageWrites(worker)).map((write) => write.scrollNotifierThreshold),
      [9, 12],
      `${finish}: each commit writes once`
    );
    await second.close();
    if (!first.isClosed()) {
      await first.close();
    }
  }
}

// An idle MV3 service worker can stop while a draft waits. The popup mirrors
// the draft to the restarted worker, so closing still commits it.
async function exerciseThresholdDraftSurvivesWorkerRestart(context, worker, extensionOrigin) {
  await replaceSettings(worker, THRESHOLD_DRAFT_SETTINGS);
  const popup = await openPopup(context, extensionOrigin);
  await typeIntoThreshold(popup, "#globalThresholdValue", "15");
  await popup.waitForTimeout(200);
  assert.equal(await worker.evaluate(() => thresholdDrafts.pendingCount()), 1);
  await worker.evaluate(() => {
    globalThis.__surfacedWorkerInstance = "before-restart";
  });

  const cdp = await context.newCDPSession(popup);
  await cdp.send("ServiceWorker.enable");
  await cdp.send("ServiceWorker.stopAllWorkers");
  let restarted = null;
  for (let attempt = 0; attempt < 100 && !restarted; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const candidate = context.serviceWorkers().at(-1);
    const mirrored = await candidate?.evaluate(() => (
      globalThis.__surfacedWorkerInstance === undefined && thresholdDrafts.pendingCount() === 1
    )).catch(() => false);
    if (mirrored) {
      restarted = candidate;
    }
  }
  assert.ok(restarted, "the popup mirrors its draft to the restarted worker");
  assert.equal((await getPersistentSettings(restarted)).scrollNotifierThreshold, 7, "the draft is still not stored");

  await popup.close();
  await waitForPersistentSettings(restarted, (settings) => settings.scrollNotifierThreshold === 15, "draft committed after a worker restart");
  return restarted;
}

async function waitForBadgeText(worker, url, expected, label) {
  let text;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    text = await badgeTextForUrl(worker, url);
    if (text === expected) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  throw new Error(`Timed out waiting for badge "${expected}" (last "${text}"): ${label}`);
}

async function exerciseBackForwardCacheResync(context, worker, extensionOrigin, origin) {
  const feedUrl = `${origin}/bfcache-feed`;
  const page = await openLongPage(context, feedUrl);
  await scrollPastThreshold(page);
  await waitForReminder(page);
  const badge = await badgeTextForUrl(worker, feedUrl);
  assert.notEqual(badge, "");

  async function leaveAndReturn(whileAway = async () => undefined) {
    await page.evaluate(() => {
      window.__surfacedBfcacheMarker = true;
    });
    await page.goto(`${origin}/bfcache-away`, { waitUntil: "load" });
    await page.waitForTimeout(200);
    await whileAway();
    // A back/forward cache restore fires pageshow but no new load event.
    await page.goBack({ waitUntil: "commit" });
    await page.waitForTimeout(300);
    assert.equal(
      await page.evaluate(() => window.__surfacedBfcacheMarker === true),
      true,
      "the feed must be restored from the back/forward cache"
    );
  }

  await leaveAndReturn();
  await waitForBadgeText(worker, feedUrl, badge, "a restored page republishes its cleared badge");
  assert.equal(await page.locator("#surfaced-notification-host").count(), 1);
  assert.equal(
    await page.locator("#surfaced-notification-host").isVisible(),
    true,
    "an unchanged restore shows the hidden reminder again"
  );

  const popup = await openPopup(context, extensionOrigin);
  await leaveAndReturn(() => clickSessionAction(popup, "paused"));
  await page.waitForFunction(() => !document.getElementById("surfaced-notification-host"));
  await page.evaluate(() => window.scrollBy(0, window.innerHeight * 2));
  await page.waitForTimeout(300);
  assert.equal(
    await page.locator("#surfaced-notification-host").count(),
    0,
    "a pause broadcast while the page was cached applies after restore"
  );
  assert.equal(await badgeTextForUrl(worker, feedUrl), "");

  await leaveAndReturn(() => clickSessionAction(popup, "active"));
  assert.equal(await page.locator("#surfaced-notification-host").count(), 0, "a resume while cached must not replay paused depth");
  await page.evaluate(() => window.scrollBy(0, window.innerHeight * 1.15));
  await waitForReminder(page);

  // The page never observes the paused state when both changes happen while it
  // is cached; the resume must still start a fresh cycle at its position.
  assert.notEqual(await badgeTextForUrl(worker, feedUrl), "");
  await leaveAndReturn(async () => {
    await clickSessionAction(popup, "paused");
    await clickSessionAction(popup, "active");
  });
  await page.waitForFunction(() => !document.getElementById("surfaced-notification-host"));
  await page.waitForTimeout(300);
  assert.equal(await badgeTextForUrl(worker, feedUrl), "", "a skipped pause cycle clears the restored badge");
  await page.evaluate(() => window.scrollBy(0, window.innerHeight * 0.5));
  await page.waitForTimeout(300);
  assert.equal(
    await page.locator("#surfaced-notification-host").count(),
    0,
    "a skipped pause cycle restarts depth from the restored position"
  );
  await page.evaluate(() => window.scrollBy(0, window.innerHeight * 0.7));
  await waitForReminder(page);
  await popup.close();
  await page.close();
}

// Answers this many session reads from web pages with an explicit failure
// before the background can: the background replies asynchronously, so a
// synchronous reply from a later listener wins. Every page read is counted.
async function failSessionReads(worker, count) {
  await worker.evaluate((failures) => {
    if (!globalThis.__surfacedSessionReads) {
      const probe = { failures: 0, reads: [] };
      probe.listener = (message, sender, sendResponse) => {
        if (message?.type !== "GET_SESSION_STATE" || !/^https?:/.test(sender.url || "")) {
          return undefined;
        }
        probe.reads.push(sender.url);
        if (probe.failures > 0) {
          probe.failures -= 1;
          sendResponse({ ok: false, error: "SESSION_STORAGE_READ_FAILED" });
        }
        return undefined;
      };
      chrome.runtime.onMessage.addListener(probe.listener);
      globalThis.__surfacedSessionReads = probe;
    }
    globalThis.__surfacedSessionReads.failures = failures;
  }, count);
}

async function sessionReadCount(worker, url) {
  return worker.evaluate((target) => (
    globalThis.__surfacedSessionReads.reads.filter((entry) => entry === target).length
  ), url);
}

async function stopFailingSessionReads(worker) {
  await worker.evaluate(() => {
    const probe = globalThis.__surfacedSessionReads;
    if (probe) {
      chrome.runtime.onMessage.removeListener(probe.listener);
      delete globalThis.__surfacedSessionReads;
    }
  });
}

async function exerciseSessionReadFailures(context, worker, extensionOrigin, origin) {
  const popup = await openPopup(context, extensionOrigin);

  // A real back/forward cache restore after a pause the cached page missed.
  // The first read fails, so the page drops its reminder and stays quiet; the
  // retry confirms the pause.
  const restoredUrl = `${origin}/session-read-restore`;
  const page = await openLongPage(context, restoredUrl);
  await scrollPastThreshold(page);
  await waitForReminder(page);
  await page.evaluate(() => {
    window.__surfacedBfcacheMarker = true;
  });
  await page.goto(`${origin}/session-read-away`, { waitUntil: "load" });
  await page.waitForTimeout(200);
  await clickSessionAction(popup, "paused");
  await failSessionReads(worker, 1);
  await page.goBack({ waitUntil: "commit" });
  await page.waitForTimeout(300);
  assert.equal(
    await page.evaluate(() => window.__surfacedBfcacheMarker === true),
    true,
    "the page must be restored from the back/forward cache"
  );
  await page.waitForFunction(() => !document.getElementById("surfaced-notification-host"), null, { timeout: 3000 })
    .catch(() => {
      throw new Error("a failed read after a real restore must drop the stale reminder");
    });
  await page.evaluate(() => window.scrollBy(0, window.innerHeight * 2));
  await page.waitForTimeout(600);
  assert.equal(await page.locator("#surfaced-notification-host").count(), 0, "the restored page stays quiet");
  assert.equal(await badgeTextForUrl(worker, restoredUrl), "");
  assert.equal(await sessionReadCount(worker, restoredUrl), 2, "the failed read is retried once");
  await clickSessionAction(popup, "active");
  await page.waitForTimeout(250);
  assert.equal(await page.locator("#surfaced-notification-host").count(), 0, "resume must not replay depth");
  await page.evaluate(() => window.scrollBy(0, window.innerHeight * 1.15));
  await waitForReminder(page);
  await page.close();

  // A page opened while paused and while every read fails stays quiet after
  // four reads. The next resume starts a fresh cycle at its position.
  await clickSessionAction(popup, "paused");
  await failSessionReads(worker, 100);
  const startupUrl = `${origin}/session-read-startup`;
  const startup = await openLongPage(context, startupUrl);
  await scrollPastThreshold(startup);
  await startup.waitForTimeout(1600);
  assert.equal(await startup.locator("#surfaced-notification-host").count(), 0, "an unverified pause stays quiet");
  assert.equal(await badgeTextForUrl(worker, startupUrl), "");
  assert.equal(await sessionReadCount(worker, startupUrl), 4, "reads stop after the last retry");
  await stopFailingSessionReads(worker);
  await clickSessionAction(popup, "active");
  await startup.waitForTimeout(250);
  assert.equal(await startup.locator("#surfaced-notification-host").count(), 0, "resume must not show an overdue reminder");
  await startup.evaluate(() => window.scrollBy(0, window.innerHeight * 1.15));
  await waitForReminder(startup);
  await startup.close();
  await popup.close();
}

async function clickSessionAction(popup, expectedState) {
  // Pausing uses the quiet action; resuming uses the banner shown while paused.
  await popup.evaluate(() => {
    const root = document.getElementById("root").shadowRoot;
    const banner = root.querySelector(".session-section");
    (banner.hidden ? root.querySelector(".pause-action") : root.querySelector(".session-action")).click();
  });
  await popup.waitForFunction((state) => (
    document.getElementById("root")?.shadowRoot
      ?.querySelector(".session-section")?.dataset.state === state
  ), expectedState, { timeout: 8000 });
}

async function badgeTextForUrl(worker, url) {
  return worker.evaluate((targetUrl) => new Promise((resolve, reject) => {
    chrome.tabs.query({}, (tabs) => {
      const queryError = chrome.runtime.lastError;
      if (queryError) {
        reject(new Error(queryError.message));
        return;
      }

      const tab = tabs.find((entry) => entry.url === targetUrl);
      if (!tab) {
        reject(new Error(`Tab not found: ${targetUrl}`));
        return;
      }

      chrome.action.getBadgeText({ tabId: tab.id }, (text) => {
        const badgeError = chrome.runtime.lastError;
        if (badgeError) reject(new Error(badgeError.message));
        else resolve(text);
      });
    });
  }), url);
}

const playwright = await loadPlaywright();
const extensionDirectory = await createUnpackedChromeBuild();
const profileDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "surfaced-chromium-profile-"));
const server = await startLongPageServer();
let context = null;

try {
  context = await launchContext(playwright.chromium, profileDirectory, extensionDirectory);
  let worker = await getServiceWorker(context);
  const workerUrl = new URL(worker.url());
  const extensionOrigin = `${workerUrl.protocol}//${workerUrl.host}`;
  await setPersistentSettings(worker, {
    scrollNotifierThreshold: 1,
    scrollNotifierText: "Initial extension smoke reminder",
    scrollNotifierEnabled: true,
    scrollNotifierDisabledDomains: [],
    scrollNotifierSiteOverrides: { "manager.example": 1 },
  });
  await exercisePopupClosePersistence(context, worker, extensionOrigin);
  await exerciseImportTabCloseDuringHeldWrite(context, worker, extensionOrigin);
  await exerciseSlowThresholdTyping(context, worker, extensionOrigin, server.origin);
  await exerciseIntentionalLowerThreshold(context, worker, extensionOrigin, server.origin);
  await exerciseThresholdDraftAcrossTabs(context, worker, extensionOrigin, server.origin);
  await exerciseThresholdDraftPopupLifecycle(context, worker, extensionOrigin);
  await exerciseImportReconcilesStalePopup(context, worker, extensionOrigin);
  await exerciseImportReconcilesSiteOverride(context, worker, extensionOrigin, server.origin);
  await exerciseImportSupersedesOvertakenDraft(context, worker, extensionOrigin);
  await exerciseConcurrentPopupsLastCommitWins(context, worker, extensionOrigin);
  worker = await exerciseThresholdDraftSurvivesWorkerRestart(context, worker, extensionOrigin);
  await replaceSettings(worker, {
    ...THRESHOLD_DRAFT_SETTINGS,
    scrollNotifierThreshold: 1,
    scrollNotifierText: "Initial extension smoke reminder",
  });
  await exerciseBackForwardCacheResync(context, worker, extensionOrigin, server.origin);
  await exerciseSessionReadFailures(context, worker, extensionOrigin, server.origin);

  const first = await openLongPage(context, `${server.origin}/first`);
  const second = await openLongPage(context, `${server.origin}/second`);
  await scrollPastThreshold(first);
  await scrollPastThreshold(second);
  await Promise.all([waitForReminder(first), waitForReminder(second)]);
  assert.notEqual(await badgeTextForUrl(worker, first.url()), "");
  assert.notEqual(await badgeTextForUrl(worker, second.url()), "");

  await first.evaluate(() => window.scrollTo(0, 0));
  await first.waitForFunction(() => !document.getElementById("surfaced-notification-host"));
  assert.equal(await badgeTextForUrl(worker, first.url()), "", "Home/back-to-top clears the badge");
  await scrollPastThreshold(first);
  await waitForReminder(first);

  for (const screens of [2, 3, 4, 3, 2, 1, 0]) {
    await second.evaluate((value) => window.scrollTo(0, window.innerHeight * value), screens);
    await second.waitForTimeout(130);
  }
  await second.waitForFunction(() => !document.getElementById("surfaced-notification-host"));
  assert.equal(await badgeTextForUrl(worker, second.url()), "", "animated back-to-top clears the badge");

  const endPage = await openLongPage(context, `${server.origin}/end-jump`);
  await endPage.evaluate(() => window.scrollTo(0, document.scrollingElement.scrollHeight));
  await waitForReminder(endPage);
  assert.notEqual(await badgeTextForUrl(worker, endPage.url()), "", "End contributes a bounded visible depth");

  const anchorPage = await openLongPage(context, `${server.origin}/anchor-jump`);
  await anchorPage.click("#anchor-jump");
  await waitForReminder(anchorPage);
  assert.notEqual(await badgeTextForUrl(worker, anchorPage.url()), "", "anchor navigation contributes depth");

  const elementPage = await openLongPage(context, `${server.origin}/element-scroll`);
  await elementPage.evaluate(() => window.scrollTo(0, window.innerHeight * 0.4));
  await elementPage.waitForTimeout(150);
  await elementPage.evaluate(() => {
    document.getElementById("element-scroll").scrollTop = 2000;
  });
  await elementPage.waitForTimeout(180);
  assert.equal(await elementPage.locator("#surfaced-notification-host").count(), 0, "switching targets does not charge the element's existing offset");
  await elementPage.evaluate(() => {
    document.getElementById("element-scroll").scrollTop = 2800;
  });
  await waitForReminder(elementPage);
  const elementBadge = await badgeTextForUrl(worker, elementPage.url());
  await elementPage.evaluate(() => {
    const target = document.getElementById("element-scroll");
    target.scrollTop = 5000;
  });
  await elementPage.waitForTimeout(150);
  await elementPage.evaluate(() => {
    const target = document.getElementById("element-scroll");
    target.scrollTop = 3000;
  });
  await elementPage.waitForTimeout(180);
  assert.equal(await elementPage.locator("#surfaced-notification-host").count(), 1, "virtual-list rebase away from the top keeps earned depth");
  assert.notEqual(await badgeTextForUrl(worker, elementPage.url()), "", "virtual-list rebase does not clear the badge");
  assert.notEqual(elementBadge, "");

  const spaPage = await openLongPage(context, `${server.origin}/spa-one`);
  await scrollPastThreshold(spaPage);
  await waitForReminder(spaPage);
  await spaPage.evaluate(() => history.pushState({}, "", "/spa-two"));
  await spaPage.waitForFunction(() => !document.getElementById("surfaced-notification-host"), null, { timeout: 3000 });
  assert.equal(await badgeTextForUrl(worker, spaPage.url()), "", "SPA pathname reset clears the badge");
  await spaPage.evaluate(() => window.scrollBy(0, window.innerHeight * 0.2));
  await spaPage.waitForTimeout(150);
  assert.equal(await spaPage.locator("#surfaced-notification-host").count(), 0, "first post-SPA event establishes a new baseline");
  await spaPage.evaluate(() => window.scrollBy(0, window.innerHeight * 1.1));
  await waitForReminder(spaPage);

  let popup = await openPopup(context, extensionOrigin);
  assert.equal(await popup.evaluate(() => (
    document.getElementById("root").shadowRoot.querySelector(".permission-section").dataset.state
  )), "granted", "required host access is confirmed through the Chromium adapter");
  const mirrorPopup = await openPopup(context, extensionOrigin);
  await clickSessionAction(popup, "paused");
  await mirrorPopup.waitForFunction(() => (
    document.getElementById("root")?.shadowRoot
      ?.querySelector(".session-section")?.dataset.state === "paused"
  ));
  await Promise.all([
    first.waitForFunction(() => !document.getElementById("surfaced-notification-host")),
    second.waitForFunction(() => !document.getElementById("surfaced-notification-host")),
  ]);
  assert.equal(await badgeTextForUrl(worker, first.url()), "");
  assert.equal(await badgeTextForUrl(worker, second.url()), "");

  const duringPause = await openLongPage(context, `${server.origin}/during-pause`);
  await scrollPastThreshold(duringPause);
  assert.equal(await duringPause.locator("#surfaced-notification-host").count(), 0);
  assert.equal(await badgeTextForUrl(worker, duringPause.url()), "");

  await clickSessionAction(popup, "active");
  await mirrorPopup.waitForFunction(() => (
    document.getElementById("root")?.shadowRoot
      ?.querySelector(".session-section")?.dataset.state === "active"
  ));
  await duringPause.waitForTimeout(250);
  assert.equal(await duringPause.locator("#surfaced-notification-host").count(), 0, "resume must not replay paused depth");
  await duringPause.evaluate(() => window.scrollBy(0, window.innerHeight * 1.15));
  await waitForReminder(duringPause);

  // A real browser-process restart clears session storage while preserving the
  // persistent local threshold in the same profile.
  await clickSessionAction(popup, "paused");
  await context.close();
  context = await launchContext(playwright.chromium, profileDirectory, extensionDirectory);
  popup = await openPopup(context, extensionOrigin);
  worker = await getServiceWorker(context);
  assert.equal(await popup.evaluate(() => (
    document.getElementById("root").shadowRoot.querySelector(".session-section").dataset.state
  )), "active");
  const storedThreshold = await worker.evaluate(() => new Promise((resolve) => {
    chrome.storage.local.get("scrollNotifierThreshold", (result) => resolve(result.scrollNotifierThreshold));
  }));
  assert.equal(storedThreshold, 1);

  console.log("Chromium unpacked-extension smoke: pass");
} finally {
  await context?.close().catch(() => undefined);
  await server.close();
  await fs.rm(extensionDirectory, { recursive: true, force: true });
  await fs.rm(profileDirectory, { recursive: true, force: true });
}
