import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import zlib from "node:zlib";
import { capturePageOptions, getStaticScene, MOTION_SCENES, STATIC_SCENES } from "../tools/capture/scene-definitions.mjs";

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

function contentType(filePath) {
  switch (path.extname(filePath)) {
    case ".html": return "text/html; charset=utf-8";
    case ".css": return "text/css; charset=utf-8";
    case ".js":
    case ".mjs": return "text/javascript; charset=utf-8";
    case ".json": return "application/json; charset=utf-8";
    case ".svg": return "image/svg+xml";
    case ".png": return "image/png";
    default: return "application/octet-stream";
  }
}

async function startServer() {
  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, "http://127.0.0.1");
      const requestedPath = path.resolve(repoRoot, `.${decodeURIComponent(url.pathname)}`);
      if (!requestedPath.startsWith(`${repoRoot}${path.sep}`)) {
        response.writeHead(403).end("Forbidden");
        return;
      }

      const stats = await fs.stat(requestedPath);
      const filePath = stats.isDirectory() ? path.join(requestedPath, "index.html") : requestedPath;
      const file = await fs.readFile(filePath);
      response.writeHead(200, { "Content-Type": contentType(filePath) });
      response.end(file);
    } catch (error) {
      response.writeHead(404).end("Not found");
    }
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

async function installClosedShadowProbe(page) {
  await page.addInitScript(() => {
    const originalAttachShadow = Element.prototype.attachShadow;
    const roots = new WeakMap();
    Object.defineProperty(window, "__surfacedTestShadowRoots", { value: roots });
    Element.prototype.attachShadow = function attachShadow(init) {
      const root = originalAttachShadow.call(this, init);
      roots.set(this, root);
      return root;
    };
  });
}

async function waitForReady(page) {
  await page.waitForFunction(() => document.documentElement.dataset.ready === "1");
}

async function popupFocus(page) {
  return page.evaluate(() => {
    const root = document.getElementById("root").shadowRoot;
    const active = root.activeElement;
    if (!active) return null;
    return {
      id: active.id,
      className: active.className,
      controls: active.getAttribute("aria-controls"),
      direction: active.dataset.direction || "",
      action: active.dataset.managerAction || "",
      hostname: active.closest(".site-manager__item")?.dataset.hostname || "",
      tagName: active.tagName,
      role: active.getAttribute("role"),
      tabIndex: active.tabIndex,
    };
  });
}

async function managerFocus(page) {
  const focus = await popupFocus(page);
  return focus ? { hostname: focus.hostname, action: focus.action } : null;
}

async function managerRowText(page, hostname, selector) {
  return page.evaluate(({ hostname, selector }) => (
    document.getElementById("root").shadowRoot
      .querySelector(`[data-hostname='${hostname}'] ${selector}`)?.textContent ?? null
  ), { hostname, selector });
}

async function managerActionCount(page, hostname, action) {
  return page.evaluate(({ hostname, action }) => (
    document.getElementById("root").shadowRoot
      .querySelectorAll(`[data-hostname='${hostname}'] [data-manager-action='${action}']`).length
  ), { hostname, action });
}

async function tabUntil(page, predicate, { backwards = false, limit = 60 } = {}) {
  for (let index = 0; index < limit; index += 1) {
    await page.keyboard.press(backwards ? "Shift+Tab" : "Tab");
    const focus = await popupFocus(page);
    if (predicate(focus)) return focus;
    if (!focus) {
      throw new Error("Keyboard traversal left the popup document before reaching the expected control");
    }
  }
  throw new Error("Expected popup control was not reached by keyboard traversal");
}

async function reminderMetrics(page) {
  return page.evaluate(() => {
    const host = document.getElementById("surfaced-notification-host");
    if (!host) return null;
    const root = window.__surfacedTestShadowRoots.get(host);
    const notification = root.querySelector(".notification");
    const close = root.querySelector(".notification__close");
    const icon = root.querySelector(".notification__icon");
    const message = root.querySelector(".notification__text");
    const water = root.querySelector(".notification__water");
    const notificationRect = notification.getBoundingClientRect();
    const closeRect = close.getBoundingClientRect();
    const iconRect = icon.getBoundingClientRect();
    const hostStyle = getComputedStyle(host);

    return {
      viewportWidth: document.documentElement.clientWidth,
      hostClientWidth: host.clientWidth,
      hostScrollWidth: host.scrollWidth,
      notificationLeft: notificationRect.left,
      notificationRight: notificationRect.right,
      closeLeft: closeRect.left,
      closeRight: closeRect.right,
      closeWidth: closeRect.width,
      closeHeight: closeRect.height,
      closeAriaLabel: close.getAttribute("aria-label"),
      hostDisplay: hostStyle.display,
      hostVisibility: hostStyle.visibility,
      hostOpacity: hostStyle.opacity,
      hostPosition: hostStyle.position,
      iconWidth: iconRect.width,
      iconAriaHidden: icon.getAttribute("aria-hidden"),
      svgAriaHidden: icon.querySelector("svg").getAttribute("aria-hidden"),
      messageRole: message.getAttribute("role"),
      messageLive: message.getAttribute("aria-live"),
      waterHidden: water.getAttribute("aria-hidden"),
      waterPointerEvents: getComputedStyle(water).pointerEvents,
      waveTimes: water.getAnimations({ subtree: true })
        .map((animation) => Math.round(animation.effect.getComputedTiming().endTime)),
      notificationRole: notification.getAttribute("role"),
      subtitleCount: root.querySelectorAll(".notification__sub").length,
      interactiveCount: root.querySelectorAll("button, a, [role='button']").length,
    };
  });
}

async function testReminderResponsiveness(browser, origin) {
  for (const { width, hasTouch } of [
    { width: 320, hasTouch: false },
    { width: 360, hasTouch: false },
    { width: 386, hasTouch: false },
    { width: 900, hasTouch: true },
  ]) {
    const page = await browser.newPage({ viewport: { width, height: 640 }, hasTouch, reducedMotion: "no-preference" });
    await installClosedShadowProbe(page);
    await page.goto(`${origin}/fixtures/marketing/long-article.html?threshold=1&zone=shallow`, {
      waitUntil: "networkidle",
    });
    await waitForReady(page);
    await page.waitForFunction(() => document.getElementById("surfaced-notification-host"));
    assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), hasTouch);
    // Hostile page CSS aimed at the reminder host. The fixture root is spared:
    // collapsing it scrolls the page to the top, which correctly hides the
    // reminder and made this check race the scroll handler.
    await page.addStyleTag({ content: `
      body > div:not(#fixture-root) {
        display: none;
        visibility: hidden;
        width: 1px;
        opacity: 0.01;
        transform: scale(0);
        filter: blur(10px);
      }
    ` });

    const metrics = await reminderMetrics(page);
    assert.ok(metrics, `reminder should be visible at ${width}px`);
    assert.ok(metrics.hostScrollWidth <= metrics.hostClientWidth, `host must not overflow at ${width}px`);
    assert.ok(metrics.notificationLeft >= 0, `reminder left edge must be visible at ${width}px`);
    assert.ok(metrics.notificationRight <= metrics.viewportWidth, `reminder right edge must be visible at ${width}px`);
    assert.ok(metrics.closeLeft >= 0 && metrics.closeRight <= metrics.viewportWidth, `close button must be visible at ${width}px`);
    assert.equal(metrics.closeAriaLabel, "Dismiss this reminder");
    assert.ok(metrics.closeWidth >= 44 && metrics.closeHeight >= 44, `close target must be at least 44px at ${width}px`);
    assert.equal(metrics.hostDisplay, "block");
    assert.equal(metrics.hostVisibility, "visible");
    assert.equal(metrics.hostOpacity, "1");
    assert.equal(metrics.hostPosition, "fixed");
    assert.equal(metrics.iconWidth, 32);
    assert.equal(metrics.iconAriaHidden, "true");
    assert.equal(metrics.svgAriaHidden, "true");
    assert.equal(metrics.messageRole, "status");
    assert.equal(metrics.messageLive, "polite");
    assert.equal(metrics.waterHidden, "true");
    assert.equal(metrics.waterPointerEvents, "none");
    assert.deepEqual(metrics.waveTimes, [4980, 4980], "both wave layers settle after the delay and two passes");
    assert.equal(metrics.notificationRole, null);
    assert.equal(metrics.subtitleCount, 0);
    assert.equal(metrics.interactiveCount, 1);
    const closeFocus = await page.evaluate(() => {
      const host = document.getElementById("surfaced-notification-host");
      const close = window.__surfacedTestShadowRoots.get(host).querySelector(".notification__close");
      close.focus();
      const style = getComputedStyle(close);
      return {
        active: close.getRootNode().activeElement === close,
        outlineStyle: style.outlineStyle,
        outlineWidth: style.outlineWidth,
      };
    });
    assert.equal(closeFocus.active, true, `close button must accept keyboard focus at ${width}px`);
    assert.notEqual(closeFocus.outlineStyle, "none", `close button must have visible focus at ${width}px`);
    assert.notEqual(closeFocus.outlineWidth, "0px", `close button focus must have non-zero width at ${width}px`);
    await page.keyboard.press(width === 360 ? "Space" : "Enter");
    await page.waitForFunction(() => !document.getElementById("surfaced-notification-host"));
    await page.close();
  }
}

// These localized reminders need three lines at 320px; textContent alone would
// still pass if the card clipped them. Firefox reports 1px of glyph overflow on
// text that fits at 390px, so the check allows exactly that much.
async function testLocalizedReminderFitsNarrowViewport(browser, origin) {
  const zoneMessageKeys = { mid: "notificationMid", deep: "notificationDeep" };
  for (const { locale, zone, width } of [
    { locale: "pl", zone: "deep", width: 320 },
    { locale: "fr", zone: "mid", width: 320 },
    { locale: "fr", zone: "deep", width: 320 },
    { locale: "fr", zone: "deep", width: 390 },
  ]) {
    const messages = JSON.parse(await fs.readFile(
      path.join(repoRoot, "shared", "_locales", locale, "messages.json"),
      "utf8"
    ));
    const page = await browser.newPage({ viewport: { width, height: 640 } });
    await installClosedShadowProbe(page);
    await page.goto(`${origin}/fixtures/marketing/long-article.html?threshold=1&zone=${zone}&locale=${locale}`, {
      waitUntil: "networkidle",
    });
    await waitForReady(page);
    await page.waitForFunction(() => document.getElementById("surfaced-notification-host"));
    const message = await page.evaluate(() => {
      const host = document.getElementById("surfaced-notification-host");
      const root = window.__surfacedTestShadowRoots.get(host);
      const title = root.querySelector(".notification__title");
      const wave = root.querySelector(".notification__water svg");
      return {
        text: title.textContent,
        aboveWave: title.getBoundingClientRect().bottom <= wave.getBoundingClientRect().top,
        scrollHeight: title.scrollHeight,
        clientHeight: title.clientHeight,
      };
    });
    assert.equal(message.text, messages[zoneMessageKeys[zone]].message);
    assert.ok(message.aboveWave, `${locale} ${zone} reminder text stays above the wave at ${width}px`);
    assert.ok(
      message.scrollHeight - message.clientHeight <= 1,
      `${locale} ${zone} reminder must be fully visible at ${width}px (${message.scrollHeight}px content in ${message.clientHeight}px)`
    );
    await page.close();
  }
}

async function testReminderCycleAndSessionPause(browser, origin) {
  const page = await browser.newPage({ viewport: { width: 360, height: 640 } });
  await installClosedShadowProbe(page);
  await page.goto(`${origin}/fixtures/marketing/long-article.html?threshold=1&zone=shallow`, {
    waitUntil: "networkidle",
  });
  await waitForReady(page);
  await page.waitForFunction(() => document.getElementById("surfaced-notification-host"));

  await page.evaluate(() => {
    const host = document.getElementById("surfaced-notification-host");
    window.__surfacedTestShadowRoots.get(host).querySelector(".notification__close").click();
  });
  await page.waitForFunction(() => !document.getElementById("surfaced-notification-host"));
  await page.evaluate(() => window.scrollBy(0, window.innerHeight * 1.15));
  await page.waitForFunction(() => document.getElementById("surfaced-notification-host"));

  const pauseResponse = await page.evaluate(() => browser.runtime.sendMessage({
    type: "SET_SESSION_PAUSED",
    paused: true,
  }));
  assert.deepEqual(pauseResponse, { ok: true, paused: true, resumeCount: 0 });
  await page.waitForFunction(() => !document.getElementById("surfaced-notification-host"));
  const lastBadgeMessage = await page.evaluate(() => (
    window.__SURFACED_CAPTURE__.runtimeMessages
      .filter((message) => message.type === "SCROLL_DEPTH")
      .at(-1)
  ));
  assert.deepEqual(lastBadgeMessage, { type: "SCROLL_DEPTH", value: 0 });
  await page.close();

  const pausedPage = await browser.newPage({ viewport: { width: 360, height: 640 } });
  await installClosedShadowProbe(pausedPage);
  await pausedPage.goto(`${origin}/fixtures/marketing/long-article.html?threshold=1&zone=mid&sessionPaused=1`, {
    waitUntil: "networkidle",
  });
  await waitForReady(pausedPage);
  assert.equal(await pausedPage.locator("#surfaced-notification-host").count(), 0);

  const resumeResponse = await pausedPage.evaluate(() => browser.runtime.sendMessage({
    type: "SET_SESSION_PAUSED",
    paused: false,
  }));
  assert.deepEqual(resumeResponse, { ok: true, paused: false, resumeCount: 1 });
  await pausedPage.waitForTimeout(180);
  assert.equal(await pausedPage.locator("#surfaced-notification-host").count(), 0, "resume must not show overdue reminder");
  await pausedPage.evaluate(() => window.scrollBy(0, window.innerHeight * 1.1));
  await pausedPage.waitForFunction(() => document.getElementById("surfaced-notification-host"));
  await pausedPage.close();

  // A transient read failure is retried. Tracking starts where the retry
  // confirms the session, so the page scrolls only after that.
  const failurePage = await browser.newPage({ viewport: { width: 360, height: 640 } });
  await installClosedShadowProbe(failurePage);
  await failurePage.goto(`${origin}/fixtures/marketing/long-article.html?threshold=1&zone=shallow&scrollScreens=0&sessionGetFailures=1`, {
    waitUntil: "networkidle",
  });
  await waitForReady(failurePage);
  await failurePage.waitForFunction(() => (
    window.__SURFACED_CAPTURE__.runtimeMessages
      .filter((message) => message.type === "GET_SESSION_STATE").length === 2
  ));
  assert.equal(await failurePage.locator("#surfaced-notification-host").count(), 0);
  await failurePage.evaluate(() => window.scrollBy(0, window.innerHeight * 1.1));
  await failurePage.waitForFunction(() => document.getElementById("surfaced-notification-host"));
  await failurePage.close();

  const settingsFailurePage = await browser.newPage({ viewport: { width: 360, height: 640 } });
  await installClosedShadowProbe(settingsFailurePage);
  await settingsFailurePage.goto(`${origin}/fixtures/marketing/long-article.html?threshold=1&zone=shallow&storageGetFailures=1`, {
    waitUntil: "networkidle",
  });
  await waitForReady(settingsFailurePage);
  assert.equal(
    await settingsFailurePage.locator("#surfaced-notification-host").count(),
    0,
    "content tracking must fail closed when the persisted settings snapshot is unavailable",
  );
  await settingsFailurePage.evaluate(() => browser.storage.local.set({ scrollNotifierThreshold: 1 }));
  await settingsFailurePage.waitForTimeout(180);
  await settingsFailurePage.evaluate(() => window.scrollBy(0, window.innerHeight * 1.1));
  await settingsFailurePage.waitForFunction(() => document.getElementById("surfaced-notification-host"));
  await settingsFailurePage.close();
}

async function badgeValues(page) {
  return page.evaluate(() => window.__SURFACED_CAPTURE__.runtimeMessages
    .filter((message) => message.type === "SCROLL_DEPTH")
    .map((message) => message.value));
}

async function visibleReminder(page) {
  return page.evaluate(() => {
    const host = document.getElementById("surfaced-notification-host");
    if (!host) return null;
    const card = window.__surfacedTestShadowRoots.get(host).querySelector(".notification");
    return {
      depth: Number(card.dataset.depth),
      text: card.querySelector(".notification__title").textContent,
    };
  });
}

// Every step below changes the integer badge. The content script sends it in
// the same task that shows, replaces, or hides the reminder, so a new badge
// message means this position has been fully processed.
async function scrollToScreens(page, screens, expectedBadge) {
  const sent = (await badgeValues(page)).length;
  await page.evaluate((target) => window.scrollTo(0, target * window.innerHeight), screens);
  await page.waitForFunction(({ sent, expectedBadge }) => {
    const values = window.__SURFACED_CAPTURE__.runtimeMessages
      .filter((message) => message.type === "SCROLL_DEPTH");
    return values.length > sent && values.at(-1).value === expectedBadge;
  }, { sent, expectedBadge });
}

async function dismissVisibleReminder(page) {
  await page.evaluate(() => {
    const host = document.getElementById("surfaced-notification-host");
    window.__surfacedTestShadowRoots.get(host).querySelector(".notification__close").click();
  });
  assert.equal(await visibleReminder(page), null);
}

// Writes stored settings, or imports them through the background message, and
// waits until the content script has reloaded them once its settle window has
// passed. The first storage read after the change is that reload; the content
// script applies it in a reaction to the read, which runs before a later task.
async function changeSettingsAndSettle(page, { set = null, imported = null }) {
  await page.evaluate(async ({ set, imported }) => {
    const area = browser.storage.local;
    const read = area.get;
    let changed = false;
    browser.storage.onChanged.addListener(() => {
      changed = true;
    });
    const reloaded = new Promise((resolve) => {
      area.get = function readAfterChange(...args) {
        const result = read.apply(this, args);
        if (changed) {
          area.get = read;
          const done = () => setTimeout(resolve, 0);
          result.then(done, done);
        }
        return result;
      };
    });

    if (imported) {
      const response = await browser.runtime.sendMessage({ type: "SURFACED_SETTINGS_REPLACE", settings: imported });
      if (!response?.ok) {
        throw new Error(`Import failed: ${response?.error}`);
      }
    } else {
      await area.set(set);
    }
    await reloaded;
  }, { set, imported });
}

const DISMISSAL_FIXTURE = "/fixtures/marketing/long-article.html?zone=shallow&locale=pl&threshold=1&text=ABC";

async function openDismissalPage(browser, origin, query = "") {
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
  await installClosedShadowProbe(page);
  await page.goto(`${origin}${DISMISSAL_FIXTURE}${query}`, { waitUntil: "networkidle" });
  await waitForReady(page);
  assert.ok(
    await page.evaluate(() => document.documentElement.scrollHeight >= window.innerHeight * 4.8),
    "the fixture must scroll past every depth this test visits"
  );
  assert.deepEqual(await visibleReminder(page), { depth: 1, text: "ABC" });
  assert.equal((await badgeValues(page)).at(-1), 1);

  // Dismiss level 2, then check that it stays dismissed when nothing changes.
  await scrollToScreens(page, 2.2, 2);
  assert.equal((await visibleReminder(page))?.depth, 2);
  await dismissVisibleReminder(page);
  await scrollToScreens(page, 1.3, 1);
  assert.equal(await visibleReminder(page), null);
  await scrollToScreens(page, 2.2, 2);
  assert.equal(await visibleReminder(page), null);
  await scrollToScreens(page, 1.3, 1);
  assert.equal(await visibleReminder(page), null);
  return page;
}

// A dismissed level stays dismissed for the scroll cycle when a settings
// change leaves this page's effective threshold as it was.
async function testDismissedReminderAcrossSettingsChanges(browser, origin) {
  const scenarios = [
    { name: "no settings change" },
    { name: "another site's threshold", set: { scrollNotifierSiteOverrides: { "elsewhere.example": 12 } } },
    { name: "another site turned off", set: { scrollNotifierDisabledDomains: ["elsewhere.example"] } },
    { name: "reminder text", set: { scrollNotifierText: "DEF" }, text: "DEF" },
    {
      name: "global threshold hidden by this site's value",
      query: "&siteOverrides=127.0.0.1%3A1",
      set: { scrollNotifierThreshold: 9 },
    },
    { name: "this site's value added at the same number", set: { scrollNotifierSiteOverrides: { "127.0.0.1": 1 } } },
    {
      name: "this site's equal value removed",
      query: "&siteOverrides=127.0.0.1%3A1",
      set: { scrollNotifierSiteOverrides: {} },
    },
    {
      name: "identical settings written again",
      set: { scrollNotifierThreshold: 1, scrollNotifierText: "ABC", scrollNotifierEnabled: true },
    },
    {
      name: "import keeping this page's threshold",
      imported: {
        scrollNotifierThreshold: 1,
        scrollNotifierText: "GHI",
        scrollNotifierEnabled: true,
        scrollNotifierDisabledDomains: ["elsewhere.example"],
        scrollNotifierSiteOverrides: { "other.example": 3 },
      },
      text: "GHI",
    },
  ];

  for (const { name, query = "", set = null, imported = null, text = "ABC" } of scenarios) {
    const page = await openDismissalPage(browser, origin, query);
    if (set || imported) {
      const badgesBefore = (await badgeValues(page)).length;
      await changeSettingsAndSettle(page, { set, imported });
      assert.equal(await visibleReminder(page), null, `${name}: the reload shows nothing`);
      assert.equal((await badgeValues(page)).length, badgesBefore, `${name}: the badge is unchanged`);
    }

    await scrollToScreens(page, 2.2, 2);
    assert.equal(await visibleReminder(page), null, `${name}: level 2 stays dismissed`);
    await scrollToScreens(page, 3.2, 3);
    assert.equal((await visibleReminder(page))?.depth, 3, `${name}: level 3 still appears`);
    await scrollToScreens(page, 2.2, 2);
    assert.equal(await visibleReminder(page), null, `${name}: back at dismissed level 2`);

    // Surfacing below the first threshold starts a new cycle.
    await scrollToScreens(page, 1.3, 1);
    await scrollToScreens(page, 0.6, 0);
    assert.equal(await visibleReminder(page), null);
    await scrollToScreens(page, 1.3, 1);
    assert.deepEqual(await visibleReminder(page), { depth: 1, text }, `${name}: a new cycle uses the current text`);
    await scrollToScreens(page, 2.2, 2);
    assert.equal((await visibleReminder(page))?.depth, 2, `${name}: level 2 is rearmed`);
    await page.close();
  }

  // A different global threshold still recalculates the levels and lowers the
  // dismissal to the level the page is now in, so level 2 can appear again.
  const raised = await openDismissalPage(browser, origin);
  const raisedBadges = (await badgeValues(raised)).length;
  await changeSettingsAndSettle(raised, { set: { scrollNotifierThreshold: 1.2 } });
  assert.equal(await visibleReminder(raised), null);
  assert.equal((await badgeValues(raised)).length, raisedBadges, "1.3 screens is still past 1.2");
  await scrollToScreens(raised, 2.6, 2);
  assert.equal((await visibleReminder(raised))?.depth, 2, "level 2 is rearmed at 2 × 1.2 screens");
  await scrollToScreens(raised, 3.7, 3);
  assert.equal((await visibleReminder(raised))?.depth, 3);
  await raised.close();

  // A new value for this site takes effect at once: 1.3 screens is now below
  // the page's threshold of 2, which ends the cycle and clears the badge.
  const overridden = await openDismissalPage(browser, origin);
  await changeSettingsAndSettle(overridden, { set: { scrollNotifierSiteOverrides: { "127.0.0.1": 2 } } });
  assert.equal((await badgeValues(overridden)).at(-1), 0);
  assert.equal(await visibleReminder(overridden), null);
  await scrollToScreens(overridden, 2.2, 2);
  assert.deepEqual(await visibleReminder(overridden), { depth: 1, text: "ABC" });
  await overridden.close();
}

async function testRestoredPageSessionRefreshFailure(browser, origin) {
  const page = await browser.newPage({ viewport: { width: 360, height: 640 } });
  await installClosedShadowProbe(page);
  await page.goto(`${origin}/fixtures/marketing/long-article.html?threshold=1&zone=shallow`, {
    waitUntil: "networkidle",
  });
  await waitForReady(page);
  await page.waitForFunction(() => document.getElementById("surfaced-notification-host"));
  await page.evaluate(() => browser.runtime.sendMessage({ type: "SET_SESSION_PAUSED", paused: true }));
  await page.waitForFunction(() => !document.getElementById("surfaced-notification-host"));

  // A back/forward cache restore refreshes the session state; that read fails.
  await page.evaluate(() => {
    window.__SURFACED_CAPTURE__.sessionFailureState.get = 1;
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
  await page.waitForFunction(() => window.__SURFACED_CAPTURE__.sessionFailureState.get === 0);
  await page.waitForTimeout(180);
  await page.evaluate(() => window.scrollBy(0, window.innerHeight * 1.5));
  await page.waitForTimeout(300);
  assert.equal(
    await page.locator("#surfaced-notification-host").count(),
    0,
    "a failed session refresh after restore must keep the known pause"
  );
  assert.deepEqual(await page.evaluate(() => (
    window.__SURFACED_CAPTURE__.runtimeMessages
      .filter((message) => message.type === "SCROLL_DEPTH")
      .at(-1)
  )), { type: "SCROLL_DEPTH", value: 0 }, "the restored page republishes a cleared badge");
  await page.close();
}

// ── Session state recovery ──────────────────────────────────────────────────
// scrollScreens=0 loads the content script without a demo scroll, so every
// scroll below happens at a known point relative to the session reads.
const SESSION_FIXTURE = "/fixtures/marketing/long-article.html?threshold=1&zone=shallow&scrollScreens=0";
// Reads start at 0, 100, 400 and 1400 ms; this waits past the last one.
const SESSION_RETRY_WINDOW_MS = 1700;

// Records every insertion and removal of the reminder host from the first
// script on, so a reminder shown and hidden between two checks still counts.
async function installReminderRecorder(page) {
  await page.addInitScript(() => {
    const events = [];
    Object.defineProperty(window, "__surfacedReminderEvents", { value: events });
    new MutationObserver((records) => {
      records.forEach((record) => {
        record.addedNodes.forEach((node) => {
          if (node.id === "surfaced-notification-host") events.push("added");
        });
        record.removedNodes.forEach((node) => {
          if (node.id === "surfaced-notification-host") events.push("removed");
        });
      });
    }).observe(document, { childList: true, subtree: true });
  });
}

async function sessionSnapshot(page) {
  return page.evaluate(() => {
    const capture = window.__SURFACED_CAPTURE__;
    const events = window.__surfacedReminderEvents;
    return {
      reminder: Boolean(document.getElementById("surfaced-notification-host")),
      added: events.filter((event) => event === "added").length,
      removed: events.filter((event) => event === "removed").length,
      depths: capture.runtimeMessages
        .filter((message) => message.type === "SCROLL_DEPTH")
        .map((message) => message.value),
      reads: capture.runtimeMessages.filter((message) => message.type === "GET_SESSION_STATE").length,
    };
  });
}

function assertSessionQuiet(snapshot, label) {
  assert.equal(snapshot.reminder, false, `${label}: no reminder is visible`);
  assert.equal(snapshot.added, 0, `${label}: no reminder was shown at any point`);
  assert.deepEqual(
    snapshot.depths.filter((value) => value !== 0),
    [],
    `${label}: no positive depth was sent (${snapshot.depths.join(", ")})`
  );
}

// Waits until the content script has sent this many session reads, or the
// retry window has passed; the caller's assertions check the count. A read's
// answer is applied in the task that delivers it.
async function waitForSessionReads(page, count, timeout = 2500) {
  await page.waitForFunction((expected) => (
    window.__SURFACED_CAPTURE__.runtimeMessages
      .filter((message) => message.type === "GET_SESSION_STATE").length >= expected
  ), count, { timeout }).catch(() => undefined);
  await page.waitForTimeout(30);
}

// Reach the resting state before a restore without sleeping through the wave.
async function finishReminderAnimations(page) {
  await page.evaluate(() => {
    const host = document.getElementById("surfaced-notification-host");
    const card = window.__surfacedTestShadowRoots.get(host).querySelector(".notification");
    for (const animation of card.getAnimations({ subtree: true })) animation.finish();
  });
}

// How the reminder is actually rendered, not only whether its host exists:
// visibility, whether a click there reaches it, whether its dismiss control
// can take focus, its live region, and whether its entrance animation runs.
async function reminderRendering(page) {
  return page.evaluate(() => {
    const host = document.getElementById("surfaced-notification-host");
    if (!host) {
      return null;
    }
    const root = window.__surfacedTestShadowRoots.get(host);
    const card = root.querySelector(".notification");
    const close = root.querySelector(".notification__close");
    const rect = card.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    close.focus();
    const focusable = root.activeElement === close;
    close.blur();
    return {
      visibility: getComputedStyle(card).visibility,
      hitTestable: hit === host,
      focusable,
      live: root.querySelector(".notification__text").getAttribute("aria-live"),
      depth: Number(card.dataset.depth),
      animations: card.getAnimations({ subtree: true }).map((animation) => animation.playState),
    };
  });
}

function assertReminderHidden(rendering, label) {
  assert.ok(rendering, `${label}: the reminder host is kept for the cycle`);
  assert.deepEqual(
    { visibility: rendering.visibility, hitTestable: rendering.hitTestable, focusable: rendering.focusable, live: rendering.live },
    { visibility: "hidden", hitTestable: false, focusable: false, live: "off" },
    `${label}: the reminder is hidden, inert and silent`
  );
}

// Restores the page while the next storage.local read is held. The held read
// returns what storage held when it was made. Settings written first stand for
// a change made while the page was cached; the restore drops their reload.
async function restoreWithHeldSettings(page, settings, { holdSession = false } = {}) {
  await page.evaluate(async ({ settings, holdSession }) => {
    const area = browser.storage.local;
    const read = area.get;
    if (settings) {
      await area.set(settings);
    }
    area.get = function heldRead(...args) {
      area.get = read;
      const result = read.apply(this, args);
      return new Promise((resolve, reject) => {
        window.__releaseSettingsRead = () => result.then(resolve, reject);
      });
    };
    if (holdSession) {
      window.__SURFACED_CAPTURE__.sessionGetFaults.push("hold");
    }
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  }, { settings, holdSession });
}

async function releaseSettingsRead(page) {
  await page.waitForFunction(() => typeof window.__releaseSettingsRead === "function");
  await page.evaluate(() => window.__releaseSettingsRead());
  await page.waitForTimeout(50);
}

// Restores with both reads held. The settings read answers first; storage
// then changes, and the session answers while the change's settle window is
// still open.
async function restoreThenChangeSettings(page, changes, { gap = 0 } = {}) {
  await restoreWithHeldSettings(page, null, { holdSession: true });
  await releaseSettingsRead(page);
  await waitForHeldSessionRead(page);
  for (const [index, change] of changes.entries()) {
    if (index > 0 && gap > 0) {
      await page.waitForTimeout(gap);
    }
    await page.evaluate((values) => browser.storage.local.set(values), change);
  }
  await releaseSessionRead(page);
}

async function restoreWithHeldSession(page) {
  await page.evaluate(() => window.__SURFACED_CAPTURE__.sessionGetFaults.push("hold"));
  await restoreFromCache(page);
  await waitForHeldSessionRead(page);
}

async function waitForHeldSessionRead(page) {
  await page.waitForFunction(() => window.__SURFACED_CAPTURE__.heldSessionGets > 0, null, { timeout: 2500 })
    .catch(() => {
      throw new Error("no session read reached the held reply: the content script did not read again");
    });
}

async function releaseSessionRead(page) {
  await page.evaluate(() => window.__SURFACED_CAPTURE__.releaseSessionGet());
  await page.waitForTimeout(30);
}

// Scrolls in steps below the large-jump limit and leaves time for the
// throttled handler, so a reminder that tracking would show has appeared.
async function scrollScreensBy(page, screens, { target = null } = {}) {
  const steps = Math.ceil(screens / 0.75);
  for (let step = 0; step < steps; step += 1) {
    await page.evaluate(({ delta, target }) => {
      const element = target ? document.getElementById(target) : null;
      if (element) {
        element.scrollTop += delta * window.innerHeight;
      } else {
        window.scrollBy(0, delta * window.innerHeight);
      }
    }, { delta: screens / steps, target });
    await page.waitForTimeout(140);
  }
  await page.waitForTimeout(160);
}

async function waitForSessionReminder(page, label) {
  await page.waitForFunction(() => document.getElementById("surfaced-notification-host"), null, { timeout: 2500 })
    .catch(() => {
      throw new Error(`${label}: the reminder did not appear`);
    });
}

async function broadcastSession(page, paused) {
  const response = await page.evaluate((value) => browser.runtime.sendMessage({
    type: "SET_SESSION_PAUSED",
    paused: value,
  }), paused);
  assert.equal(response?.ok, true);
}

// Changes the background's session state while the page's listener is
// detached, as when a broadcast cannot reach a page in the back/forward cache.
async function changeSessionUnseen(page, pausedValues) {
  await page.evaluate(async (values) => {
    const capture = window.__SURFACED_CAPTURE__;
    const listeners = capture.runtimeListeners.splice(0);
    try {
      for (const paused of values) {
        await browser.runtime.sendMessage({ type: "SET_SESSION_PAUSED", paused });
      }
    } finally {
      capture.runtimeListeners.push(...listeners);
    }
  }, pausedValues);
}

// A simulated restore: the event a back/forward cache restore fires, without
// the browser's navigation. The Chromium extension smoke covers real restores.
async function restoreFromCache(page) {
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
}

async function clearSessionRecords(page) {
  await page.evaluate(() => {
    window.__SURFACED_CAPTURE__.runtimeMessages.length = 0;
    window.__surfacedReminderEvents.length = 0;
  });
}

async function openActiveReminderPage(open) {
  const page = await open("");
  await scrollScreensBy(page, 1.25);
  await waitForSessionReminder(page, "active page");
  return page;
}

async function addScrollBox(page) {
  await page.evaluate(() => {
    const box = document.createElement("div");
    box.id = "session-scroll-box";
    box.style.cssText = "position: fixed; inset: 0; overflow: auto; background: #fff; z-index: 1;";
    const content = document.createElement("div");
    content.style.height = `${window.innerHeight * 10}px`;
    box.append(content);
    document.body.append(box);
  });
}

async function testViewportDepth(browser, origin, browserName) {
  async function open(threshold, viewport, options = {}) {
    const page = await browser.newPage({ viewport, ...options });
    await installClosedShadowProbe(page);
    await installReminderRecorder(page);
    await page.goto(`${origin}/fixtures/marketing/long-article.html?threshold=${threshold}&zone=shallow&scrollScreens=0`);
    await waitForReady(page);
    // Keep a stable scroll range as the viewport changes, independent of text reflow.
    await page.evaluate(() => {
      const fixture = document.getElementById("fixture-root");
      fixture.replaceChildren();
      fixture.style.minHeight = "12000px";
    });
    return page;
  }

  async function move(page, position, target = null) {
    await page.evaluate(({ position, target }) => {
      if (target) {
        document.getElementById(target).scrollTop = position;
      } else {
        window.scrollTo(0, position);
      }
    }, { position, target });
    // A movement that keeps its badge cannot be awaited via a badge message.
    // Allow a scroll event and the production 100 ms trailing throttle to run.
    await page.waitForTimeout(140);
    assert.equal(await page.evaluate((id) => (
      id ? document.getElementById(id).scrollTop : window.scrollY
    ), target), position);
  }

  async function resize(page, width, height, position) {
    await page.setViewportSize({ width, height });
    await animationFrames(page);
    assert.deepEqual(await page.evaluate(() => [window.innerHeight, window.scrollY]), [height, position]);
  }

  async function expectDepth(page, badges, depth, label) {
    assert.deepEqual(await badgeValues(page), badges, `${label}: SCROLL_DEPTH values`);
    assert.equal((await visibleReminder(page))?.depth ?? 0, depth, `${label}: reminder level`);
  }

  const desktop = await open(7, { width: 1000, height: 700 });
  try {
    await move(desktop, 1400);
    await move(desktop, 2800);
    await resize(desktop, 1000, 350, 2800);
    await expectDepth(desktop, [0], 0, "resize at four screens");
    await move(desktop, 2801);
    await expectDepth(desktop, [0], 0, "first pixel in the shorter viewport");
    await move(desktop, 3150);
    await move(desktop, 3850);
    await expectDepth(desktop, [0, 7], 1, "three additional screens at 350px");

    await resize(desktop, 1000, 1050, 3850);
    await expectDepth(desktop, [0, 7], 1, "increase height with reminder visible");
    await move(desktop, 3851);
    await expectDepth(desktop, [0, 7], 1, "first pixel in the taller viewport");
    await move(desktop, 4900);
    await expectDepth(desktop, [0, 7, 8], 1, "one more screen at 1050px");

    await dismissVisibleReminder(desktop);
    await resize(desktop, 1000, 700, 4900);
    await move(desktop, 4901);
    await expectDepth(desktop, [0, 7, 8], 0, "dismissal across resize and movement");

    await addScrollBox(desktop);
    await move(desktop, 50, "session-scroll-box");
    await expectDepth(desktop, [0, 7, 8], 0, "custom panel baseline");
    await move(desktop, 0, "session-scroll-box");
    await expectDepth(desktop, [0, 7, 8, 7], 0, "custom panel return with positive pixel balance");
    await resize(desktop, 1000, 350, 4901);
    await move(desktop, 700, "session-scroll-box");
    await expectDepth(desktop, [0, 7, 8, 7, 9], 0, "custom panel uses the new window height");
    const desktopState = await sessionSnapshot(desktop);
    assert.equal(desktopState.added, 1, "only the first genuine crossing shows a reminder");
    assert.equal(desktopState.removed, 1, "only dismissal removes the reminder");
    console.log(`Desktop height, dismissal, and custom panel: pass (badges ${desktopState.depths.join(", ")})`);
  } finally {
    await desktop.close();
  }

  const trips = await open(0.5, { width: 1000, height: 350 });
  try {
    const badges = [0];
    for (let trip = 1; trip <= 14; trip += 1) {
      await resize(trips, 1000, 350, 0);
      await move(trips, 350);
      badges.push(1);
      await expectDepth(trips, badges, 2, `trip ${trip} down`);
      await resize(trips, 1000, 700, 350);
      await move(trips, 0);
      badges.push(0);
      await expectDepth(trips, badges, 0, `trip ${trip} back to top`);
    }
    const tripState = await sessionSnapshot(trips);
    assert.equal(tripState.added, 14);
    assert.equal(tripState.removed, 14);
    console.log("Exact top: pass (14 trips at threshold 0.5, badge 1 to 0 and reminder removed each time)");
  } finally {
    await trips.close();
  }

  // A threshold below one screen: the reminder comes first, and the badge
  // (SCROLL_DEPTH 0 is an empty badge) waits for one full screen.
  const fractional = await open(0.5, { width: 1000, height: 1000 });
  try {
    await move(fractional, 499);
    await expectDepth(fractional, [0], 0, "just below a 0.5 threshold");
    await move(fractional, 500);
    await expectDepth(fractional, [0], 1, "first reminder with an empty badge");
    await move(fractional, 999);
    await expectDepth(fractional, [0], 1, "one pixel short of a full screen");
    await move(fractional, 1000);
    await expectDepth(fractional, [0, 1], 2, "one full screen");
    await move(fractional, 999);
    await expectDepth(fractional, [0, 1, 0], 1, "back below one full screen");
    await move(fractional, 1000);
    await dismissVisibleReminder(fractional);
    await move(fractional, 1001);
    await expectDepth(fractional, [0, 1, 0, 1], 0, "dismissal keeps the badge");
    await move(fractional, 499);
    await expectDepth(fractional, [0, 1, 0, 1, 0], 0, "back below the threshold");
    const fractionalState = await sessionSnapshot(fractional);
    assert.equal(fractionalState.added, 4, "shown at 500, replaced at 1000, 999 and 1000");
    assert.equal(fractionalState.removed, 4, "three replacements and one dismissal");
    console.log(`Fractional threshold: pass (0.5 at 1000px; badges ${fractionalState.depths.join(", ")})`);
  } finally {
    await fractional.close();
  }

  const mobileOptions = browserName === "chromium"
    ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 }
    : {};
  const mobile = await open(7, { width: 390, height: 844 }, mobileOptions);
  try {
    await move(mobile, 1688);
    await move(mobile, 3376);
    await resize(mobile, 844, 390, 3376);
    await move(mobile, 3766);
    await expectDepth(mobile, [0], 0, "mobile-sized portrait to landscape");
    await resize(mobile, 390, 480, 3766);
    await move(mobile, 4246);
    await expectDepth(mobile, [0], 0, "short viewport with keyboard-like dimensions");
    for (const height of [824, 784, 824, 844]) {
      await resize(mobile, 390, height, 4246);
      await expectDepth(mobile, [0], 0, "mobile-sized height changes");
    }
    await move(mobile, 5090);
    await expectDepth(mobile, [0, 7], 1, "real movement after returning to portrait size");
    assert.equal((await sessionSnapshot(mobile)).added, 1);
    console.log(`Mobile dimensions on desktop: pass (${browserName === "chromium" ? "mobile/touch emulation" : "resized Firefox viewport"}; badges 0, 7)`);
  } finally {
    await mobile.close();
  }
}

const SESSION_RECOVERY_SCENARIOS = [
  ["paused startup", async ({ open }) => {
    const page = await open("&sessionPaused=1");
    await scrollScreensBy(page, 1.5);
    const snapshot = await sessionSnapshot(page);
    assertSessionQuiet(snapshot, "paused startup");
    assert.equal(snapshot.reads, 1, "a successful read is not repeated");
  }],
  ["paused startup, scrolling while a retry is pending", async ({ open }) => {
    const page = await open("&sessionPaused=1&sessionGetFaults=fail,hold");
    await waitForHeldSessionRead(page);
    await scrollScreensBy(page, 1.5);
    assertSessionQuiet(await sessionSnapshot(page), "before the retry answers");
    await releaseSessionRead(page);
    await scrollScreensBy(page, 0.5);
    assertSessionQuiet(await sessionSnapshot(page), "after the retry confirms the pause");
  }],
  ...[1, 3].map((failures) => [`paused startup, ${failures} failed read${failures > 1 ? "s" : ""}`, async ({ open }) => {
    const page = await open(`&sessionPaused=1&sessionGetFailures=${failures}`);
    await waitForSessionReads(page, failures + 1);
    await scrollScreensBy(page, 1.5);
    const snapshot = await sessionSnapshot(page);
    assertSessionQuiet(snapshot, `${failures} failed reads`);
    assert.equal(snapshot.reads, failures + 1, "reads stop at the first answer");
  }]),
  ["paused startup, persistent failures, then pause and resume broadcasts", async ({ open }) => {
    const page = await open("&sessionPaused=1&sessionGetFailures=100");
    await waitForSessionReads(page, 4);
    await page.waitForTimeout(SESSION_RETRY_WINDOW_MS);
    await scrollScreensBy(page, 2.5);
    let snapshot = await sessionSnapshot(page);
    assertSessionQuiet(snapshot, "after the last retry");
    assert.equal(snapshot.reads, 4, "four reads, no polling and no read on scroll");
    await broadcastSession(page, true);
    await scrollScreensBy(page, 1.5);
    assertSessionQuiet(await sessionSnapshot(page), "after a pause broadcast");
    await broadcastSession(page, false);
    await page.waitForTimeout(200);
    assertSessionQuiet(await sessionSnapshot(page), "a resume shows no overdue reminder");
    await scrollScreensBy(page, 1.2);
    await waitForSessionReminder(page, "after the resume");
    snapshot = await sessionSnapshot(page);
    assert.equal(snapshot.reads, 4);
    assert.deepEqual(snapshot.depths.filter((value) => value !== 0), [1]);
  }],
  ["active startup, scrolling while a retry is pending", async ({ open }) => {
    const page = await open("&sessionGetFaults=fail,hold");
    await waitForHeldSessionRead(page);
    await scrollScreensBy(page, 2.5);
    assertSessionQuiet(await sessionSnapshot(page), "before the retry answers");
    await releaseSessionRead(page);
    await page.waitForTimeout(200);
    assertSessionQuiet(await sessionSnapshot(page), "the confirmed session shows no overdue reminder");
    await scrollScreensBy(page, 0.6);
    assertSessionQuiet(await sessionSnapshot(page), "tracking starts at the confirmed position");
    await scrollScreensBy(page, 0.6);
    await waitForSessionReminder(page, "after scrolling past the threshold");
    const snapshot = await sessionSnapshot(page);
    assert.equal(snapshot.reads, 2);
    assert.equal(snapshot.added, 1);
    assert.deepEqual(snapshot.depths.filter((value) => value !== 0), [1]);
  }],
  ["active startup, element scrolling while a retry is pending", async ({ open }) => {
    const page = await open("&sessionGetFaults=fail,hold");
    await addScrollBox(page);
    await waitForHeldSessionRead(page);
    await scrollScreensBy(page, 2.5, { target: "session-scroll-box" });
    assertSessionQuiet(await sessionSnapshot(page), "before the retry answers");
    await releaseSessionRead(page);
    await page.waitForTimeout(200);
    assertSessionQuiet(await sessionSnapshot(page), "the confirmed session shows no overdue reminder");
    await scrollScreensBy(page, 1.2, { target: "session-scroll-box" });
    await waitForSessionReminder(page, "after scrolling the element past the threshold");
  }],
  ["active startup, persistent failures, then a resume broadcast", async ({ open }) => {
    const page = await open("&sessionGetFailures=100");
    await waitForSessionReads(page, 4);
    await page.waitForTimeout(SESSION_RETRY_WINDOW_MS);
    await scrollScreensBy(page, 2.5);
    const snapshot = await sessionSnapshot(page);
    assertSessionQuiet(snapshot, "after the last retry");
    assert.equal(snapshot.reads, 4);
    await broadcastSession(page, false);
    await page.waitForTimeout(200);
    assertSessionQuiet(await sessionSnapshot(page), "the broadcast shows no overdue reminder");
    await scrollScreensBy(page, 1.2);
    await waitForSessionReminder(page, "after the broadcast");
  }],
  ["a late startup reply after a pause broadcast", async ({ open }) => {
    const page = await open("&sessionGetFaults=hold");
    await waitForHeldSessionRead(page);
    await broadcastSession(page, true);
    // The held reply still reports the active state from before the pause.
    await releaseSessionRead(page);
    await scrollScreensBy(page, 1.5);
    assertSessionQuiet(await sessionSnapshot(page), "the older reply is ignored");
  }],
  ["a retry superseded by a resume broadcast", async ({ open }) => {
    const page = await open("&sessionPaused=1&sessionGetFaults=fail,hold");
    await waitForHeldSessionRead(page);
    await scrollScreensBy(page, 1.5);
    await broadcastSession(page, false);
    // The retry's reply still reports the pause from before the resume.
    await releaseSessionRead(page);
    await page.waitForTimeout(SESSION_RETRY_WINDOW_MS);
    const snapshot = await sessionSnapshot(page);
    assertSessionQuiet(snapshot, "the resume starts at the current position");
    assert.equal(snapshot.reads, 2, "the broadcast ends the retries");
    await scrollScreensBy(page, 1.2);
    await waitForSessionReminder(page, "after the resume");
  }],
  ["the latest broadcast wins over a retry in flight", async ({ open }) => {
    const page = await open("&sessionGetFaults=fail,hold");
    await waitForHeldSessionRead(page);
    for (const paused of [true, false, true]) {
      await broadcastSession(page, paused);
    }
    await releaseSessionRead(page);
    await scrollScreensBy(page, 1.5);
    assertSessionQuiet(await sessionSnapshot(page), "the last broadcast was a pause");
    await broadcastSession(page, false);
    await scrollScreensBy(page, 1.2);
    await waitForSessionReminder(page, "after the next resume");
  }],
  ["a restore while an older retry is pending", async ({ open }) => {
    const page = await open("&sessionPaused=1&sessionGetFaults=fail,hold");
    await waitForHeldSessionRead(page);
    await changeSessionUnseen(page, [false]);
    await restoreFromCache(page);
    await waitForSessionReads(page, 3);
    // The older retry still reports the pause.
    await releaseSessionRead(page);
    await page.waitForTimeout(SESSION_RETRY_WINDOW_MS);
    const snapshot = await sessionSnapshot(page);
    assertSessionQuiet(snapshot, "the restore's answer wins");
    assert.equal(snapshot.reads, 3);
    await scrollScreensBy(page, 1.2);
    await waitForSessionReminder(page, "after the restore");
  }],
  ["a restored active page missed a pause and one read fails", async ({ open }) => {
    const page = await openActiveReminderPage(open);
    await changeSessionUnseen(page, [true]);
    await clearSessionRecords(page);
    await page.evaluate(() => window.__SURFACED_CAPTURE__.sessionGetFaults.push("fail"));
    await restoreFromCache(page);
    await waitForSessionReads(page, 2);
    await scrollScreensBy(page, 1.25);
    const snapshot = await sessionSnapshot(page);
    assert.equal(snapshot.reminder, false, "the stale reminder is removed");
    assert.equal(snapshot.removed, 1);
    assertSessionQuiet(snapshot, "after the restore");
    assert.equal(snapshot.reads, 2);
  }],
  ["a restored active page missed a pause and reads keep failing", async ({ open }) => {
    const page = await openActiveReminderPage(open);
    await changeSessionUnseen(page, [true]);
    await clearSessionRecords(page);
    await page.evaluate(() => {
      window.__SURFACED_CAPTURE__.sessionFailureState.get = 100;
    });
    await restoreFromCache(page);
    await waitForSessionReads(page, 4);
    await page.waitForTimeout(SESSION_RETRY_WINDOW_MS);
    await scrollScreensBy(page, 1.25);
    let snapshot = await sessionSnapshot(page);
    assert.equal(snapshot.removed, 1, "the stale reminder is removed");
    assertSessionQuiet(snapshot, "after the last retry");
    assert.equal(snapshot.reads, 4);
    // Showing the page again starts one more bounded series of reads.
    await page.evaluate(() => {
      window.__SURFACED_CAPTURE__.sessionFailureState.get = 0;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitForSessionReads(page, 5);
    await scrollScreensBy(page, 0.5);
    snapshot = await sessionSnapshot(page);
    assertSessionQuiet(snapshot, "the visible page learns about the pause");
    assert.equal(snapshot.reads, 5);
    await broadcastSession(page, false);
    await scrollScreensBy(page, 1.2);
    await waitForSessionReminder(page, "after the resume");
  }],
  ...[[], ["fail"]].map((faults) => [
    `a restored paused page missed a resume${faults.length ? " and one read fails" : ""}`,
    async ({ open }) => {
      const page = await open("&sessionPaused=1");
      await scrollScreensBy(page, 1.5);
      await changeSessionUnseen(page, [false]);
      await page.evaluate((list) => window.__SURFACED_CAPTURE__.sessionGetFaults.push(...list), faults);
      await restoreFromCache(page);
      await waitForSessionReads(page, 2 + faults.length);
      await page.waitForTimeout(200);
      assertSessionQuiet(await sessionSnapshot(page), "the resume starts at the restored position");
      await scrollScreensBy(page, 1.2);
      await waitForSessionReminder(page, "after the restore");
    },
  ]),
  ["a restored page missed a complete pause and resume", async ({ open }) => {
    const page = await openActiveReminderPage(open);
    await changeSessionUnseen(page, [true, false]);
    await clearSessionRecords(page);
    await restoreFromCache(page);
    await waitForSessionReads(page, 1);
    let snapshot = await sessionSnapshot(page);
    assert.equal(snapshot.reminder, false, "the skipped cycle removes the reminder");
    assert.deepEqual(snapshot.depths, [0]);
    await scrollScreensBy(page, 0.5);
    snapshot = await sessionSnapshot(page);
    assertSessionQuiet(snapshot, "a fresh cycle from the restored position");
    await scrollScreensBy(page, 0.7);
    await waitForSessionReminder(page, "after a full screen from the restored position");
  }],
  ["an ordinary restore keeps the reminder and republishes the badge", async ({ open }) => {
    const page = await openActiveReminderPage(open);
    await clearSessionRecords(page);
    await restoreFromCache(page);
    await waitForSessionReads(page, 1);
    const snapshot = await sessionSnapshot(page);
    assert.equal(snapshot.reminder, true);
    assert.equal(snapshot.added + snapshot.removed, 0, "the same reminder stays in place");
    assert.deepEqual(snapshot.depths, [1], "the badge is published again");
  }],
  ["an ordinary restore keeps dismissed levels", async ({ track, browser, origin }) => {
    const page = track(await openDismissalPage(browser, origin));
    await page.evaluate(() => {
      window.__SURFACED_CAPTURE__.runtimeMessages.length = 0;
    });
    await restoreFromCache(page);
    await waitForSessionReads(page, 1);
    assert.deepEqual(await badgeValues(page), [1], "the badge is published again");
    assert.equal(await visibleReminder(page), null);
    await scrollToScreens(page, 2.2, 2);
    assert.equal(await visibleReminder(page), null, "level 2 stays dismissed");
    await scrollToScreens(page, 3.2, 3);
    assert.equal((await visibleReminder(page))?.depth, 3);
  }],
  ["paused startup with malformed, rejected and missing replies", async ({ open }) => {
    const page = await open("&sessionPaused=1&sessionGetFaults=malformed,reject,missing");
    await waitForSessionReads(page, 4);
    await scrollScreensBy(page, 1.5);
    const snapshot = await sessionSnapshot(page);
    assertSessionQuiet(snapshot, "unusable replies");
    assert.equal(snapshot.reads, 4);
  }],
  ["active startup after a malformed reply", async ({ open }) => {
    const page = await open("&sessionGetFaults=malformed");
    await waitForSessionReads(page, 2);
    assertSessionQuiet(await sessionSnapshot(page), "before scrolling");
    await scrollScreensBy(page, 1.2);
    await waitForSessionReminder(page, "after the retry");
  }],
  ["a broadcast without a pause flag is ignored", async ({ open }) => {
    const page = await open("&sessionPaused=1");
    await page.evaluate(() => window.__SURFACED_CAPTURE__.runtimeListeners.forEach((listener) => (
      listener({ type: "SESSION_PAUSED_CHANGED" }, {})
    )));
    await scrollScreensBy(page, 1.5);
    assertSessionQuiet(await sessionSnapshot(page), "the pause stays");
  }],
  ["a settings change while the session is unknown", async ({ open }) => {
    const page = await open("&sessionPaused=1&sessionGetFailures=100");
    await waitForSessionReads(page, 4);
    await changeSettingsAndSettle(page, { set: { scrollNotifierThreshold: 0.5 } });
    await scrollScreensBy(page, 1.5);
    assertSessionQuiet(await sessionSnapshot(page), "settings cannot start tracking");
  }],
  ["a settings change while a session read is pending", async ({ open }) => {
    const page = await open("&sessionPaused=1&sessionGetFaults=hold");
    await waitForHeldSessionRead(page);
    await changeSettingsAndSettle(page, { set: { scrollNotifierThreshold: 0.5 } });
    await scrollScreensBy(page, 1.5);
    await releaseSessionRead(page);
    await scrollScreensBy(page, 0.5);
    assertSessionQuiet(await sessionSnapshot(page), "settings cannot start tracking");
  }],
  ...[["turned off everywhere", "&enabled=0"], ["turned off on this site", "&disabledDomains=127.0.0.1"]].map(
    ([label, query]) => [`${label}, after a recovered read`, async ({ open }) => {
      const page = await open(`${query}&sessionGetFaults=fail`);
      await waitForSessionReads(page, 2);
      await scrollScreensBy(page, 1.5);
      assertSessionQuiet(await sessionSnapshot(page), label);
    }]
  ),
  // ── Restores that wait for their answers ──
  ["a restored reminder stays hidden while a missed pause is unverified", async ({ open }) => {
    const page = await openActiveReminderPage(open);
    // Page styles must not be able to show a hidden reminder.
    await page.addStyleTag({
      content: "#surfaced-notification-host { visibility: visible !important; display: block !important; opacity: 1 !important; }",
    });
    await changeSessionUnseen(page, [true]);
    await clearSessionRecords(page);
    await restoreWithHeldSession(page);
    await scrollScreensBy(page, 1.25);
    await page.waitForTimeout(300);
    assert.equal(await page.locator("#surfaced-notification-host").isVisible(), false, "the stale reminder is not rendered");
    assertReminderHidden(await reminderRendering(page), "while the answer is held");
    let snapshot = await sessionSnapshot(page);
    assert.equal(snapshot.added, 0);
    assert.deepEqual(snapshot.depths.filter((value) => value !== 0), []);
    await releaseSessionRead(page);
    snapshot = await sessionSnapshot(page);
    assert.equal(snapshot.reminder, false, "the confirmed pause removes the reminder");
    assert.equal(snapshot.removed, 1);
    assertSessionQuiet(snapshot, "after the pause is confirmed");
  }],
  ["an unchanged restore shows the same reminder again and keeps earned depth", async ({ open }) => {
    const page = await openActiveReminderPage(open);
    await finishReminderAnimations(page);
    await clearSessionRecords(page);
    await restoreWithHeldSession(page);
    assertReminderHidden(await reminderRendering(page), "while the answer is held");
    await releaseSessionRead(page);
    await page.waitForTimeout(150);
    const rendering = await reminderRendering(page);
    assert.deepEqual(
      { visibility: rendering.visibility, hitTestable: rendering.hitTestable, focusable: rendering.focusable, live: rendering.live },
      { visibility: "visible", hitTestable: true, focusable: true, live: "polite" },
      "the same reminder is usable again"
    );
    assert.ok(
      rendering.animations.every((state) => state === "finished"),
      `the entrance animation is not replayed (${rendering.animations.join(", ")})`
    );
    let snapshot = await sessionSnapshot(page);
    assert.equal(snapshot.added + snapshot.removed, 0, "the reminder is neither recreated nor removed");
    assert.deepEqual(snapshot.depths, [1], "the badge is published again");
    await scrollScreensBy(page, 1);
    assert.equal((await visibleReminder(page))?.depth, 2, "earned depth carries on");
    snapshot = await sessionSnapshot(page);
    assert.deepEqual(snapshot.depths, [1, 2]);
  }],
  ["movement while a restore waits adds no depth", async ({ open }) => {
    const page = await open("");
    await clearSessionRecords(page);
    await restoreWithHeldSession(page);
    await scrollScreensBy(page, 1.25);
    await page.waitForTimeout(300);
    await releaseSessionRead(page);
    await page.waitForTimeout(200);
    assertSessionQuiet(await sessionSnapshot(page), "the confirmed session shows no overdue reminder");
    await scrollScreensBy(page, 0.6);
    assertSessionQuiet(await sessionSnapshot(page), "depth counts from the confirmed position");
    await scrollScreensBy(page, 0.6);
    await waitForSessionReminder(page, "after a full screen from the confirmed position");
  }],
  ["dismissed levels survive a restore that waits", async ({ track, browser, origin }) => {
    const page = track(await openDismissalPage(browser, origin));
    await page.evaluate(() => {
      window.__SURFACED_CAPTURE__.runtimeMessages.length = 0;
    });
    await restoreWithHeldSession(page);
    await releaseSessionRead(page);
    assert.deepEqual(await badgeValues(page), [1], "the badge is published again");
    assert.equal(await visibleReminder(page), null);
    await scrollToScreens(page, 2.2, 2);
    assert.equal(await visibleReminder(page), null, "level 2 stays dismissed");
    await scrollToScreens(page, 3.2, 3);
    assert.equal((await visibleReminder(page))?.depth, 3);
  }],
  ["a return to the top while a restore waits resets the cycle", async ({ open }) => {
    const page = await open("");
    await scrollScreensBy(page, 2.5);
    assert.equal((await visibleReminder(page))?.depth, 2);
    await clearSessionRecords(page);
    await restoreWithHeldSession(page);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(300);
    await releaseSessionRead(page);
    await page.waitForTimeout(150);
    const snapshot = await sessionSnapshot(page);
    assert.equal(snapshot.reminder, false, "Home ends the cycle as in ADR-005");
    assert.deepEqual(snapshot.depths, [0], "no badge from before the return to the top is published");
    await scrollScreensBy(page, 1.2);
    assert.equal((await visibleReminder(page))?.depth, 1, "a fresh cycle starts at the first level");
  }],
  ["switching to an element while a restore waits charges none of its offset", async ({ open }) => {
    const page = await open("");
    await addScrollBox(page);
    await scrollScreensBy(page, 1.25);
    await waitForSessionReminder(page, "document scrolling");
    await clearSessionRecords(page);
    await restoreWithHeldSession(page);
    await scrollScreensBy(page, 2, { target: "session-scroll-box" });
    await releaseSessionRead(page);
    await page.waitForTimeout(150);
    let snapshot = await sessionSnapshot(page);
    assert.equal((await visibleReminder(page))?.depth, 1, "the earned level stays");
    assert.equal(snapshot.added + snapshot.removed, 0);
    assert.deepEqual(snapshot.depths, [1]);
    await scrollScreensBy(page, 1, { target: "session-scroll-box" });
    assert.equal((await visibleReminder(page))?.depth, 2, "the element counts from where the restore found it");
  }],
  ["element movement while a restore waits adds no depth", async ({ open }) => {
    const page = await open("");
    await addScrollBox(page);
    // The first sampled element position is the baseline.
    await scrollScreensBy(page, 0.1, { target: "session-scroll-box" });
    await scrollScreensBy(page, 1.25, { target: "session-scroll-box" });
    await waitForSessionReminder(page, "element scrolling");
    await clearSessionRecords(page);
    await restoreWithHeldSession(page);
    await scrollScreensBy(page, 1.25, { target: "session-scroll-box" });
    await releaseSessionRead(page);
    await page.waitForTimeout(150);
    let snapshot = await sessionSnapshot(page);
    assert.equal((await visibleReminder(page))?.depth, 1, "no deeper level from the waiting period");
    assert.deepEqual(snapshot.depths, [1]);
    await scrollScreensBy(page, 1, { target: "session-scroll-box" });
    assert.equal((await visibleReminder(page))?.depth, 2);
    snapshot = await sessionSnapshot(page);
    assert.deepEqual(snapshot.depths, [1, 2]);
  }],
  ...[
    ["turned off everywhere", { scrollNotifierEnabled: false }],
    ["turned off on this site", { scrollNotifierDisabledDomains: ["127.0.0.1"] }],
    ["a higher threshold", { scrollNotifierThreshold: 9 }],
  ].map(([label, settings]) => [`a restore waits for settings that are now ${label}`, async ({ open }) => {
    const page = await open("");
    await clearSessionRecords(page);
    await restoreWithHeldSettings(page, settings);
    await waitForSessionReads(page, 1);
    await scrollScreensBy(page, 1.25);
    assertSessionQuiet(await sessionSnapshot(page), "while the settings read is held");
    await releaseSettingsRead(page);
    await scrollScreensBy(page, 0.5);
    assertSessionQuiet(await sessionSnapshot(page), "with the refreshed settings");
  }]),
  ["a restore that gets its settings before its session answer waits for both", async ({ open }) => {
    const page = await open("");
    await scrollScreensBy(page, 0.75);
    await clearSessionRecords(page);
    await restoreWithHeldSettings(page, { scrollNotifierThreshold: 0.5 }, { holdSession: true });
    await releaseSettingsRead(page);
    await waitForHeldSessionRead(page);
    await page.waitForTimeout(200);
    assertSessionQuiet(await sessionSnapshot(page), "the new threshold waits for the session");
    await releaseSessionRead(page);
    await page.waitForTimeout(150);
    assert.equal((await visibleReminder(page))?.depth, 1, "earned depth meets the new threshold once both are known");
    assert.equal((await sessionSnapshot(page)).added, 1);
  }],
  ["a newer settings change supersedes the restore's settings read", async ({ open }) => {
    const page = await open("");
    await clearSessionRecords(page);
    await restoreWithHeldSettings(page, null);
    await waitForSessionReads(page, 1);
    await scrollScreensBy(page, 1.25);
    assertSessionQuiet(await sessionSnapshot(page), "while the restore's settings read is held");
    await changeSettingsAndSettle(page, { set: { scrollNotifierEnabled: false } });
    // The older read still reports the page as enabled.
    await releaseSettingsRead(page);
    await scrollScreensBy(page, 0.75);
    assertSessionQuiet(await sessionSnapshot(page), "the newer change wins");
    await changeSettingsAndSettle(page, { set: { scrollNotifierEnabled: true } });
    await scrollScreensBy(page, 1.2);
    await waitForSessionReminder(page, "after turning Surfaced on again");
  }],
  ["pause and resume broadcasts while a restore waits for settings", async ({ open }) => {
    const page = await open("");
    await clearSessionRecords(page);
    await restoreWithHeldSettings(page, { scrollNotifierEnabled: false });
    await waitForSessionReads(page, 1);
    await broadcastSession(page, true);
    await scrollScreensBy(page, 0.75);
    assertSessionQuiet(await sessionSnapshot(page), "after the pause");
    await broadcastSession(page, false);
    await scrollScreensBy(page, 1.25);
    assertSessionQuiet(await sessionSnapshot(page), "the resume does not apply the old settings");
    await releaseSettingsRead(page);
    await scrollScreensBy(page, 0.5);
    assertSessionQuiet(await sessionSnapshot(page), "with the refreshed settings");
  }],
  // ── Reads that never answer ──
  ["a hung read times out, the retry answers, and the late reply is ignored", async ({ open }) => {
    const page = await open("&sessionGetFaults=hold");
    await waitForHeldSessionRead(page);
    // The held reply still reports the active session.
    await changeSessionUnseen(page, [true]);
    await waitForSessionReads(page, 2, 4000);
    await releaseSessionRead(page);
    await scrollScreensBy(page, 1.5);
    const snapshot = await sessionSnapshot(page);
    assertSessionQuiet(snapshot, "the retry's pause wins over the late reply");
    assert.equal(snapshot.reads, 2);
    await broadcastSession(page, false);
    await scrollScreensBy(page, 1.2);
    await waitForSessionReminder(page, "after the resume");
  }],
  ["hung reads end the series, and showing the page reads again", async ({ open }) => {
    const page = await open("&sessionPaused=1&sessionGetFaults=hold,hold,hold,hold");
    await waitForSessionReads(page, 4, 11000);
    // The fourth attempt times out two seconds after it started.
    await page.waitForTimeout(2300);
    await scrollScreensBy(page, 1.5);
    let snapshot = await sessionSnapshot(page);
    assertSessionQuiet(snapshot, "while every read hangs");
    assert.equal(snapshot.reads, 4);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await waitForSessionReads(page, 5);
    await scrollScreensBy(page, 0.5);
    snapshot = await sessionSnapshot(page);
    assertSessionQuiet(snapshot, "the visible page learns about the pause");
    assert.equal(snapshot.reads, 5);
    await broadcastSession(page, false);
    await scrollScreensBy(page, 1.2);
    await waitForSessionReminder(page, "after the resume");
  }],
  ["a broadcast ends a hung read without a timeout retry", async ({ open }) => {
    const page = await open("&sessionGetFaults=hold");
    await waitForHeldSessionRead(page);
    await broadcastSession(page, true);
    await page.waitForTimeout(2600);
    const snapshot = await sessionSnapshot(page);
    assertSessionQuiet(snapshot, "the pause applies");
    assert.equal(snapshot.reads, 1, "no read after the broadcast");
  }],
  // ── A fresh cycle starts where tracking resumes ──
  ...[
    ["a pause and resume while enabled settings are held", async (page) => {
      await waitForSessionReads(page, 1);
      await broadcastSession(page, true);
      await broadcastSession(page, false);
    }, []],
    ["a missed pause and resume while settings are held", async (page) => {
      await waitForSessionReads(page, 1);
    }, [true, false]],
    ["a session retry while settings are held", async (page) => {
      await waitForSessionReads(page, 2);
    }, null],
  ].map(([label, afterRestore, unseen]) => [`${label} starts the fresh cycle when tracking resumes`, async ({ open }) => {
    const page = await open("");
    if (unseen) {
      await changeSessionUnseen(page, unseen);
    } else if (unseen === null) {
      await page.evaluate(() => window.__SURFACED_CAPTURE__.sessionGetFaults.push("fail"));
    }
    await clearSessionRecords(page);
    await restoreWithHeldSettings(page, null);
    await afterRestore(page);
    await scrollScreensBy(page, 1.25);
    assertSessionQuiet(await sessionSnapshot(page), "while the settings read is held");
    await releaseSettingsRead(page);
    await page.waitForTimeout(150);
    assertSessionQuiet(await sessionSnapshot(page), "movement before tracking resumed is not charged");
    await scrollScreensBy(page, 0.6);
    assertSessionQuiet(await sessionSnapshot(page), "the cycle starts where tracking resumed");
    await scrollScreensBy(page, 0.6);
    await waitForSessionReminder(page, "a full screen after tracking resumed");
  }]),
  // ── Settings that change while a restore is unfinished ──
  ...[
    ["turns this site off", { scrollNotifierDisabledDomains: ["127.0.0.1"] }],
    ["turns Surfaced off", { scrollNotifierEnabled: false }],
    ["raises the threshold", { scrollNotifierThreshold: 9 }],
  ].map(([label, change]) => [`a change after the restore's settings read that ${label} is waited for`, async ({ open }) => {
    const page = await openActiveReminderPage(open);
    await clearSessionRecords(page);
    await restoreThenChangeSettings(page, [change]);
    assert.equal(await page.locator("#surfaced-notification-host").isVisible(), false, "hidden before the change is read");
    assert.deepEqual((await sessionSnapshot(page)).depths, [], "no badge before the change is read");
    await page.waitForTimeout(650);
    const snapshot = await sessionSnapshot(page);
    assert.equal(snapshot.reminder, false, "the change ends the reminder");
    assert.deepEqual(snapshot.depths, [0], "only the final cleared badge is published");
    assert.equal(snapshot.added, 0);
  }]),
  ["several changes in one settle window are waited for together", async ({ open }) => {
    const page = await openActiveReminderPage(open);
    await clearSessionRecords(page);
    await restoreThenChangeSettings(page, [{ scrollNotifierThreshold: 9 }, { scrollNotifierThreshold: 1 }], { gap: 200 });
    assert.equal(await page.locator("#surfaced-notification-host").isVisible(), false, "hidden until the last change is read");
    await page.waitForTimeout(650);
    const snapshot = await sessionSnapshot(page);
    assert.equal(await page.locator("#surfaced-notification-host").isVisible(), true, "the same threshold shows the reminder again");
    assert.equal(snapshot.added + snapshot.removed, 0, "the passing threshold of 9 was never applied");
    assert.deepEqual(snapshot.depths, [1]);
  }],
  ["an unrelated change keeps the restored cycle", async ({ open }) => {
    const page = await openActiveReminderPage(open);
    await clearSessionRecords(page);
    await restoreThenChangeSettings(page, [{ scrollNotifierSiteOverrides: { "elsewhere.example": 5 } }]);
    assert.equal(await page.locator("#surfaced-notification-host").isVisible(), false, "hidden until the change is read");
    await page.waitForTimeout(650);
    let snapshot = await sessionSnapshot(page);
    assert.equal(await page.locator("#surfaced-notification-host").isVisible(), true);
    assert.equal(snapshot.added + snapshot.removed, 0);
    assert.deepEqual(snapshot.depths, [1]);
    await scrollScreensBy(page, 1);
    assert.equal((await visibleReminder(page))?.depth, 2, "earned depth carries on");
    snapshot = await sessionSnapshot(page);
    assert.deepEqual(snapshot.depths, [1, 2]);
  }],
  ["a pause and resume during the settle window start the cycle after it", async ({ open }) => {
    const page = await open("");
    await clearSessionRecords(page);
    await restoreThenChangeSettings(page, [{ scrollNotifierSiteOverrides: { "elsewhere.example": 5 } }]);
    await broadcastSession(page, true);
    await broadcastSession(page, false);
    // One scroll event, well inside the settle window.
    await page.evaluate(() => window.scrollBy(0, window.innerHeight * 1.25));
    await page.waitForTimeout(650);
    assertSessionQuiet(await sessionSnapshot(page), "after the settle window");
    await scrollScreensBy(page, 0.6);
    assertSessionQuiet(await sessionSnapshot(page), "the cycle starts after the settle window");
    await scrollScreensBy(page, 0.6);
    await waitForSessionReminder(page, "a full screen after tracking resumed");
  }],
  // ── Only the final state is published ──
  ["a raised threshold publishes only the final cleared badge", async ({ open }) => {
    const page = await openActiveReminderPage(open);
    await clearSessionRecords(page);
    await restoreWithHeldSettings(page, { scrollNotifierThreshold: 9 });
    await waitForSessionReads(page, 1);
    await releaseSettingsRead(page);
    const snapshot = await sessionSnapshot(page);
    assert.deepEqual(snapshot.depths, [0], "no badge from the old threshold");
    assert.deepEqual({ added: snapshot.added, removed: snapshot.removed, reminder: snapshot.reminder }, {
      added: 0,
      removed: 1,
      reminder: false,
    });
  }],
  ["scrolling up during a restore with a raised threshold creates no reminder", async ({ open }) => {
    const page = await open("");
    await scrollScreensBy(page, 2.5);
    assert.equal((await visibleReminder(page))?.depth, 2);
    await clearSessionRecords(page);
    await restoreWithHeldSettings(page, { scrollNotifierThreshold: 9 });
    await waitForSessionReads(page, 1);
    await page.evaluate(() => window.scrollTo(0, window.innerHeight * 1.25));
    await page.waitForTimeout(200);
    await releaseSettingsRead(page);
    const snapshot = await sessionSnapshot(page);
    assert.deepEqual({ added: snapshot.added, removed: snapshot.removed, reminder: snapshot.reminder }, {
      added: 0,
      removed: 1,
      reminder: false,
    }, "the old reminder goes and none is created on the way");
    assert.deepEqual(snapshot.depths, [0]);
  }],
  ["a lowered threshold shows the final level without intermediate reminders", async ({ open }) => {
    const page = await open("");
    await scrollScreensBy(page, 2.5);
    assert.equal((await visibleReminder(page))?.depth, 2);
    await clearSessionRecords(page);
    await restoreWithHeldSettings(page, { scrollNotifierThreshold: 0.5 });
    await waitForSessionReads(page, 1);
    await page.evaluate(() => window.scrollTo(0, window.innerHeight * 1.25));
    await page.waitForTimeout(200);
    await releaseSettingsRead(page);
    const snapshot = await sessionSnapshot(page);
    // 1.25 screens at a threshold of 0.5 is level 2, the level already shown.
    assert.equal((await visibleReminder(page))?.depth, 2);
    assert.equal(snapshot.added + snapshot.removed, 0, "the reminder of the final level is kept");
    assert.equal(await page.locator("#surfaced-notification-host").isVisible(), true);
    assert.deepEqual(snapshot.depths, [1]);
  }],
  ["an unchanged restore waiting for settings shows the same reminder again", async ({ open }) => {
    const page = await openActiveReminderPage(open);
    await finishReminderAnimations(page);
    await clearSessionRecords(page);
    await restoreWithHeldSettings(page, null);
    await waitForSessionReads(page, 1);
    assertReminderHidden(await reminderRendering(page), "while the settings read is held");
    assert.deepEqual((await sessionSnapshot(page)).depths, []);
    await releaseSettingsRead(page);
    await page.waitForTimeout(150);
    const rendering = await reminderRendering(page);
    assert.deepEqual(
      { visibility: rendering.visibility, hitTestable: rendering.hitTestable, focusable: rendering.focusable, live: rendering.live },
      { visibility: "visible", hitTestable: true, focusable: true, live: "polite" }
    );
    assert.ok(rendering.animations.every((state) => state === "finished"), "the entrance animation is not replayed");
    const snapshot = await sessionSnapshot(page);
    assert.equal(snapshot.added + snapshot.removed, 0);
    assert.deepEqual(snapshot.depths, [1]);
  }],
];

async function testSessionStateRecovery(browser, origin) {
  const failures = [];
  for (const [name, scenario] of SESSION_RECOVERY_SCENARIOS) {
    const pages = [];
    const track = (page) => {
      pages.push(page);
      return page;
    };
    const open = async (query) => {
      const page = track(await browser.newPage({ viewport: { width: 360, height: 640 } }));
      await installClosedShadowProbe(page);
      await installReminderRecorder(page);
      await page.goto(`${origin}${SESSION_FIXTURE}${query}`, { waitUntil: "networkidle" });
      await waitForReady(page);
      return page;
    };
    try {
      await scenario({ open, track, browser, origin });
    } catch (error) {
      failures.push(`${name}: ${String(error.message).split("\n")[0]}`);
    } finally {
      await Promise.all(pages.map((page) => page.close()));
    }
  }

  if (failures.length > 0) {
    throw new Error(`${failures.length} of ${SESSION_RECOVERY_SCENARIOS.length} session recovery scenarios failed:\n- ${failures.join("\n- ")}`);
  }
}

async function testCanonicalRuntimeHostname(browser, origin) {
  const trailingDotOrigin = origin.replace("127.0.0.1", "127.0.0.1.");

  for (const query of [
    "threshold=1&zone=shallow&disabledDomains=127.0.0.1",
    "threshold=1&zone=shallow&siteOverrides=127.0.0.1%3A100",
  ]) {
    const page = await browser.newPage({ viewport: { width: 360, height: 640 } });
    await page.goto(`${trailingDotOrigin}/fixtures/marketing/long-article.html?${query}`, {
      waitUntil: "networkidle",
    });
    await waitForReady(page);
    await page.waitForTimeout(180);
    assert.equal(
      await page.locator("#surfaced-notification-host").count(),
      0,
      "a trailing-dot page hostname must use canonical disabled-site and override settings"
    );
    await page.close();
  }
}

async function testReducedMotion(browser, origin) {
  const reminderPage = await browser.newPage({ viewport: { width: 360, height: 640 } });
  await reminderPage.emulateMedia({ reducedMotion: "reduce" });
  await installClosedShadowProbe(reminderPage);
  await reminderPage.goto(`${origin}/fixtures/marketing/long-article.html?threshold=1&zone=shallow`, {
    waitUntil: "networkidle",
  });
  await waitForReady(reminderPage);
  await reminderPage.waitForFunction(() => document.getElementById("surfaced-notification-host"));
  const reminderMotion = await reminderPage.evaluate(() => {
    const host = document.getElementById("surfaced-notification-host");
    const root = window.__surfacedTestShadowRoots.get(host);
    const notification = root.querySelector(".notification");
    const chevrons = [...root.querySelectorAll(".notification__chevron")];
    return {
      animation: getComputedStyle(notification).animationName,
      chevronAnimations: chevrons.map((chevron) => getComputedStyle(chevron).animationName),
      waveAnimations: [...root.querySelectorAll(".notification__water svg")].map((svg) => getComputedStyle(svg).animationName),
      bubbleCount: root.querySelectorAll(".bubble").length,
    };
  });
  assert.deepEqual(reminderMotion, {
    animation: "none",
    chevronAnimations: ["none", "none", "none"],
    waveAnimations: ["none", "none"],
    bubbleCount: 0,
  });
  await reminderPage.close();

  for (const platform of ["desktop", "android"]) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`${origin}/tools/capture/popup-harness.html?platform=${platform}`, {
      waitUntil: "networkidle",
    });
    await waitForReady(page);
    const popupMotion = await page.evaluate(() => {
      const root = document.getElementById("root").shadowRoot;
      const shell = root.querySelector(".shell");
      const preview = root.querySelector(".preview-block .notification");
      return {
        sessionState: root.querySelector(".session-section").dataset.state,
        shellAnimation: getComputedStyle(shell).animationName,
        shellBeforeAnimation: getComputedStyle(shell, "::before").animationName,
        previewChevronAnimations: [...preview.querySelectorAll(".notification__chevron")]
          .map((chevron) => getComputedStyle(chevron).animationName),
        bubbleCount: root.querySelectorAll(".bubble").length,
      };
    });
    assert.deepEqual(popupMotion, {
      sessionState: "active",
      shellAnimation: "none",
      shellBeforeAnimation: "none",
      previewChevronAnimations: ["none", "none", "none"],
      bubbleCount: 0,
    });
    await page.close();
  }
}

// A reminder that is on screen must stay out of printouts and saved PDFs, where
// a fixed element would otherwise repeat on every page.
async function testReminderHiddenWhenPrinting(browser, origin) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  await page.goto(`${origin}/fixtures/marketing/long-article.html?threshold=1&zone=shallow`, {
    waitUntil: "networkidle",
  });
  await waitForReady(page);
  await page.waitForFunction(() => document.getElementById("surfaced-notification-host"));
  const hostDisplay = () => page.evaluate(() => (
    getComputedStyle(document.getElementById("surfaced-notification-host")).display
  ));

  assert.equal(await hostDisplay(), "block");
  await page.emulateMedia({ media: "print" });
  assert.equal(await hostDisplay(), "none", "the reminder is left out of printed pages");

  // A page stylesheet that forces the host back must not win in print either.
  await page.addStyleTag({ content: "#surfaced-notification-host { display: block !important; }" });
  assert.equal(await hostDisplay(), "none", "page CSS cannot put the reminder back into print");

  await page.emulateMedia({ media: "screen" });
  assert.equal(await hostDisplay(), "block", "the reminder is back on screen after printing");
  await page.close();
}

async function testPopupSessionUi(browser, origin) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(`${origin}/tools/capture/popup-harness.html?platform=desktop`, {
    waitUntil: "networkidle",
  });
  await waitForReady(page);

  assert.deepEqual(await sessionViews(page), {
    state: "active",
    bannerHidden: true,
    pauseHidden: false,
    pauseLabel: "Pause until browser restarts",
  }, "active reminders show only the quiet pause action");

  await page.evaluate(() => document.getElementById("root").shadowRoot.querySelector(".pause-action").click());
  await page.waitForFunction(() => (
    document.getElementById("root").shadowRoot.querySelector(".session-section").dataset.state === "paused"
  ));
  const pausedUi = await page.evaluate(() => {
    const root = document.getElementById("root").shadowRoot;
    return {
      title: root.querySelector(".session-section .section__title").textContent,
      action: root.querySelector(".session-action").textContent,
      aria: root.querySelector(".session-action").getAttribute("aria-label"),
    };
  });
  assert.deepEqual(pausedUi, {
    title: "Reminders paused",
    action: "Resume now",
    aria: "Resume reminders now on all tabs",
  });
  assert.deepEqual(await sessionViews(page), {
    state: "paused",
    bannerHidden: false,
    pauseHidden: true,
    pauseLabel: "Pause until browser restarts",
  }, "a paused session replaces the quiet action with the banner");

  await page.evaluate(() => document.getElementById("root").shadowRoot.querySelector(".session-action").click());
  await page.waitForFunction(() => (
    document.getElementById("root").shadowRoot.querySelector(".session-section").dataset.state === "active"
  ));
  assert.equal((await sessionViews(page)).bannerHidden, true);
  await page.close();

  const errorPage = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await errorPage.goto(`${origin}/tools/capture/popup-harness.html?platform=android&sessionGetFailures=1`, {
    waitUntil: "networkidle",
  });
  await waitForReady(errorPage);
  assert.deepEqual(await sessionViews(errorPage), {
    state: "error",
    bannerHidden: false,
    pauseHidden: true,
    pauseLabel: "Pause until browser restarts",
  }, "an unavailable session state is shown in the banner with retry");
  await errorPage.evaluate(() => document.getElementById("root").shadowRoot.querySelector(".session-action").click());
  await errorPage.waitForFunction(() => (
    document.getElementById("root").shadowRoot.querySelector(".session-section").dataset.state === "active"
  ));
  assert.equal((await sessionViews(errorPage)).pauseHidden, false);
  await errorPage.close();
}

async function sessionViews(page) {
  return page.evaluate(() => {
    const root = document.getElementById("root").shadowRoot;
    const pause = root.querySelector(".pause-action");
    return {
      state: root.querySelector(".session-section").dataset.state,
      bannerHidden: root.querySelector(".session-section").hidden,
      pauseHidden: pause.hidden,
      pauseLabel: pause.textContent,
    };
  });
}

async function permissionUiSnapshot(page) {
  return page.evaluate(() => {
    const root = document.getElementById("root").shadowRoot;
    const permission = root.querySelector(".permission-section");
    const action = root.querySelector(".permission-action");
    return {
      state: permission.dataset.state,
      message: permission.querySelector(".section__description").textContent,
      actionHidden: action.hidden,
      actionDisabled: action.disabled,
      fallbackHidden: root.querySelector(".permission-fallback").hidden,
      reloadHidden: root.querySelector(".permission-reload").hidden,
      contentHidden: root.querySelector(".content").hidden,
      storagePhase: root.querySelector(".storage-state").dataset.phase,
      siteUnavailable: !root.querySelector(".site-note").hidden,
      thresholdDisabled: root.querySelector("#globalThresholdValue").disabled,
    };
  });
}

async function permissionSectionHidden(page) {
  return page.evaluate(() => (
    document.getElementById("root").shadowRoot.querySelector(".permission-section").hidden
  ));
}

async function openPermissionPopup(browser, origin, params) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(`${origin}/tools/capture/popup-harness.html?${new URLSearchParams(params)}`, {
    waitUntil: "networkidle",
  });
  await waitForReady(page);
  await page.waitForFunction(() => (
    document.getElementById("root").shadowRoot
      .querySelector(".permission-section").dataset.state !== "loading"
  ));
  return page;
}

async function permissionIsolationSnapshot(page) {
  return page.evaluate(() => ({
    settings: window.__SURFACED_CAPTURE__.settingsStore.getState(),
    sessionPaused: window.__SURFACED_CAPTURE__.sessionPaused,
  }));
}

async function testPermissionHealthUi(browser, origin) {
  for (const platform of ["desktop", "android"]) {
    const fullPage = await openPermissionPopup(browser, origin, { platform, permission: "full" });
    assert.deepEqual(await permissionUiSnapshot(fullPage), {
      state: "granted",
      message: "Surfaced can access supported pages. Your saved settings are available.",
      actionHidden: true,
      actionDisabled: false,
      fallbackHidden: true,
      reloadHidden: true,
      contentHidden: false,
      storagePhase: "ready",
      siteUnavailable: false,
      thresholdDisabled: false,
    }, `${platform}: full host grant is separate from healthy storage`);
    assert.equal(await permissionSectionHidden(fullPage), true, `${platform}: healthy page access needs no card`);
    await fullPage.close();

    const missingPage = await openPermissionPopup(browser, origin, {
      platform,
      permission: "missing",
      permissionRequest: "grant",
    });
    assert.equal((await permissionUiSnapshot(missingPage)).state, "missing");
    assert.equal((await permissionUiSnapshot(missingPage)).contentHidden, false);
    assert.equal(await permissionSectionHidden(missingPage), false, `${platform}: missing page access shows the card`);
    await missingPage.evaluate(() => {
      const input = document.getElementById("root").shadowRoot.querySelector("#globalThresholdValue");
      input.value = "9";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      // A browser fires change when Enter or leaving the field commits it.
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await missingPage.waitForFunction(() => (
      window.__SURFACED_CAPTURE__.settingsStore.getState().scrollNotifierThreshold === 9
    ));
    const beforeRestore = await permissionIsolationSnapshot(missingPage);
    await missingPage.evaluate(() => document.getElementById("root").shadowRoot
      .querySelector(".permission-action").click());
    await missingPage.waitForFunction(() => (
      document.getElementById("root").shadowRoot
        .querySelector(".permission-section").dataset.state === "restored"
    ));
    const restored = await permissionUiSnapshot(missingPage);
    assert.equal(restored.reloadHidden, false, `${platform}: verified restore explains tab reload`);
    assert.equal(restored.actionHidden, true);
    assert.deepEqual(
      await permissionIsolationSnapshot(missingPage),
      beforeRestore,
      `${platform}: verified permission restore changes no settings or session state`
    );
    assert.equal(await missingPage.evaluate(() => (
      window.__SURFACED_CAPTURE__.permissionCalls.filter(({ method }) => method === "contains").length
    )), 2, `${platform}: restore is verified with a fresh contains call`);
    await missingPage.close();

    const keyboardRestorePage = await openPermissionPopup(browser, origin, {
      platform,
      permission: "missing",
      permissionRequest: "grant",
    });
    await keyboardRestorePage.keyboard.press("Tab");
    assert.equal((await popupFocus(keyboardRestorePage)).id, "enabled", `${platform}: global switch precedes permission restore`);
    await keyboardRestorePage.keyboard.press("Tab");
    assert.match((await popupFocus(keyboardRestorePage)).className, /permission-action/, `${platform}: missing permission adds restore to Tab order`);
    await keyboardRestorePage.keyboard.press("Tab");
    assert.equal((await popupFocus(keyboardRestorePage)).controls, "thresholdHelper", `${platform}: threshold settings follow permission restore`);
    await keyboardRestorePage.keyboard.press("Shift+Tab");
    assert.match((await popupFocus(keyboardRestorePage)).className, /permission-action/);
    await keyboardRestorePage.keyboard.press("Enter");
    await keyboardRestorePage.waitForFunction(() => (
      document.getElementById("root").shadowRoot
        .querySelector(".permission-section").dataset.state === "restored"
    ));
    const restoredFocus = await popupFocus(keyboardRestorePage);
    assert.match(restoredFocus.className, /permission-status/, `${platform}: verified keyboard restore moves focus to status`);
    assert.equal(restoredFocus.role, "status");
    assert.equal(restoredFocus.tabIndex, -1, `${platform}: status is only programmatically focusable`);
    assert.equal(await keyboardRestorePage.evaluate(() => {
      const root = document.getElementById("root").shadowRoot;
      return getComputedStyle(root.querySelector(".permission-status")).outlineStyle;
    }), "solid", `${platform}: restored status has visible focus`);
    await keyboardRestorePage.keyboard.press("Tab");
    assert.equal((await popupFocus(keyboardRestorePage)).controls, "thresholdHelper", `${platform}: restored status is not a permanent Tab stop`);
    assert.equal(await permissionSectionHidden(keyboardRestorePage), false, `${platform}: restored access keeps its reload hint visible`);
    await keyboardRestorePage.close();

    const partialPage = await openPermissionPopup(browser, origin, { platform, permission: "partial" });
    assert.equal((await permissionUiSnapshot(partialPage)).state, "partial");
    assert.match((await permissionUiSnapshot(partialPage)).message, /limited to only some sites/);
    await partialPage.close();

    const unavailablePage = await openPermissionPopup(browser, origin, { platform, permission: "exception" });
    const unavailableHealth = await permissionUiSnapshot(unavailablePage);
    assert.equal(unavailableHealth.state, "unavailable");
    assert.equal(unavailableHealth.actionHidden, false);
    assert.equal(unavailableHealth.fallbackHidden, false);
    assert.equal(unavailableHealth.contentHidden, false, `${platform}: permission verification failure does not become a storage failure`);
    await unavailablePage.close();

    for (const [request, expectedState, expectedMessage] of [
      ["deny", "denied", /was not granted/],
      ["exception", "exception", /could not complete/],
      ["partial", "partial", /granted only limited/],
      ["true-unverified", "unverified", /still cannot verify/],
    ]) {
      const requestPage = await openPermissionPopup(browser, origin, {
        platform,
        permission: "missing",
        permissionRequest: request,
      });
      const beforeRequest = await permissionIsolationSnapshot(requestPage);
      await requestPage.evaluate(() => document.getElementById("root").shadowRoot
        .querySelector(".permission-action").focus());
      await requestPage.keyboard.press("Space");
      await requestPage.waitForFunction((state) => (
        document.getElementById("root").shadowRoot
          .querySelector(".permission-section").dataset.state === state
      ), expectedState);
      const snapshot = await permissionUiSnapshot(requestPage);
      assert.match(snapshot.message, expectedMessage, `${platform}: request ${request}`);
      assert.equal(snapshot.fallbackHidden, false, `${platform}: request ${request} shows manual fallback`);
      assert.equal(snapshot.reloadHidden, true, `${platform}: request ${request} does not claim restore`);
      assert.match((await popupFocus(requestPage)).className, /permission-action/, `${platform}: request ${request} keeps focus on visible restore action`);
      assert.equal(await requestPage.evaluate(() => {
        const root = document.getElementById("root").shadowRoot;
        return getComputedStyle(root.querySelector(".permission-action")).outlineStyle;
      }), "solid", `${platform}: request ${request} keeps visible keyboard focus`);
      assert.deepEqual(
        await permissionIsolationSnapshot(requestPage),
        beforeRequest,
        `${platform}: request ${request} changes no settings or session state`
      );
      await requestPage.close();
    }

    for (const params of [
      { tabUrlMissing: "1" },
      { tab: "about:config" },
      { tab: "chrome://extensions" },
      { tab: "https://addons.mozilla.org/firefox/addon/surfaced/" },
      { tab: "https://accounts.firefox.com/settings" },
      { tab: "https://support.mozilla.org/kb/extensions" },
      { tab: "https://chromewebstore.google.com/detail/surfaced/id" },
    ]) {
      const unavailablePage = await openPermissionPopup(browser, origin, {
        platform,
        permission: "full",
        ...params,
      });
      const unavailable = await permissionUiSnapshot(unavailablePage);
      assert.equal(unavailable.state, "granted", `${platform}: current page does not alter global permission health`);
      assert.equal(unavailable.siteUnavailable, true, `${platform}: unavailable current page is neutral`);
      assert.equal(unavailable.contentHidden, false);
      await unavailablePage.close();
    }

    const storageFailurePage = await openPermissionPopup(browser, origin, {
      platform,
      permission: "missing",
      storageGetFailures: "1",
    });
    const storageFailure = await permissionUiSnapshot(storageFailurePage);
    assert.equal(storageFailure.storagePhase, "error", `${platform}: storage read failure keeps its own error state`);
    assert.equal(storageFailure.contentHidden, true, `${platform}: storage failure still blocks unsafe default editing`);
    await storageFailurePage.evaluate(() => document.getElementById("root").shadowRoot
      .querySelector(".storage-state__retry").click());
    await storageFailurePage.waitForFunction(() => (
      document.getElementById("root").shadowRoot.querySelector(".storage-state").hidden
    ));
    assert.equal((await permissionUiSnapshot(storageFailurePage)).state, "missing");
    assert.equal((await permissionUiSnapshot(storageFailurePage)).contentHidden, false);
    await storageFailurePage.close();
  }
}

async function testPopupKeyboardAndSiteManager(browser, origin) {
  for (const platform of ["desktop", "android"]) {
    const commonParams = {
      platform,
      disabledDomains: "disabled-only.example,both.example",
      siteOverrides: "override-only.example:12;both.example:5.5",
    };
    const tabOrderParams = new URLSearchParams({
      ...commonParams,
      tab: "https://quiet.example/article",
    });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.goto(`${origin}/tools/capture/popup-harness.html?${tabOrderParams}`, {
      waitUntil: "networkidle",
    });
    await waitForReady(page);

    await page.keyboard.press("Tab");
    assert.equal((await popupFocus(page)).id, "enabled", `${platform}: global switch is first`);
    const switchFocusStyle = await page.evaluate(() => {
      const root = document.getElementById("root").shadowRoot;
      return getComputedStyle(root.querySelector("#enabled + .switch__track")).outlineStyle;
    });
    assert.equal(switchFocusStyle, "solid", `${platform}: switch has visible keyboard focus`);

    await page.keyboard.press("Space");
    assert.equal(await page.evaluate(() => (
      document.getElementById("root").shadowRoot.querySelector("#enabled").checked
    )), false, `${platform}: Space toggles a switch`);
    await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(() => (
      document.getElementById("root").shadowRoot.querySelector("#enabled").checked
    )), true, `${platform}: Enter toggles a switch`);

    await page.keyboard.press("Tab");
    assert.equal((await popupFocus(page)).controls, "thresholdHelper", `${platform}: threshold settings follow the global switch`);
    await page.keyboard.press("Shift+Tab");
    assert.equal((await popupFocus(page)).id, "enabled", `${platform}: Shift+Tab reverses the order`);

    const tabOrder = ["enabled"];
    for (let index = 0; index < 11; index += 1) {
      await page.keyboard.press("Tab");
      const focus = await popupFocus(page);
      tabOrder.push(
        focus.id
        || focus.controls
        || focus.direction
        || (focus.className.includes("pause-action") ? "pause-action" : focus.tagName)
      );
    }
    assert.deepEqual(tabOrder, [
      "enabled",
      "thresholdHelper",
      "decrement",
      "globalThresholdValue",
      "increment",
      "siteEnabled",
      "siteOverrideEnabled",
      "siteSettingsManager",
      "pause-action",
      "notificationText",
      "settingsExport",
      "settingsImport",
    ], `${platform}: Tab order includes every primary switch, session pause, and backup action`);

    await page.keyboard.press("Shift+Tab");
    assert.equal((await popupFocus(page)).id, "settingsExport", `${platform}: Shift+Tab reverses through backup actions`);
    await page.keyboard.press("Shift+Tab");
    assert.equal((await popupFocus(page)).id, "notificationText", `${platform}: Shift+Tab returns to reminder text`);
    await page.keyboard.press("Shift+Tab");
    assert.match((await popupFocus(page)).className, /pause-action/, `${platform}: Shift+Tab reaches the quiet pause action`);
    const actionFocusStyle = await page.evaluate(() => {
      const root = document.getElementById("root").shadowRoot;
      return getComputedStyle(root.querySelector(".pause-action")).outlineStyle;
    });
    assert.equal(actionFocusStyle, "solid", `${platform}: actions have visible keyboard focus`);
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => (
      document.getElementById("root").shadowRoot.querySelector(".session-section").dataset.state === "paused"
    ));
    assert.match((await popupFocus(page)).className, /session-action/, `${platform}: pausing moves focus to Resume in the banner`);
    await page.keyboard.press("Space");
    await page.waitForFunction(() => (
      document.getElementById("root").shadowRoot.querySelector(".session-section").dataset.state === "active"
    ));
    assert.match((await popupFocus(page)).className, /pause-action/, `${platform}: resuming returns focus to the quiet pause action`);
    await page.keyboard.press("Shift+Tab");
    assert.equal((await popupFocus(page)).controls, "siteSettingsManager", `${platform}: Shift+Tab reaches site manager from the pause action`);
    await page.keyboard.press("Shift+Tab");
    assert.equal((await popupFocus(page)).id, "siteOverrideEnabled", `${platform}: Shift+Tab reaches the site override switch`);
    await page.keyboard.press("Shift+Tab");
    assert.equal((await popupFocus(page)).id, "siteEnabled", `${platform}: Shift+Tab reaches the site enabled switch without relying on document focus wrapping`);
    await page.keyboard.press("Space");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    assert.equal((await popupFocus(page)).id, "siteOverrideEnabled");
    await page.keyboard.press("Space");
    assert.equal(await page.evaluate(() => (
      document.getElementById("root").shadowRoot.querySelector("#siteOverrideEnabled").checked
    )), true);
    await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(() => (
      document.getElementById("root").shadowRoot.querySelector("#siteOverrideEnabled").checked
    )), false);
    await page.close();

    const managerParams = new URLSearchParams({
      ...commonParams,
      tab: "about:config",
    });
    const managerPage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await managerPage.goto(`${origin}/tools/capture/popup-harness.html?${managerParams}`, {
      waitUntil: "networkidle",
    });
    await waitForReady(managerPage);

    const managerButtonVisible = await managerPage.evaluate(() => {
      const root = document.getElementById("root").shadowRoot;
      const button = root.querySelector("[aria-controls='siteSettingsManager']");
      return !button.hidden && getComputedStyle(button).display !== "none";
    });
    assert.equal(managerButtonVisible, true, `${platform}: manager is available without a tab hostname`);

    await tabUntil(managerPage, (focus) => focus?.controls === "siteSettingsManager");
    await managerPage.keyboard.press("Enter");
    assert.match((await popupFocus(managerPage)).className, /icon-button/, `${platform}: open focuses close`);
    await managerPage.keyboard.press("Shift+Tab");
    assert.equal((await popupFocus(managerPage)).controls, "siteSettingsManager");
    await managerPage.keyboard.press("Tab");

    const rows = await managerPage.evaluate(() => {
      const root = document.getElementById("root").shadowRoot;
      return Array.from(root.querySelectorAll(".site-manager__item")).map((item) => ({
        hostname: item.dataset.hostname,
        state: item.querySelector(".site-manager__state").textContent,
        threshold: item.querySelector(".site-manager__threshold").textContent,
      }));
    });
    assert.deepEqual(rows, [
      { hostname: "both.example", state: "Disabled", threshold: "Custom threshold · 5.5 screens" },
      { hostname: "disabled-only.example", state: "Disabled", threshold: "Global threshold · 7 screens" },
      { hostname: "override-only.example", state: "Enabled", threshold: "Custom threshold · 12 screens" },
    ]);
    assert.deepEqual(await managerPage.evaluate(() => {
      const input = document.getElementById("root").shadowRoot
        .querySelector("[data-hostname='both.example'] [data-manager-action='toggle-enabled']");
      return { role: input.getAttribute("role"), label: input.getAttribute("aria-label"), checked: input.checked };
    }), { role: "switch", label: "Enabled on both.example", checked: false }, `${platform}: each saved site has an enabled switch`);

    await tabUntil(managerPage, (focus) => (
      focus?.hostname === "both.example" && focus.action === "toggle-enabled"
    ));
    await managerPage.keyboard.press("Space");
    assert.equal(await managerRowText(managerPage, "both.example", ".site-manager__state"), "Enabled");
    assert.deepEqual(
      await managerFocus(managerPage),
      { hostname: "both.example", action: "toggle-enabled" },
      `${platform}: a row that remains keeps focus on its switch`
    );

    await tabUntil(managerPage, (focus) => (
      focus?.hostname === "disabled-only.example" && focus.action === "edit-threshold"
    ));
    await managerPage.keyboard.press("Enter");
    assert.equal((await popupFocus(managerPage)).action, "override-input");
    assert.equal(
      await managerActionCount(managerPage, "disabled-only.example", "use-global"),
      0,
      `${platform}: Use global threshold appears only for a saved custom threshold`
    );
    await managerPage.keyboard.press("Control+A");
    await managerPage.keyboard.type("5.25");
    await managerPage.keyboard.press("Enter");
    assert.equal(
      await managerRowText(managerPage, "disabled-only.example", ".site-manager__threshold"),
      "Custom threshold · 5.25 screens"
    );
    assert.deepEqual(
      await managerFocus(managerPage),
      { hostname: "disabled-only.example", action: "edit-threshold" },
      `${platform}: saving returns focus to Edit`
    );

    await managerPage.keyboard.press("Enter");
    await managerPage.keyboard.press("Escape");
    assert.deepEqual(
      await managerFocus(managerPage),
      { hostname: "disabled-only.example", action: "edit-threshold" },
      `${platform}: Escape in the editor returns focus to Edit`
    );

    await managerPage.keyboard.press("Enter");
    await tabUntil(managerPage, (focus) => (
      focus?.hostname === "disabled-only.example" && focus.action === "use-global"
    ));
    await managerPage.keyboard.press("Enter");
    assert.deepEqual({
      state: await managerRowText(managerPage, "disabled-only.example", ".site-manager__state"),
      threshold: await managerRowText(managerPage, "disabled-only.example", ".site-manager__threshold"),
    }, {
      state: "Disabled",
      threshold: "Global threshold · 7 screens",
    }, `${platform}: Use global threshold changes only the threshold`);
    assert.deepEqual(
      await managerFocus(managerPage),
      { hostname: "disabled-only.example", action: "edit-threshold" },
      `${platform}: a row that remains after Use global threshold focuses Edit`
    );

    // Enabling a site with nothing else saved removes its row.
    await tabUntil(managerPage, (focus) => (
      focus?.hostname === "disabled-only.example" && focus.action === "toggle-enabled"
    ), { backwards: true });
    await managerPage.keyboard.press("Space");
    assert.equal(await managerActionCount(managerPage, "disabled-only.example", "toggle-enabled"), 0);
    assert.equal(
      (await popupFocus(managerPage))?.hostname,
      "override-only.example",
      `${platform}: a row that disappears focuses the next row`
    );

    await tabUntil(managerPage, (focus) => (
      focus?.hostname === "override-only.example" && focus.action === "remove-site"
    ));
    await managerPage.keyboard.press("Enter");
    assert.equal((await popupFocus(managerPage)).action, "confirm");
    assert.equal(
      await managerRowText(managerPage, "override-only.example", ".site-manager__confirmation-text"),
      "Remove saved settings for override-only.example? The site will follow your global settings again. This does not turn reminders off.",
      `${platform}: removal explains the site returns to global settings`
    );
    await managerPage.keyboard.press("Escape");
    assert.deepEqual(
      await managerFocus(managerPage),
      { hostname: "override-only.example", action: "remove-site" },
      `${platform}: Escape in the confirmation returns focus to Remove site settings`
    );

    // Follow the manager's real next-neighbor focus. This keeps every traversal
    // inside the document and does not depend on Firefox wrapping Tab after the page.
    const removalOrder = ["override-only.example", "both.example"];
    const expectedFocusAfterRemoval = ["both.example", ""];
    for (const [index, hostname] of removalOrder.entries()) {
      const isTarget = (focus) => focus?.hostname === hostname && focus.action === "remove-site";
      if (!isTarget(await managerFocus(managerPage))) {
        await tabUntil(managerPage, isTarget);
      }
      await managerPage.keyboard.press("Enter");
      assert.equal((await popupFocus(managerPage)).action, "confirm");
      await managerPage.keyboard.press("Enter");
      assert.equal(
        (await popupFocus(managerPage))?.hostname || "",
        expectedFocusAfterRemoval[index],
        `${platform}: removal focuses the next logical row`
      );
    }

    const emptyFocus = await popupFocus(managerPage);
    assert.match(emptyFocus.className, /site-manager__empty/);
    assert.equal(await managerPage.evaluate(() => (
      document.getElementById("root").shadowRoot.querySelector(".site-manager__empty").textContent
    )), "No site-specific settings saved yet.");
    assert.equal(await managerPage.evaluate(() => (
      getComputedStyle(document.getElementById("root").shadowRoot.querySelector(".site-manager__empty")).outlineStyle
    )), "solid", `${platform}: focused empty state remains visible`);

    await managerPage.keyboard.press("Escape");
    assert.equal((await popupFocus(managerPage)).controls, "siteSettingsManager", `${platform}: close restores focus`);
    await managerPage.keyboard.press("Enter");
    await managerPage.keyboard.press("Space");
    assert.equal((await popupFocus(managerPage)).controls, "siteSettingsManager", `${platform}: Space closes manager`);
    await managerPage.close();

    const writeFailureParams = new URLSearchParams({
      ...commonParams,
      tab: "about:config",
      storageSetFailures: "1",
    });
    const writeFailurePage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await writeFailurePage.goto(`${origin}/tools/capture/popup-harness.html?${writeFailureParams}`, {
      waitUntil: "networkidle",
    });
    await waitForReady(writeFailurePage);
    await tabUntil(writeFailurePage, (focus) => focus?.controls === "siteSettingsManager");
    await writeFailurePage.keyboard.press("Enter");
    await tabUntil(writeFailurePage, (focus) => (
      focus?.hostname === "both.example" && focus.action === "toggle-enabled"
    ));
    await writeFailurePage.keyboard.press("Space");
    await writeFailurePage.waitForFunction(() => (
      document.getElementById("root").shadowRoot.querySelector(".storage-state").dataset.phase === "error"
    ));
    assert.match((await popupFocus(writeFailurePage)).className, /storage-state__retry/, `${platform}: async write failure focuses visible retry`);
    const newerImportedSettings = {
      scrollNotifierThreshold: 23.125,
      scrollNotifierText: "Newer imported reminder",
      scrollNotifierEnabled: false,
      scrollNotifierDisabledDomains: ["imported.example"],
      scrollNotifierSiteOverrides: { "imported.example": 0.004 },
    };
    assert.equal(await writeFailurePage.evaluate(async (settings) => {
      const response = await browser.runtime.sendMessage({
        type: "SURFACED_SETTINGS_REPLACE",
        settings,
      });
      return response.ok;
    }, newerImportedSettings), true, `${platform}: external import succeeds before popup retry`);
    // The import replaced the change that failed, so nothing is left to write
    // again: Retry says the change was not saved instead of reporting a save.
    const writesBeforeRetry = await writeFailurePage.evaluate(() => (
      window.__SURFACED_CAPTURE__.runtimeMessages.filter((message) => message.type === "SURFACED_SETTINGS_RETRY").length
    ));
    await writeFailurePage.keyboard.press("Enter");
    await writeFailurePage.waitForFunction((count) => (
      window.__SURFACED_CAPTURE__.runtimeMessages.filter((message) => message.type === "SURFACED_SETTINGS_RETRY").length > count
      && document.getElementById("root").shadowRoot.querySelector(".storage-state").dataset.phase === "error"
    ), writesBeforeRetry);
    assert.equal(
      await writeFailurePage.evaluate(() => (
        document.getElementById("root").shadowRoot.querySelector(".storage-state__message").textContent
          === browser.i18n.getMessage("storageChangeNotSaved")
      )),
      true,
      `${platform}: a retry with nothing left to write asks for the change again`
    );
    assert.match((await popupFocus(writeFailurePage)).className, /storage-state__retry/, `${platform}: focus stays on Try again`);
    await writeFailurePage.keyboard.press("Enter");
    await writeFailurePage.waitForFunction(() => (
      document.getElementById("root").shadowRoot.querySelector(".storage-state").hidden
    ));
    assert.equal((await popupFocus(writeFailurePage)).id, "enabled", `${platform}: successful retry moves focus out of the hidden error panel`);
    assert.equal(
      await writeFailurePage.evaluate(() => (
        document.getElementById("root").shadowRoot.querySelector(".status").classList.contains("visible")
      )),
      false,
      `${platform}: reading the settings again reports no save`
    );
    assert.deepEqual(
      await writeFailurePage.evaluate(() => window.__SURFACED_CAPTURE__.settingsStore.getState()),
      newerImportedSettings,
      `${platform}: retry preserves the newer imported snapshot`
    );
    await writeFailurePage.close();
  }
}

// The manager list is rebuilt after every change, so editor state must survive
// a rebuild and must not outlive the row it belongs to.
async function testSiteManagerEditorAcrossRebuilds(browser, origin) {
  for (const platform of ["desktop", "android"]) {
    const params = new URLSearchParams({
      platform,
      tab: "about:config",
      disabledDomains: "both.example,disabled-only.example",
      siteOverrides: "both.example:5.5",
    });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.goto(`${origin}/tools/capture/popup-harness.html?${params}`, { waitUntil: "networkidle" });
    await waitForReady(page);
    const root = page.locator("#root");
    await root.locator("[aria-controls='siteSettingsManager']").click();

    await root.locator("[data-hostname='both.example'] [data-manager-action='edit-threshold']").click();
    const draftInput = root.locator("[data-hostname='both.example'] [data-manager-action='override-input']");
    await draftInput.fill("9.25");
    await root.locator("[data-hostname='both.example'] [data-manager-action='toggle-enabled']").focus();
    await page.keyboard.press("Space");
    assert.equal(await managerRowText(page, "both.example", ".site-manager__state"), "Enabled");
    assert.equal(await draftInput.inputValue(), "9.25", `${platform}: switching a site keeps its unsaved threshold`);

    await root.locator("[data-hostname='disabled-only.example'] [data-manager-action='edit-threshold']").click();
    await root.locator("[data-hostname='disabled-only.example'] [data-manager-action='toggle-enabled']").focus();
    await page.keyboard.press("Space");
    assert.equal(await managerActionCount(page, "disabled-only.example", "toggle-enabled"), 0);
    assert.equal((await popupFocus(page))?.hostname, "both.example", `${platform}: the edited row disappearing focuses the next row`);
    await page.keyboard.press("Escape");
    assert.equal(
      (await popupFocus(page))?.controls,
      "siteSettingsManager",
      `${platform}: Escape after the edited row disappears closes the manager`
    );
    assert.equal(await page.evaluate(() => (
      document.getElementById("root").shadowRoot.querySelector("#siteSettingsManager").hidden
    )), true);
    await page.close();
  }
}

// Valid hostnames that the settings normalizer accepts, from ordinary to the 253-character limit.
const LAYOUT_HOSTNAMES = (() => {
  const label = (seed, length) => seed.repeat(Math.ceil(length / seed.length)).slice(0, length);
  const nearLimit = [
    label("przewijanie", 63),
    label("powiadomienia", 63),
    label("aktualnosci", 63),
    label("wiadomosci", 53),
    "example",
  ].join(".");
  assert.equal(nearLimit.length, 253);
  return {
    short: "quiet.example",
    original: "bardzodlugadomenaktoszalozylsobieprzedchwila.example",
    subdomains: "aktualnosci-regionalne.wiadomosci-lokalne.portal-informacyjny.przyklad.example",
    label63: `${label("pojedynczaetykietadomeny", 63)}.example`,
    nearLimit,
    // wiadomości-regionalne-z-łodzi-i-okolic.województwo-łódzkie.example
    punycode: "xn--wiadomoci-regionalne-z-odzi-i-okolic-04f74g.xn--wojewdztwo-dzkie-9ubg41m.example",
  };
})();

const SITE_SWITCH_COPY = {
  "en-US": { title: "This site", label: "Enabled on this site", separator: ": " },
  "pl-PL": { title: "Ta strona", label: "Włączone na tej stronie", separator: ": " },
  "fr-FR": { title: "Ce site", label: "Activé sur ce site", separator: "\u00a0: " },
};

// The capture harness frames the popup in a marketing stage. Layout checks
// take the stage away and apply the platform popup stylesheet, as the
// extension's own popup page does.
async function openIsolatedPopup(browser, origin, { platform, width, height = 640, colorScheme = "light", params, probe = false, pageOptions = {}, before = null }) {
  const page = await browser.newPage({ viewport: { width, height }, colorScheme, ...pageOptions });
  if (probe) {
    await installManagerRowProbe(page);
  }
  if (before) {
    await before(page);
  }
  const query = new URLSearchParams({ platform, ...params });
  await page.goto(`${origin}/tools/capture/popup-harness.html?${query}`, { waitUntil: "networkidle" });
  await waitForReady(page);
  await page.evaluate(async (stylesheet) => {
    document.body.replaceChildren(document.getElementById("root"));
    const link = document.querySelector("link[rel='stylesheet']");
    await new Promise((resolve, reject) => {
      link.addEventListener("load", resolve, { once: true });
      link.addEventListener("error", reject, { once: true });
      link.href = stylesheet;
    });
    await document.fonts.ready;
  }, `/${platform}/popup/popup.css`);
  return page;
}

// Measures painted text, not only scroll sizes: some popup containers clip
// overflow, so a long word can run under a control without any scrollbar.
async function hostnameLayoutReport(page) {
  return page.evaluate(() => {
    const tolerance = 1;
    const root = document.getElementById("root").shadowRoot;
    const viewportWidth = document.documentElement.clientWidth;
    const problems = [];
    const round = (rect) => `[${Math.round(rect.left)}, ${Math.round(rect.right)}] x [${Math.round(rect.top)}, ${Math.round(rect.bottom)}]`;
    const rendered = (element) => Boolean(element) && element.getClientRects().length > 0;
    const textRects = (node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
    };
    const inside = (inner, outer, { vertical = true } = {}) => (
      inner.left >= outer.left - tolerance
      && inner.right <= outer.right + tolerance
      && (!vertical || (inner.top >= outer.top - tolerance && inner.bottom <= outer.bottom + tolerance))
    );
    const overlaps = (a, b) => (
      a.left < b.right - tolerance
      && a.right > b.left + tolerance
      && a.top < b.bottom - tolerance
      && a.bottom > b.top + tolerance
    );
    const noHorizontalScroll = (name, element) => {
      if (rendered(element) && element.scrollWidth > element.clientWidth + tolerance) {
        problems.push(`${name} scrolls horizontally: ${element.scrollWidth} > ${element.clientWidth}`);
      }
    };
    // Text runs are checked across; Firefox's run boxes are as tall as the
    // font, beyond the line box, so the element's own box is checked vertically.
    const textInside = (name, element, container) => {
      if (!rendered(element)) return;
      const limit = container.getBoundingClientRect();
      textRects(element).forEach((rect) => {
        if (!inside(rect, limit, { vertical: false })) {
          problems.push(`${name} text ${round(rect)} leaves its container ${round(limit)}`);
        }
      });
      const elementBox = element.getBoundingClientRect();
      if (!inside(elementBox, limit)) {
        problems.push(`${name} ${round(elementBox)} leaves its container ${round(limit)}`);
      }
      noHorizontalScroll(name, element);
    };

    // Every painted text run stays inside the popup's width. Text for screen
    // readers only, such as the status announcement, is clipped, not painted.
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent.trim() || node.parentElement.closest(".sr-only, .status-announcement")) continue;
      textRects(node).forEach((rect) => {
        if (rect.left < -tolerance || rect.right > viewportWidth + tolerance) {
          problems.push(`text "${node.textContent.slice(0, 32)}" ${round(rect)} leaves the ${viewportWidth}px popup`);
        }
      });
    }

    noHorizontalScroll(".content", root.querySelector(".content"));
    root.querySelectorAll(".section").forEach((section, index) => noHorizontalScroll(`.section #${index}`, section));
    noHorizontalScroll(".site-manager__list", root.querySelector(".site-manager__list"));

    const siteSwitch = root.getElementById("siteEnabled");
    const siteSection = siteSwitch.closest(".section");
    const header = siteSection.querySelector(".section__header");
    const heading = header.querySelector(".section__title");
    if (!inside(header.getBoundingClientRect(), siteSection.getBoundingClientRect())) {
      problems.push(`site header ${round(header.getBoundingClientRect())} leaves its card ${round(siteSection.getBoundingClientRect())}`);
    }
    textInside("site heading", heading, header);

    const switchWrap = siteSwitch.closest(".switch");
    const track = switchWrap.querySelector(".switch__track");
    const row = siteSwitch.closest(".section-row");
    const label = row.querySelector(".section-row__title");
    if (rendered(row)) {
      const switchBox = switchWrap.getBoundingClientRect();
      if (!inside(switchBox, row.getBoundingClientRect())) {
        problems.push(`site switch ${round(switchBox)} leaves its row ${round(row.getBoundingClientRect())}`);
      }
      if (switchBox.left < -tolerance || switchBox.right > viewportWidth + tolerance) {
        problems.push(`site switch ${round(switchBox)} leaves the ${viewportWidth}px popup`);
      }
      [label, heading].forEach((element) => textRects(element).forEach((rect) => {
        if (overlaps(rect, switchBox)) {
          problems.push(`text "${element.textContent.slice(0, 32)}" ${round(rect)} paints over the site switch ${round(switchBox)}`);
        }
      }));
      textInside("site switch label", label, row);
    }

    const editor = root.querySelector(".site-manager__editor");
    const confirmation = root.querySelector(".site-manager__confirmation");
    const list = root.querySelector(".site-manager__list");
    textInside("editor label", root.querySelector(".site-manager__editor-label"), editor);
    textInside("confirmation text", root.querySelector(".site-manager__confirmation-text"), confirmation);
    [editor, confirmation].filter(rendered).forEach((container) => {
      const limit = container.getBoundingClientRect();
      const listBox = list.getBoundingClientRect();
      container.querySelectorAll("input, button").forEach((control) => {
        const rect = control.getBoundingClientRect();
        if (!inside(rect, limit)) {
          problems.push(`${control.dataset.managerAction} ${round(rect)} leaves ${container.className} ${round(limit)}`);
        }
        // The list scrolls, so it clips; a 2px outline with a 2px offset must still fit.
        const ring = { left: rect.left - 4, right: rect.right + 4, top: rect.top, bottom: rect.bottom };
        if (!inside(ring, listBox, { vertical: false })) {
          problems.push(`${control.dataset.managerAction} focus ring ${round(ring)} is clipped by the list ${round(listBox)}`);
        }
      });
    });

    const status = root.querySelector(".status");
    const footer = root.querySelector(".footer");
    const content = root.querySelector(".content");
    if (status.classList.contains("visible")) {
      textInside("footer status", status, footer);
      if (footer.getBoundingClientRect().top < content.getBoundingClientRect().bottom - tolerance) {
        problems.push("the footer covers the settings");
      }
    }

    return {
      problems,
      heading: heading.textContent,
      label: rendered(row) ? label.textContent : null,
      switchName: siteSwitch.getAttribute("aria-label"),
      switchChecked: siteSwitch.checked,
      switchSize: [
        Math.round(track.getBoundingClientRect().width),
        Math.round(track.getBoundingClientRect().height),
        Math.round(switchWrap.getBoundingClientRect().height),
      ],
      status: status.classList.contains("visible") ? status.textContent : null,
    };
  });
}

async function assertHostnameLayout(page, context, stage) {
  const report = await hostnameLayoutReport(page);
  assert.deepEqual(report.problems, [], `${context}, ${stage}: popup layout`);
  return report;
}

// Waits for a new status message: the previous one can still be on screen.
async function waitForStatus(page, text, previous = null) {
  await page.waitForFunction(({ expected, previous }) => {
    const status = document.getElementById("root").shadowRoot.querySelector(".status");
    return status.classList.contains("visible")
      && status.textContent.includes(expected)
      && status.textContent !== previous;
  }, { expected: text, previous });
  return page.evaluate(() => document.getElementById("root").shadowRoot.querySelector(".status").textContent);
}

async function testPopupHostnameLayout(browser, origin) {
  const viewports = [
    { platform: "desktop", width: 360 },
    { platform: "android", width: 320 },
    { platform: "android", width: 360 },
    { platform: "android", width: 386 },
    { platform: "android", width: 480 },
  ];
  const locales = Object.keys(SITE_SWITCH_COPY);
  const hostnameCases = Object.entries(LAYOUT_HOSTNAMES);

  for (const [viewportIndex, { platform, width }] of viewports.entries()) {
    const switchSize = platform === "android" ? [42, 24, 44] : [36, 20, 20];
    for (const [hostIndex, [kind, hostname]] of hostnameCases.entries()) {
      // Every viewport sees each locale and both color schemes; the reported
      // reproduction stays in Polish at every width.
      const locale = kind === "original" ? "pl-PL" : locales[(viewportIndex + hostIndex) % locales.length];
      const colorScheme = (viewportIndex + hostIndex) % 2 ? "dark" : "light";
      const copy = SITE_SWITCH_COPY[locale];
      const context = `${platform} ${width}px ${locale} ${colorScheme} ${kind}`;
      const page = await openIsolatedPopup(browser, origin, {
        platform,
        width,
        colorScheme,
        params: { locale, tab: `https://${hostname}/feed`, siteOverrides: `${hostname}:11.25` },
      });
      const root = page.locator("#root");

      const initial = await assertHostnameLayout(page, context, "initial");
      assert.equal(initial.heading, `${copy.title}${copy.separator}${hostname}`, `${context}: the heading names the whole host`);
      assert.equal(initial.label, copy.label, `${context}: the switch row has the short localized label`);
      assert.equal(initial.switchName, `${copy.label}${copy.separator}${hostname}`, `${context}: the switch name starts with its label and names the host`);
      assert.equal(await page.getByRole("switch", { name: hostname }).count(), 1, `${context}: the computed accessible name keeps the host`);
      assert.deepEqual(initial.switchSize, switchSize, `${context}: the switch keeps its size`);

      await root.locator("#siteEnabled").focus();
      await page.keyboard.press("Space");
      let status = await waitForStatus(page, hostname);
      const disabled = await assertHostnameLayout(page, context, "site disabled status");
      assert.equal(disabled.switchChecked, false, `${context}: Space turns the site off`);
      assert.equal((await popupFocus(page)).id, "siteEnabled", `${context}: focus stays on the switch`);
      await page.keyboard.press("Enter");
      status = await waitForStatus(page, hostname, status);
      const enabled = await assertHostnameLayout(page, context, "site enabled status");
      assert.equal(enabled.switchChecked, true, `${context}: Enter turns the site back on`);
      assert.deepEqual(enabled.switchSize, switchSize, `${context}: the switch keeps its size after toggling`);

      if (kind !== "short") {
        await root.locator("#siteOverrideEnabled").click();
        status = await waitForStatus(page, hostname, status);
        await assertHostnameLayout(page, context, "override off status");
        await root.locator("#siteOverrideEnabled").click();
        status = await waitForStatus(page, hostname, status);
        await assertHostnameLayout(page, context, "override on status");

        await root.locator("[aria-controls='siteSettingsManager']").click();
        await root.locator("[data-manager-action='edit-threshold']").click();
        assert.match(await root.locator(".site-manager__editor-label").textContent(), new RegExp(hostname.replaceAll(".", "\\.")));
        await assertHostnameLayout(page, context, "threshold editor");
        await page.keyboard.press("Escape");

        await root.locator("[data-manager-action='remove-site']").click();
        assert.ok((await root.locator(".site-manager__confirmation-text").textContent()).includes(hostname));
        await assertHostnameLayout(page, context, "removal confirmation");
        await root.locator("[data-manager-action='confirm']").click();
        await waitForStatus(page, hostname, status);
        await assertHostnameLayout(page, context, "removal status");
      }
      await page.close();
    }
  }

  // Without a usable page address the section keeps its fallback title and hides the switch row.
  for (const [platform, width, locale] of [["desktop", 360, "fr-FR"], ["android", 320, "pl-PL"]]) {
    const copy = SITE_SWITCH_COPY[locale];
    const context = `${platform} ${width}px ${locale} unavailable site`;
    const page = await openIsolatedPopup(browser, origin, {
      platform,
      width,
      params: { locale, tabUrlMissing: "1" },
    });
    const report = await assertHostnameLayout(page, context, "initial");
    assert.equal(report.heading, copy.title, `${context}: fallback heading`);
    assert.equal(report.label, null, `${context}: the switch row stays hidden`);
    assert.equal(report.switchName, copy.label, `${context}: the hidden switch keeps the short name`);
    await page.close();
  }
}

async function openThresholdPopup(browser, origin, platform, extraParams = {}, { probe = false } = {}) {
  const params = new URLSearchParams({
    platform,
    tab: "https://current.example/article",
    threshold: "7",
    siteOverrides: "tiny.example:0.004;precise.example:7.999",
    ...extraParams,
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  if (probe) {
    await installManagerRowProbe(page);
  }
  await page.goto(`${origin}/tools/capture/popup-harness.html?${params}`, { waitUntil: "networkidle" });
  await waitForReady(page);
  // Record every persistent write behind the harness settings store, and every
  // Escape before the popup handles it. A write settles on a later task, as it
  // does across the real extension message channel.
  await page.evaluate(() => {
    const area = window.__SURFACED_CAPTURE__.storageArea;
    const set = area.set.bind(area);
    window.__thresholdWrites = [];
    window.__holdThresholdWrites = false;
    window.__heldThresholdWrites = [];
    window.__releaseThresholdWrite = () => window.__heldThresholdWrites.shift()?.();
    area.set = (values) => {
      window.__thresholdWrites.push(structuredClone(values));
      const turn = window.__holdThresholdWrites
        ? new Promise((resolve) => window.__heldThresholdWrites.push(resolve))
        : new Promise((resolve) => setTimeout(resolve, 0));
      return turn.then(() => set(values));
    };
    window.__escapeEvents = [];
    window.addEventListener("keydown", (event) => {
      if (event.key === "Escape") window.__escapeEvents.push(event);
    }, true);
  });
  return page;
}

async function settleThresholdWrites(page) {
  // Harness ports deliver on later tasks; the store then serializes writes.
  await page.waitForTimeout(60);
  await page.evaluate(() => window.__SURFACED_CAPTURE__.settingsStore.whenIdle());
  await page.waitForTimeout(20);
}

async function thresholdSnapshot(page) {
  return page.evaluate(async () => {
    const root = document.getElementById("root").shadowRoot;
    const stored = await browser.storage.local.get(null);
    const writes = window.__thresholdWrites;
    return {
      global: root.querySelector("#globalThresholdValue").value,
      globalUnit: root.querySelector("#globalThresholdValue + .threshold-unit").textContent,
      site: root.querySelector("#siteThresholdValue").value,
      siteUnit: root.querySelector("#siteThresholdValue + .threshold-unit").textContent,
      storedThreshold: stored.scrollNotifierThreshold,
      storedOverride: stored.scrollNotifierSiteOverrides["current.example"] ?? null,
      overrides: stored.scrollNotifierSiteOverrides,
      disabledDomains: stored.scrollNotifierDisabledDomains,
      writes: writes.length,
      writtenThresholds: writes.map((write) => write.scrollNotifierThreshold),
      writtenOverrides: writes.map((write) => write.scrollNotifierSiteOverrides["current.example"] ?? null),
      statusVisible: root.querySelector(".status").classList.contains("visible"),
      status: root.querySelector(".status").textContent,
      focus: root.activeElement?.id || "",
      pendingDrafts: window.__SURFACED_CAPTURE__.pendingThresholdDrafts,
      openPorts: window.__SURFACED_CAPTURE__.openPorts,
    };
  });
}

async function typeThreshold(page, input, text, { delay = 20 } = {}) {
  await input.focus();
  await page.keyboard.press("Control+A");
  if (text) {
    await page.keyboard.type(text, { delay });
  } else {
    await page.keyboard.press("Backspace");
  }
}

async function closeHarnessPopup(page) {
  await page.evaluate(() => window.__SURFACED_CAPTURE__.closePopupPorts());
  await settleThresholdWrites(page);
}

// Typing edits a local draft; only a commit writes the settings that tabs read.
async function testThresholdDraftEditing(browser, origin) {
  for (const platform of ["desktop", "android"]) {
    const page = await openThresholdPopup(browser, origin, platform);
    const globalInput = page.locator("#root").locator("#globalThresholdValue");

    await typeThreshold(page, globalInput, "1");
    await page.waitForTimeout(780);
    let state = await thresholdSnapshot(page);
    assert.deepEqual({
      global: state.global,
      unit: state.globalUnit,
      writes: state.writes,
      stored: state.storedThreshold,
      statusVisible: state.statusVisible,
      pendingDrafts: state.pendingDrafts,
    }, {
      global: "1",
      unit: "screen",
      writes: 0,
      stored: 7,
      statusVisible: false,
      pendingDrafts: 1,
    }, `${platform}: a typed 1 stays a local draft, mirrored only for popup close`);

    await page.keyboard.type("2");
    state = await thresholdSnapshot(page);
    assert.deepEqual([state.global, state.globalUnit, state.writes], ["12", "screens", 0], `${platform}: the draft keeps its text and unit`);
    await page.keyboard.press("Enter");
    await settleThresholdWrites(page);
    state = await thresholdSnapshot(page);
    assert.deepEqual({
      stored: state.storedThreshold,
      written: state.writtenThresholds,
      status: state.statusVisible && state.status,
      focus: state.focus,
      pendingDrafts: state.pendingDrafts,
      openPorts: state.openPorts,
    }, {
      stored: 12,
      written: [12],
      status: "Saved ✓",
      focus: "globalThresholdValue",
      pendingDrafts: 0,
      openPorts: 0,
    }, `${platform}: Enter writes 12 once, confirms it, and keeps focus`);

    for (const [text, expected, commitKey] of [
      ["5.5", 5.5, "Enter"],
      ["5.25", 5.25, "Tab"],
      ["0.004", 0.004, "Enter"],
      ["7.999", 7.999, "Tab"],
      ["1e-7", 1e-7, "Enter"],
      ["1e3", 1000, "Enter"],
      ["20", 20, "Enter"],
    ]) {
      const before = (await thresholdSnapshot(page)).writes;
      await typeThreshold(page, globalInput, text);
      assert.equal((await thresholdSnapshot(page)).writes, before, `${platform}: typing ${text} writes nothing`);
      await page.keyboard.press(commitKey);
      await settleThresholdWrites(page);
      state = await thresholdSnapshot(page);
      assert.deepEqual(
        [state.storedThreshold, state.writtenThresholds.slice(before), state.global],
        [expected, [expected], String(expected)],
        `${platform}: ${text} committed with ${commitKey} is written once and exactly`
      );
    }

    for (const [label, text, commitKey] of [
      ["an empty field", "", "Tab"],
      ["zero", "0", "Enter"],
      ["a negative value", "-2", "Enter"],
      ["a lone minus sign", "-", "Tab"],
    ]) {
      await typeThreshold(page, globalInput, text);
      await page.keyboard.press(commitKey);
      await settleThresholdWrites(page);
      state = await thresholdSnapshot(page);
      assert.deepEqual(
        [state.storedThreshold, state.writes, state.global, state.globalUnit, state.pendingDrafts],
        [20, 8, "20", "screens", 0],
        `${platform}: ${label} restores the saved value without a write`
      );
    }

    // Engines differ on "5." (Chromium reports it as empty, Firefox as 5), but
    // neither writes until the completed value is committed.
    await typeThreshold(page, globalInput, "5.");
    assert.equal((await thresholdSnapshot(page)).writes, 8, `${platform}: an incomplete decimal writes nothing`);
    await page.keyboard.type("5");
    await page.keyboard.press("Enter");
    await settleThresholdWrites(page);
    state = await thresholdSnapshot(page);
    assert.deepEqual(state.writtenThresholds.slice(8), [5.5], `${platform}: only the completed decimal is written`);

    await typeThreshold(page, globalInput, "9");
    await page.keyboard.press("Escape");
    assert.equal((await thresholdSnapshot(page)).global, "5.5", `${platform}: Escape restores the saved value at once`);
    await settleThresholdWrites(page);
    state = await thresholdSnapshot(page);
    assert.deepEqual(
      [state.global, state.writes, state.pendingDrafts, state.focus],
      ["5.5", 9, 0, "globalThresholdValue"],
      `${platform}: Escape discards the draft without a write and keeps focus`
    );
    assert.equal(await page.evaluate(() => window.__escapeEvents.at(-1).defaultPrevented), true, `${platform}: Escape with a draft stays in the popup`);
    await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(() => window.__escapeEvents.at(-1).defaultPrevented), false, `${platform}: Escape without a draft keeps native popup behavior`);

    const control = globalInput.locator("../..");
    await typeThreshold(page, globalInput, "9.25");
    await control.locator('[data-direction="increment"]').click();
    await settleThresholdWrites(page);
    state = await thresholdSnapshot(page);
    assert.deepEqual(
      [state.global, state.writtenThresholds.slice(9), state.focus],
      ["9.75", [9.75], "globalThresholdValue"],
      `${platform}: + steps from the draft and writes only the stepped value`
    );

    for (let click = 0; click < 5; click += 1) {
      await control.locator('[data-direction="decrement"]').click();
    }
    await settleThresholdWrites(page);
    state = await thresholdSnapshot(page);
    assert.deepEqual(
      [state.storedThreshold, state.writtenThresholds.slice(10)],
      [7.25, [9.25, 8.75, 8.25, 7.75, 7.25]],
      `${platform}: rapid stepper clicks each commit once, in order`
    );

    await typeThreshold(page, globalInput, "8");
    await page.locator("#root").locator(".icon-button[aria-controls='thresholdHelper']").click();
    await settleThresholdWrites(page);
    state = await thresholdSnapshot(page);
    assert.deepEqual([state.storedThreshold, state.writes], [8, 16], `${platform}: moving to another control commits the draft`);
    await page.close();
  }
}

// Closing the popup commits the last valid draft through the background,
// which also keeps it across a restart and drops it for a newer import.
async function testThresholdDraftLifecycle(browser, origin) {
  for (const platform of ["desktop", "android"]) {
    for (const [delayMs, text, expected] of [[0, "5.25", 5.25], [50, "12", 12], [100, "0.004", 0.004]]) {
      const page = await openThresholdPopup(browser, origin, platform);
      await typeThreshold(page, page.locator("#root").locator("#globalThresholdValue"), text);
      await page.waitForTimeout(delayMs);
      await closeHarnessPopup(page);
      const state = await thresholdSnapshot(page);
      assert.deepEqual(
        [state.storedThreshold, state.writtenThresholds],
        [expected, [expected]],
        `${platform}: closing ${delayMs} ms after typing ${text} commits it once`
      );
      await page.close();
    }

    for (const [label, steps] of [
      ["an emptied field", ["12", ""]],
      ["a lone minus sign", ["-"]],
      ["zero", ["0"]],
    ]) {
      const page = await openThresholdPopup(browser, origin, platform);
      for (const text of steps) {
        await typeThreshold(page, page.locator("#root").locator("#globalThresholdValue"), text);
      }
      await closeHarnessPopup(page);
      const state = await thresholdSnapshot(page);
      assert.deepEqual([state.storedThreshold, state.writes], [7, 0], `${platform}: closing with ${label} keeps the saved value`);
      await page.close();
    }

    const restartPage = await openThresholdPopup(browser, origin, platform);
    await typeThreshold(restartPage, restartPage.locator("#root").locator("#globalThresholdValue"), "15");
    await settleThresholdWrites(restartPage);
    await restartPage.evaluate(() => window.__SURFACED_CAPTURE__.restartBackground());
    await settleThresholdWrites(restartPage);
    assert.equal((await thresholdSnapshot(restartPage)).pendingDrafts, 1, `${platform}: the popup resends its draft to a restarted background`);
    await closeHarnessPopup(restartPage);
    assert.deepEqual((await thresholdSnapshot(restartPage)).writtenThresholds, [15]);
    await restartPage.close();

    const importPage = await openThresholdPopup(browser, origin, platform);
    const importInput = importPage.locator("#root").locator("#globalThresholdValue");
    await typeThreshold(importPage, importInput, "15");
    await settleThresholdWrites(importPage);
    const imported = {
      scrollNotifierThreshold: 3,
      scrollNotifierText: "Imported during a draft",
      scrollNotifierEnabled: true,
      scrollNotifierDisabledDomains: [],
      scrollNotifierSiteOverrides: { "current.example": 9 },
    };
    assert.equal(await importPage.evaluate((settings) => browser.runtime.sendMessage({
      type: "SURFACED_SETTINGS_REPLACE",
      settings,
    }).then((response) => response.ok), imported), true);
    await importPage.waitForFunction(() => (
      document.getElementById("root").shadowRoot.querySelector("#globalThresholdValue").value === "3"
    ));
    await importPage.keyboard.press("Tab");
    await closeHarnessPopup(importPage);
    let state = await thresholdSnapshot(importPage);
    assert.equal(state.writes, 1, `${platform}: only the import writes`);
    assert.deepEqual(
      await importPage.evaluate(() => browser.storage.local.get(null)),
      imported,
      `${platform}: a draft typed before an import cannot overwrite it`
    );
    await importPage.close();

    const pausePage = await openThresholdPopup(browser, origin, platform);
    const pauseInput = pausePage.locator("#root").locator("#globalThresholdValue");
    await typeThreshold(pausePage, pauseInput, "11");
    await pausePage.evaluate(() => browser.runtime.sendMessage({ type: "SET_SESSION_PAUSED", paused: true }));
    await pausePage.waitForFunction(() => (
      document.getElementById("root").shadowRoot.querySelector(".session-section").dataset.state === "paused"
    ));
    state = await thresholdSnapshot(pausePage);
    assert.deepEqual([state.global, state.writes, state.focus], ["11", 0, "globalThresholdValue"], `${platform}: pausing keeps the draft`);
    await pausePage.evaluate(() => browser.runtime.sendMessage({ type: "SET_SESSION_PAUSED", paused: false }));
    await pausePage.keyboard.press("Enter");
    await settleThresholdWrites(pausePage);
    assert.deepEqual((await thresholdSnapshot(pausePage)).writtenThresholds, [11], `${platform}: the draft commits after resume`);
    await pausePage.close();

    const failurePage = await openThresholdPopup(browser, origin, platform, { storageSetFailures: "1" });
    await typeThreshold(failurePage, failurePage.locator("#root").locator("#globalThresholdValue"), "11");
    await failurePage.keyboard.press("Enter");
    await failurePage.waitForFunction(() => (
      document.getElementById("root").shadowRoot.querySelector(".storage-state").dataset.phase === "error"
    ));
    assert.match((await popupFocus(failurePage)).className, /storage-state__retry/, `${platform}: a failed commit offers Retry`);
    await failurePage.keyboard.press("Enter");
    await failurePage.waitForFunction(() => (
      document.getElementById("root").shadowRoot.querySelector(".storage-state").hidden
    ));
    state = await thresholdSnapshot(failurePage);
    assert.deepEqual([state.storedThreshold, state.global], [11, "11"], `${platform}: Retry persists the committed draft`);
    await failurePage.close();
  }
}

async function testSiteThresholdDrafts(browser, origin) {
  for (const platform of ["desktop", "android"]) {
    const page = await openThresholdPopup(browser, origin, platform);
    const root = page.locator("#root");
    const globalInput = root.locator("#globalThresholdValue");
    const siteInput = root.locator("#siteThresholdValue");

    await root.locator("#siteOverrideEnabled").check();
    await settleThresholdWrites(page);
    let state = await thresholdSnapshot(page);
    assert.deepEqual([state.storedOverride, state.writes], [7, 1], `${platform}: a custom value starts from the global threshold`);

    await typeThreshold(page, siteInput, "1");
    await page.waitForTimeout(780);
    await page.keyboard.type("2");
    state = await thresholdSnapshot(page);
    assert.deepEqual(
      [state.site, state.siteUnit, state.writes, state.storedOverride, state.pendingDrafts],
      ["12", "screens", 1, 7, 1],
      `${platform}: a slowly typed site value stays a draft`
    );
    await page.keyboard.press("Enter");
    await settleThresholdWrites(page);
    state = await thresholdSnapshot(page);
    assert.deepEqual(
      [state.storedOverride, state.storedThreshold, state.writtenOverrides.slice(1)],
      [12, 7, [12]],
      `${platform}: Enter writes the site value once without touching the global one`
    );

    await typeThreshold(page, globalInput, "9");
    await page.keyboard.press("Enter");
    await settleThresholdWrites(page);
    state = await thresholdSnapshot(page);
    assert.deepEqual(state.overrides, {
      "current.example": 12,
      "precise.example": 7.999,
      "tiny.example": 0.004,
    }, `${platform}: global editing leaves site overrides intact`);

    await typeThreshold(page, siteInput, "3");
    await root.locator("#siteOverrideEnabled").uncheck();
    await settleThresholdWrites(page);
    state = await thresholdSnapshot(page);
    assert.deepEqual(
      [state.storedOverride, state.storedThreshold, state.site, state.pendingDrafts],
      [null, 9, "9", 0],
      `${platform}: turning the custom value off returns to the global threshold`
    );

    await root.locator("#siteOverrideEnabled").check();
    await typeThreshold(page, siteInput, "5");
    await root.locator("#siteEnabled").uncheck();
    await settleThresholdWrites(page);
    state = await thresholdSnapshot(page);
    const writesAfterDisable = state.writes;
    assert.deepEqual(
      [state.disabledDomains.includes("current.example"), state.storedOverride, state.pendingDrafts],
      [true, 5, 0],
      `${platform}: disabling the site while editing leaves no stale draft`
    );
    await root.locator("#siteEnabled").check();

    await typeThreshold(page, siteInput, "0.004");
    await page.keyboard.press("Enter");
    await settleThresholdWrites(page);
    assert.equal((await thresholdSnapshot(page)).site, "0.004");
    await root.locator("[aria-controls='siteSettingsManager']").click();
    const summaries = await root.locator(".site-manager__threshold").allTextContents();
    assert.ok(summaries.includes("Custom threshold · 0.004 screens"));
    assert.ok(summaries.includes("Custom threshold · 7.999 screens"));

    // The site manager keeps its explicit Save: closing discards its editor.
    await root.locator("[data-hostname='precise.example'] [data-manager-action='edit-threshold']").click();
    await root.locator("[data-hostname='precise.example'] [data-manager-action='override-input']").fill("2");
    await root.locator("[aria-controls='siteSettingsManager']").click();

    for (const input of [globalInput, siteInput]) {
      const control = input.locator("../..");
      for (const [initial, incremented] of [
        [5.254, 5.754],
        [7.999, 8.499],
        [1e-7, 0.5000001],
        [1e21, 1e21],
        [Number.MAX_VALUE, Number.MAX_VALUE],
      ]) {
        await input.fill(String(initial));
        await control.locator('[data-direction="increment"]').click();
        assert.equal(await input.inputValue(), String(incremented), `${platform}: decimal increment from ${initial}`);
        await settleThresholdWrites(page);
        const storedValue = await input.evaluate(async (element) => {
          const stored = await browser.storage.local.get(null);
          return element.id === "globalThresholdValue"
            ? stored.scrollNotifierThreshold
            : stored.scrollNotifierSiteOverrides["current.example"];
        });
        assert.equal(storedValue, incremented, `${platform}: stepper persists the exact result`);
        await control.locator('[data-direction="decrement"]').click();
        assert.equal(await input.inputValue(), String(initial), `${platform}: decimal decrement back to ${initial}`);
      }
    }

    await settleThresholdWrites(page);
    const writesBeforeClose = (await thresholdSnapshot(page)).writes;
    assert.ok(writesBeforeClose > writesAfterDisable);
    await closeHarnessPopup(page);
    state = await thresholdSnapshot(page);
    assert.equal(state.writes, writesBeforeClose, `${platform}: closing with nothing pending writes nothing`);
    assert.equal(state.overrides["precise.example"], 7.999, `${platform}: an unsaved site-manager edit is not committed on close`);
    await page.close();
  }
}

async function importInHarness(page, settings, { broadcast = true } = {}) {
  return page.evaluate(async ({ snapshot, announce }) => {
    window.__SURFACED_CAPTURE__.broadcastState.suppressSettingsReplaced = !announce;
    // The import page is another extension page: the popup only hears the
    // broadcast, or a later reply that names the new generation.
    const response = await browser.runtime.sendMessage({ type: "SURFACED_SETTINGS_REPLACE", settings: snapshot });
    return response.ok;
  }, { snapshot: settings, announce: broadcast });
}

async function siteControlsSnapshot(page) {
  return page.evaluate(() => {
    const root = document.getElementById("root").shadowRoot;
    return {
      global: root.querySelector("#globalThresholdValue").value,
      overrideChecked: root.querySelector("#siteOverrideEnabled").checked,
      sitePanelHidden: root.querySelector(".site-override-panel").hidden,
      site: root.querySelector("#siteThresholdValue").value,
    };
  });
}

async function changeReminderText(page, text) {
  await page.locator("#root").locator("#notificationText").fill(text);
  await page.waitForFunction(async (expected) => (
    (await browser.storage.local.get(null)).scrollNotifierText === expected
  ), text);
  await settleThresholdWrites(page);
}

function importedSnapshot(overrides = {}) {
  return {
    scrollNotifierThreshold: 20.5,
    scrollNotifierText: "Imported while the popup was open",
    scrollNotifierEnabled: true,
    scrollNotifierDisabledDomains: [],
    scrollNotifierSiteOverrides: { "tiny.example": 0.004 },
    ...overrides,
  };
}

// An import from another page must not be undone by an untouched, outdated
// threshold field, whether the popup hears the broadcast or a later reply.
async function testThresholdImportReconciliation(browser, origin) {
  for (const platform of ["desktop", "android"]) {
    for (const broadcast of [true, false]) {
      const mode = `${platform}, ${broadcast ? "broadcast" : "missed broadcast"}`;

      const globalPage = await openThresholdPopup(browser, origin, platform);
      const globalInput = globalPage.locator("#root").locator("#globalThresholdValue");
      assert.equal(await importInHarness(globalPage, importedSnapshot(), { broadcast }), true);
      await settleThresholdWrites(globalPage);
      assert.equal((await thresholdSnapshot(globalPage)).global, broadcast ? "20.5" : "7", `${mode}: the popup shows the import only once it hears of it`);
      await globalInput.focus();
      await globalPage.keyboard.press("Tab");
      await settleThresholdWrites(globalPage);
      let state = await thresholdSnapshot(globalPage);
      assert.deepEqual([state.storedThreshold, state.writes], [20.5, 1], `${mode}: leaving an untouched field writes nothing`);

      await changeReminderText(globalPage, "Changed after import");
      state = await thresholdSnapshot(globalPage);
      assert.deepEqual([state.global, state.storedThreshold], ["20.5", 20.5], `${mode}: the text reply reconciles the threshold`);
      await globalInput.focus();
      await globalPage.keyboard.press("Tab");
      await globalPage.keyboard.press("Shift+Tab");
      await globalPage.keyboard.press("Enter");
      await settleThresholdWrites(globalPage);
      state = await thresholdSnapshot(globalPage);
      assert.deepEqual(
        [state.storedThreshold, state.writtenThresholds],
        [20.5, [20.5, 20.5]],
        `${mode}: tabbing through and pressing Enter in an untouched field writes nothing`
      );
      await globalPage.close();

      for (const [label, overrides, expected] of [
        ["removed", { "tiny.example": 0.004 }, { overrideChecked: false, sitePanelHidden: true, global: "20.5" }],
        ["replaced", { "tiny.example": 0.004, "current.example": 10 }, { overrideChecked: true, sitePanelHidden: false, global: "20.5", site: "10" }],
      ]) {
        const page = await openThresholdPopup(browser, origin, platform, {
          siteOverrides: "current.example:8;tiny.example:0.004",
        });
        const root = page.locator("#root");
        assert.deepEqual(await siteControlsSnapshot(page), {
          global: "7", overrideChecked: true, sitePanelHidden: false, site: "8",
        });
        await importInHarness(page, importedSnapshot({ scrollNotifierSiteOverrides: overrides }), { broadcast });
        await settleThresholdWrites(page);
        if (!broadcast) {
          // A stale, visible site field is still not an edit.
          await root.locator("#siteThresholdValue").focus();
          await page.keyboard.press("Tab");
          await settleThresholdWrites(page);
          assert.deepEqual((await thresholdSnapshot(page)).overrides, overrides, `${mode}: an untouched stale site field keeps the import`);
          await changeReminderText(page, `Site change, ${label}`);
        }

        const controls = await siteControlsSnapshot(page);
        assert.deepEqual(
          Object.fromEntries(Object.keys(expected).map((key) => [key, controls[key]])),
          expected,
          `${mode}: the ${label} override is reflected in the site controls`
        );
        if (!controls.sitePanelHidden) {
          await root.locator("#siteThresholdValue").focus();
          await page.keyboard.press("Tab");
        }
        await root.locator("#globalThresholdValue").focus();
        await page.keyboard.press("Tab");
        await settleThresholdWrites(page);
        state = await thresholdSnapshot(page);
        assert.deepEqual(
          [state.overrides, state.storedThreshold, state.writes],
          [overrides, 20.5, broadcast ? 1 : 2],
          `${mode}: the ${label} override and the global threshold stay as imported`
        );
        await root.locator("[aria-controls='siteSettingsManager']").click();
        const rows = await root.locator(".site-manager__item").evaluateAll((items) => items.map((item) => item.dataset.hostname));
        assert.deepEqual(rows, Object.keys(overrides).sort(), `${mode}: the site manager lists the imported sites`);
        await page.close();
      }

      // An edit in progress when the import lands is superseded by it, and a
      // new edit afterwards applies normally.
      const draftPage = await openThresholdPopup(browser, origin, platform);
      const draftInput = draftPage.locator("#root").locator("#globalThresholdValue");
      await typeThreshold(draftPage, draftInput, "12");
      await settleThresholdWrites(draftPage);
      await importInHarness(draftPage, importedSnapshot(), { broadcast });
      await settleThresholdWrites(draftPage);
      if (broadcast) {
        assert.equal((await thresholdSnapshot(draftPage)).global, "20.5", `${mode}: the import replaces the shown draft`);
      }
      await draftPage.keyboard.press("Enter");
      await settleThresholdWrites(draftPage);
      state = await thresholdSnapshot(draftPage);
      assert.deepEqual(
        [state.global, state.storedThreshold, state.writes, state.statusVisible],
        ["20.5", 20.5, 1, false],
        `${mode}: a draft begun before the import is not written`
      );
      await typeThreshold(draftPage, draftInput, "21");
      await draftPage.keyboard.press("Enter");
      await settleThresholdWrites(draftPage);
      state = await thresholdSnapshot(draftPage);
      assert.deepEqual([state.storedThreshold, state.writtenThresholds.slice(1)], [21, [21]], `${mode}: a new edit after the import applies`);
      await typeThreshold(draftPage, draftInput, "22");
      await closeHarnessPopup(draftPage);
      assert.equal((await thresholdSnapshot(draftPage)).storedThreshold, 22, `${mode}: and so does closing after one`);
      await draftPage.close();
    }

    // A failed import changes nothing: the draft stays and still commits.
    const failedPage = await openThresholdPopup(browser, origin, platform, { storageSetFailures: "1" });
    await typeThreshold(failedPage, failedPage.locator("#root").locator("#globalThresholdValue"), "12");
    assert.equal(await importInHarness(failedPage, importedSnapshot()), false);
    await failedPage.keyboard.press("Enter");
    await settleThresholdWrites(failedPage);
    const failedState = await thresholdSnapshot(failedPage);
    assert.deepEqual([failedState.global, failedState.storedThreshold], ["12", 12], `${platform}: a draft survives a failed import`);
    await failedPage.close();
  }
}

// An unsaved site-manager editor is threshold editing too: an import closes
// it, and a Save from one opened before the import cannot replace it.
async function testSiteManagerEditorAcrossImport(browser, origin) {
  for (const platform of ["desktop", "android"]) {
    for (const broadcast of [true, false]) {
      const mode = `${platform}, ${broadcast ? "broadcast" : "missed broadcast"}`;
      const page = await openThresholdPopup(browser, origin, platform);
      const root = page.locator("#root");
      await root.locator("[aria-controls='siteSettingsManager']").click();
      await root.locator("[data-hostname='precise.example'] [data-manager-action='edit-threshold']").click();
      await root.locator("[data-hostname='precise.example'] [data-manager-action='override-input']").fill("2");

      await importInHarness(page, importedSnapshot({
        scrollNotifierSiteOverrides: { "tiny.example": 0.004, "precise.example": 9.5 },
      }), { broadcast });
      await settleThresholdWrites(page);
      if (broadcast) {
        assert.equal(await managerActionCount(page, "precise.example", "override-input"), 0, `${mode}: the import closes the editor`);
        assert.equal((await popupFocus(page))?.action, "edit-threshold", `${mode}: focus returns to the row's Edit action`);
      } else {
        await root.locator("[data-hostname='precise.example'] [data-manager-action='save-override']").click();
        await settleThresholdWrites(page);
      }

      const state = await thresholdSnapshot(page);
      assert.deepEqual(
        [state.overrides["precise.example"], state.writes],
        [9.5, 1],
        `${mode}: the editor opened before the import does not save over it`
      );
      assert.equal(
        await managerRowText(page, "precise.example", ".site-manager__threshold"),
        "Custom threshold · 9.5 screens",
        `${mode}: the manager shows the imported value`
      );
      await page.close();
    }
  }
}

// Generations only move forward in a popup, and the custom-value switch, which
// writes the global threshold it shows, is checked against them too.
async function testThresholdGenerationOrdering(browser, origin) {
  for (const platform of ["desktop", "android"]) {
    const switchPage = await openThresholdPopup(browser, origin, platform);
    const imported = importedSnapshot({ scrollNotifierSiteOverrides: { "current.example": 10 } });
    await importInHarness(switchPage, imported, { broadcast: false });
    assert.equal(await switchPage.locator("#root").locator("#siteOverrideEnabled").isChecked(), false);
    await switchPage.locator("#root").locator("#siteOverrideEnabled").check();
    await settleThresholdWrites(switchPage);
    let state = await thresholdSnapshot(switchPage);
    assert.deepEqual(
      [state.storedOverride, state.writes, await switchPage.locator("#root").locator("#siteOverrideEnabled").isChecked(), state.site],
      [10, 1, true, "10"],
      `${platform}: a switch from before the import does not write the outdated global value`
    );
    await switchPage.close();

    const orderPage = await openThresholdPopup(browser, origin, platform);
    const firstImport = importedSnapshot();
    const secondImport = importedSnapshot({ scrollNotifierThreshold: 30, scrollNotifierText: "Second import" });
    await importInHarness(orderPage, firstImport, { broadcast: false });
    await importInHarness(orderPage, secondImport);
    await settleThresholdWrites(orderPage);
    assert.equal((await thresholdSnapshot(orderPage)).global, "30");

    const orderInput = orderPage.locator("#root").locator("#globalThresholdValue");
    await typeThreshold(orderPage, orderInput, "31");
    // The first import's broadcast arrives last.
    await orderPage.evaluate((settings) => {
      const message = { type: "SURFACED_SETTINGS_REPLACED", generation: 1, settings };
      window.__SURFACED_CAPTURE__.runtimeListeners.forEach((listener) => listener(message, {}));
    }, firstImport);
    state = await thresholdSnapshot(orderPage);
    assert.equal(state.global, "31", `${platform}: a late, older broadcast keeps the newer edit`);
    await orderPage.keyboard.press("Enter");
    await settleThresholdWrites(orderPage);
    state = await thresholdSnapshot(orderPage);
    assert.deepEqual([state.storedThreshold, state.writtenThresholds], [31, [20.5, 30, 31]], `${platform}: the newer edit applies`);
    await orderPage.close();
  }
}

// Holds the first resolved reply to a settings message of this type until the
// test releases it. The background has already processed the message.
async function holdNextResponse(page, type) {
  await page.evaluate((messageType) => {
    const send = browser.runtime.sendMessage.bind(browser.runtime);
    window.__heldResponse = null;
    browser.runtime.sendMessage = async (message) => {
      const answer = await send(message);
      if (message?.type === messageType && !window.__heldResponse) {
        window.__heldResponse = answer;
        await new Promise((resolve) => {
          window.__releaseHeldResponse = resolve;
        });
      }
      return answer;
    };
  }, type);
}

async function releaseHeldResponse(page) {
  await page.waitForFunction(() => typeof window.__releaseHeldResponse === "function");
  await page.evaluate(() => window.__releaseHeldResponse());
  await settleThresholdWrites(page);
}

// A reply that left the background before an import must not roll the popup
// back to the settings it carries, whichever path receives it.
async function lateCommitSuccess(browser, origin, platform) {
  const savedPage = await openThresholdPopup(browser, origin, platform);
  const savedInput = savedPage.locator("#root").locator("#globalThresholdValue");
  await holdNextResponse(savedPage, "SURFACED_SETTINGS_UPDATE");
  await typeThreshold(savedPage, savedInput, "12");
  await savedPage.keyboard.press("Enter");
  await savedPage.waitForFunction(() => window.__heldResponse?.ok === true);
  await settleThresholdWrites(savedPage);
  assert.equal((await thresholdSnapshot(savedPage)).storedThreshold, 12);
  await importInHarness(savedPage, importedSnapshot({ scrollNotifierThreshold: 30 }));
  await settleThresholdWrites(savedPage);
  assert.equal((await thresholdSnapshot(savedPage)).global, "30");
  await releaseHeldResponse(savedPage);
  let state = await thresholdSnapshot(savedPage);
  assert.deepEqual(
    [state.global, state.storedThreshold, state.statusVisible],
    ["30", 30, false],
    `${platform}: a late success reply from before the import changes nothing`
  );
  await savedInput.locator("../..").locator('[data-direction="increment"]').click();
  await settleThresholdWrites(savedPage);
  state = await thresholdSnapshot(savedPage);
  assert.deepEqual([state.storedThreshold, state.writtenThresholds], [30.5, [12, 30, 30.5]], `${platform}: + steps from the import`);
  await savedPage.close();
}

async function lateSupersededCommit(browser, origin, platform) {
  const supersededPage = await openThresholdPopup(browser, origin, platform);
  const supersededInput = supersededPage.locator("#root").locator("#globalThresholdValue");
  await importInHarness(supersededPage, importedSnapshot(), { broadcast: false });
  await holdNextResponse(supersededPage, "SURFACED_SETTINGS_UPDATE");
  await typeThreshold(supersededPage, supersededInput, "12");
  await supersededPage.keyboard.press("Enter");
  await supersededPage.waitForFunction(() => window.__heldResponse?.superseded === true);
  await importInHarness(supersededPage, importedSnapshot({ scrollNotifierThreshold: 30 }));
  await settleThresholdWrites(supersededPage);
  assert.equal((await thresholdSnapshot(supersededPage)).global, "30");
  await typeThreshold(supersededPage, supersededInput, "31");
  await releaseHeldResponse(supersededPage);
  assert.equal((await thresholdSnapshot(supersededPage)).global, "31", `${platform}: an older rejection keeps the newer draft`);
  await supersededPage.keyboard.press("Enter");
  await settleThresholdWrites(supersededPage);
  const state = await thresholdSnapshot(supersededPage);
  assert.deepEqual([state.storedThreshold, state.writtenThresholds], [31, [20.5, 30, 31]], `${platform}: the newer draft saves`);
  await supersededPage.close();
}

async function lateExportRead(browser, origin, platform) {
  const exportPage = await openThresholdPopup(browser, origin, platform);
  await holdNextResponse(exportPage, "SURFACED_SETTINGS_GET");
  await exportPage.evaluate(() => document.getElementById("root").shadowRoot.querySelector("#settingsExport").click());
  await exportPage.waitForFunction(() => window.__heldResponse !== null);
  await importInHarness(exportPage, importedSnapshot({ scrollNotifierThreshold: 30 }));
  await settleThresholdWrites(exportPage);
  const download = exportPage.waitForEvent("download");
  await releaseHeldResponse(exportPage);
  await download;
  assert.equal((await thresholdSnapshot(exportPage)).global, "30", `${platform}: a late export read does not roll the popup back`);
  await exportPage.close();
}

async function lateRetryReply(browser, origin, platform) {
  const retryPage = await openThresholdPopup(browser, origin, platform, { storageSetFailures: "1" });
  await typeThreshold(retryPage, retryPage.locator("#root").locator("#globalThresholdValue"), "11");
  await retryPage.keyboard.press("Enter");
  await retryPage.waitForFunction(() => (
    document.getElementById("root").shadowRoot.querySelector(".storage-state").dataset.phase === "error"
  ));
  await holdNextResponse(retryPage, "SURFACED_SETTINGS_RETRY");
  await retryPage.keyboard.press("Enter");
  await retryPage.waitForFunction(() => window.__heldResponse !== null);
  await importInHarness(retryPage, importedSnapshot({ scrollNotifierThreshold: 30 }));
  await settleThresholdWrites(retryPage);
  await releaseHeldResponse(retryPage);
  const state = await thresholdSnapshot(retryPage);
  assert.deepEqual(
    [state.global, state.storedThreshold, await retryPage.evaluate(() => (
      document.getElementById("root").shadowRoot.querySelector(".storage-state").hidden
    ))],
    ["30", 30, true],
    `${platform}: a late retry reply leaves the import shown and the error closed`
  );
  await retryPage.close();
}

// The popup's first read is answered only after an import's broadcast.
async function lateFirstRead(browser, origin, platform) {
  const loadPage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await loadPage.addInitScript(() => {
    let api;
    Object.defineProperty(window, "browser", {
      configurable: true,
      get: () => api,
      set(value) {
        api = value;
        const send = value.runtime.sendMessage.bind(value.runtime);
        value.runtime.sendMessage = async (message) => {
          const answer = await send(message);
          if (message?.type === "SURFACED_SETTINGS_GET" && !window.__heldLoad) {
            window.__heldLoad = answer;
            await new Promise((resolve) => {
              window.__releaseLoad = resolve;
            });
          }
          return answer;
        };
      },
    });
  });
  await loadPage.goto(`${origin}/tools/capture/popup-harness.html?platform=${platform}&tab=https://current.example/article`, {
    waitUntil: "networkidle",
  });
  await waitForReady(loadPage);
  await loadPage.waitForFunction(() => window.__heldLoad !== undefined);
  await importInHarness(loadPage, importedSnapshot({ scrollNotifierThreshold: 30 }));
  await loadPage.waitForTimeout(60);
  await loadPage.evaluate(() => window.__releaseLoad());
  await loadPage.waitForFunction(() => document.getElementById("root").shadowRoot.querySelector(".storage-state").hidden);
  assert.equal(await loadPage.evaluate(() => (
    document.getElementById("root").shadowRoot.querySelector("#globalThresholdValue").value
  )), "30", `${platform}: a first read answered after an import does not replace it`);
  await loadPage.close();
}

const LATE_RESPONSE_SCENARIOS = [lateCommitSuccess, lateSupersededCommit, lateExportRead, lateRetryReply, lateFirstRead];

async function testLateSettingsResponses(browser, origin) {
  for (const platform of ["desktop", "android"]) {
    for (const scenario of LATE_RESPONSE_SCENARIOS) {
      await scenario(browser, origin, platform);
    }
  }
}

// A removal confirmation opened before an import cannot remove what the import
// brought, and a removal started afterwards still works.
async function testStaleSiteRemoval(browser, origin) {
  for (const platform of ["desktop", "android"]) {
    const page = await openThresholdPopup(browser, origin, platform);
    const root = page.locator("#root");
    await root.locator("[aria-controls='siteSettingsManager']").click();
    await root.locator("[data-hostname='precise.example'] [data-manager-action='remove-site']").click();
    await importInHarness(page, importedSnapshot({
      scrollNotifierSiteOverrides: { "precise.example": 18 },
      scrollNotifierDisabledDomains: ["precise.example"],
    }), { broadcast: false });
    await root.locator("[data-hostname='precise.example'] [data-manager-action='confirm']").click();
    await settleThresholdWrites(page);

    let state = await thresholdSnapshot(page);
    assert.deepEqual(
      [state.overrides, state.disabledDomains, state.writes],
      [{ "precise.example": 18 }, ["precise.example"], 1],
      `${platform}: the stale removal writes nothing`
    );
    assert.deepEqual([
      await managerRowText(page, "precise.example", ".site-manager__threshold"),
      await managerRowText(page, "precise.example", ".site-manager__state"),
      (await thresholdSnapshot(page)).global,
    ], ["Custom threshold · 18 screens", "Disabled", "20.5"], `${platform}: the popup shows the import`);
    assert.equal(await page.evaluate(() => {
      const shadowRoot = document.getElementById("root").shadowRoot;
      return shadowRoot.querySelector("#siteSettingsManager").contains(shadowRoot.activeElement);
    }), true, `${platform}: focus stays in the open manager`);

    await root.locator("[data-hostname='precise.example'] [data-manager-action='remove-site']").click();
    await root.locator("[data-hostname='precise.example'] [data-manager-action='confirm']").click();
    await settleThresholdWrites(page);
    state = await thresholdSnapshot(page);
    assert.deepEqual(
      [state.overrides, state.disabledDomains, state.writes],
      [{}, [], 2],
      `${platform}: a removal started after the import works`
    );
    await page.close();
  }
}

// A slow write's confirmation must release only the value it confirmed, never
// a newer commit that happens to show the same number.
async function storagePanelSnapshot(page) {
  return page.evaluate(() => {
    const root = document.getElementById("root").shadowRoot;
    const panel = root.querySelector(".storage-state");
    const message = root.querySelector(".storage-state__message").textContent;
    return {
      phase: panel.hidden ? "ready" : panel.dataset.phase,
      message: panel.hidden ? "" : [
        "storageChangeNotSaved",
        "storageWriteError",
        "storageReadError",
      ].find((key) => browser.i18n.getMessage(key) === message) || message,
      generation: window.__SURFACED_CAPTURE__.settingsStore.generation,
    };
  });
}

async function waitForStoragePanel(page, phase) {
  await page.waitForFunction((expected) => {
    const panel = document.getElementById("root").shadowRoot.querySelector(".storage-state");
    return expected === "ready" ? panel.hidden : !panel.hidden && panel.dataset.phase === expected;
  }, phase);
}

// The import generation lives in storage.session apart from the session pause.
// When it cannot be read, a threshold edit cannot be checked against imports:
// the popup must say the change was not saved, never quietly show the old
// value, and never offer a write retry that saves the old value as "Saved".
async function testThresholdGenerationReadFailures(browser, origin) {
  const log = [];
  const record = async (page, scenario, step) => {
    const entry = { scenario, step, ...(await storagePanelSnapshot(page)), ...(await thresholdSnapshot(page)) };
    log.push(entry);
    return entry;
  };
  const retry = async (page, phase) => {
    await page.locator("#root").locator(".storage-state__retry").focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => {
      const panel = document.getElementById("root").shadowRoot.querySelector(".storage-state");
      return panel.dataset.phase !== "loading";
    });
    await waitForStoragePanel(page, phase);
    await settleThresholdWrites(page);
  };
  const saved = "Zapisano ✓";

  for (const platform of ["desktop", "android"]) {
    const tag = (scenario) => `${platform} ${scenario}`;

    // One failed storage.local write: Retry writes the accepted 12.
    let page = await openThresholdPopup(browser, origin, platform, { locale: "pl", storageSetFailures: "1" });
    let input = page.locator("#root").locator("#globalThresholdValue");
    await typeThreshold(page, input, "12");
    await page.keyboard.press("Tab");
    await waitForStoragePanel(page, "error");
    let state = await record(page, tag("local-write"), "after Tab");
    assert.equal(state.message, "storageWriteError", `${platform}: a failed write offers to write again`);
    await retry(page, "ready");
    state = await record(page, tag("local-write"), "after Try again");
    assert.deepEqual(
      [state.storedThreshold, state.global, state.statusVisible && state.status],
      [12, "12", saved],
      `${platform}: Try again saves the accepted 12`
    );
    await page.close();

    // One failed counter read as the popup opens.
    page = await openThresholdPopup(browser, origin, platform, { locale: "pl", generationGetFailures: "1" });
    input = page.locator("#root").locator("#globalThresholdValue");
    await typeThreshold(page, input, "12");
    assert.match((await popupFocus(page)).className, /storage-state__retry/, `${platform}: the refusal moves focus to Try again`);
    await page.keyboard.press("Tab");
    await settleThresholdWrites(page);
    state = await record(page, tag("single-read"), "after typing 12 and Tab");
    assert.ok(
      state.storedThreshold === 12 || (state.phase === "error" && state.message === "storageChangeNotSaved"),
      `${platform}: the edit is saved or the popup says it was not, never silently back to 7: ${JSON.stringify(state)}`
    );
    assert.deepEqual(
      [state.phase, state.message, state.global, state.writes, state.pendingDrafts, state.openPorts],
      ["error", "storageChangeNotSaved", "7", 0, 0, 0],
      `${platform}: the first keystroke without a generation is refused openly`
    );
    await retry(page, "ready");
    state = await record(page, tag("single-read"), "after Try again");
    assert.deepEqual(
      [state.global, state.writes, state.statusVisible, state.generation, state.focus],
      ["7", 0, false, 0, "enabled"],
      `${platform}: Try again only reads, reports no save, and learns the generation`
    );
    await typeThreshold(page, input, "12");
    await page.keyboard.press("Tab");
    await settleThresholdWrites(page);
    state = await record(page, tag("single-read"), "after entering 12 again");
    assert.deepEqual(
      [state.storedThreshold, state.writtenThresholds, state.status],
      [12, [12], saved],
      `${platform}: the edit made again is saved`
    );
    await page.close();

    // Failed counter reads on opening and on the first Try again.
    page = await openThresholdPopup(browser, origin, platform, { locale: "pl", generationGetFailures: "2" });
    input = page.locator("#root").locator("#globalThresholdValue");
    await typeThreshold(page, input, "12");
    await page.keyboard.press("Tab");
    await settleThresholdWrites(page);
    state = await record(page, tag("two-reads"), "after typing 12 and Tab");
    assert.deepEqual([state.phase, state.message, state.writes], ["error", "storageChangeNotSaved", 0]);
    await retry(page, "ready");
    state = await record(page, tag("two-reads"), "after a Try again whose read fails");
    assert.deepEqual(
      [state.global, state.writes, state.statusVisible, state.generation],
      ["7", 0, false, null],
      `${platform}: other settings stay usable while the generation is unknown`
    );
    await typeThreshold(page, input, "12");
    await settleThresholdWrites(page);
    state = await record(page, tag("two-reads"), "after typing again");
    assert.deepEqual([state.phase, state.message, state.writes], ["error", "storageChangeNotSaved", 0]);
    await retry(page, "ready");
    await typeThreshold(page, input, "12");
    await page.keyboard.press("Tab");
    await settleThresholdWrites(page);
    state = await record(page, tag("two-reads"), "after recovery and entering 12");
    assert.deepEqual(
      [state.storedThreshold, state.writtenThresholds, state.status, state.generation],
      [12, [12], saved, 0],
      `${platform}: after recovery, 12 is saved and nothing else was ever written`
    );
    await page.close();

    // The site's own threshold and turning it off, without a generation.
    page = await openThresholdPopup(browser, origin, platform, {
      locale: "pl",
      generationGetFailures: "2",
      siteOverrides: "current.example:9",
    });
    const siteInput = page.locator("#root").locator("#siteThresholdValue");
    await typeThreshold(page, siteInput, "12");
    await settleThresholdWrites(page);
    state = await record(page, tag("site"), "after typing in the site field");
    assert.deepEqual([state.phase, state.message, state.site, state.writes], ["error", "storageChangeNotSaved", "9", 0]);
    await retry(page, "ready");
    await page.locator("#root").locator("#siteOverrideEnabled").focus();
    await page.keyboard.press("Space");
    await waitForStoragePanel(page, "error");
    await settleThresholdWrites(page);
    state = await record(page, tag("site"), "after turning the site value off");
    assert.deepEqual(
      [state.message, state.storedOverride, state.writes],
      ["storageChangeNotSaved", 9, 0],
      `${platform}: turning the custom value off is refused openly too`
    );
    await retry(page, "ready");
    assert.equal(await page.locator("#root").locator("#siteOverrideEnabled").isChecked(), true);
    await typeThreshold(page, siteInput, "12");
    await page.keyboard.press("Enter");
    await settleThresholdWrites(page);
    state = await record(page, tag("site"), "after recovery and entering 12");
    assert.deepEqual([state.storedOverride, state.writes, state.status], [12, 1, saved]);
    await page.close();

    // Closing the popup without leaving the field.
    page = await openThresholdPopup(browser, origin, platform, { locale: "pl", generationGetFailures: "1" });
    await typeThreshold(page, page.locator("#root").locator("#globalThresholdValue"), "12");
    await closeHarnessPopup(page);
    state = await record(page, tag("close"), "after closing");
    assert.deepEqual(
      [state.message, state.storedThreshold, state.writes, state.pendingDrafts],
      ["storageChangeNotSaved", 7, 0, 0],
      `${platform}: the user was told before closing, and nothing is committed`
    );
    await page.close();

    // The counter becomes unreadable after the popup opened: the background
    // restarts and its reads fail on its first load, on the commit, and, in
    // the second run, on the first Try again.
    for (const failures of [2, 3]) {
      const scenario = tag(`restart-${failures}`);
      page = await openThresholdPopup(browser, origin, platform, { locale: "pl" });
      input = page.locator("#root").locator("#globalThresholdValue");
      await page.evaluate((count) => {
        window.__SURFACED_CAPTURE__.generationFailureState.get = count;
        window.__SURFACED_CAPTURE__.restartBackground();
      }, failures);
      await typeThreshold(page, input, "12");
      await page.keyboard.press("Tab");
      await waitForStoragePanel(page, "error");
      await settleThresholdWrites(page);
      state = await record(page, scenario, "after typing 12 and Tab");
      assert.deepEqual(
        [state.message, state.storedThreshold, state.writes, state.pendingDrafts],
        ["storageChangeNotSaved", 7, 0, 0],
        `${platform}: an edit the background refuses is reported as not saved`
      );
      if (failures === 3) {
        await retry(page, "error");
        state = await record(page, scenario, "after a Try again whose read fails");
        assert.deepEqual(
          [state.message, state.writes, state.statusVisible],
          ["storageChangeNotSaved", 0, false],
          `${platform}: settings of unknown generation are not shown over the popup's own`
        );
      }
      await retry(page, "ready");
      state = await record(page, scenario, "after Try again");
      assert.deepEqual(
        [state.global, state.writes, state.statusVisible, state.generation],
        ["7", 0, false, 0],
        `${platform}: the stored 7 is shown without a save report`
      );
      await typeThreshold(page, input, "12");
      await page.keyboard.press("Tab");
      await settleThresholdWrites(page);
      state = await record(page, scenario, "after entering 12 again");
      assert.deepEqual([state.storedThreshold, state.writtenThresholds, state.status], [12, [12], saved]);
      await page.close();
    }
  }

  for (const entry of log) {
    console.log(`  generation read: ${entry.scenario} | ${entry.step} | ${JSON.stringify({
      panel: entry.phase,
      message: entry.message || null,
      field: entry.global,
      site: entry.site,
      stored: entry.storedThreshold,
      storedSite: entry.storedOverride,
      writes: entry.writtenThresholds,
      status: entry.statusVisible ? entry.status : null,
      generation: entry.generation,
    })}`);
  }
}

async function testThresholdCommitAcknowledgement(browser, origin) {
  for (const platform of ["desktop", "android"]) {
    const page = await openThresholdPopup(browser, origin, platform);
    const globalInput = page.locator("#root").locator("#globalThresholdValue");
    const control = globalInput.locator("../..");
    await page.evaluate(() => {
      window.__holdThresholdWrites = true;
    });
    await typeThreshold(page, globalInput, "12");
    await page.keyboard.press("Enter");
    await control.locator('[data-direction="increment"]').click();
    await control.locator('[data-direction="decrement"]').click();
    await page.waitForTimeout(60);
    const clearsBefore = await page.evaluate(() => (
      window.__SURFACED_CAPTURE__.draftPortMessages.filter((message) => message.value === null).length
    ));

    // Confirm only the first 12; the last commit, also 12, is still unconfirmed.
    await page.evaluate(() => window.__releaseThresholdWrite());
    await page.waitForTimeout(60);
    assert.equal(await page.evaluate(() => (
      window.__SURFACED_CAPTURE__.draftPortMessages.filter((message) => message.value === null).length
    )), clearsBefore, `${platform}: the first confirmation keeps the newer 12 mirrored`);

    await page.evaluate(() => {
      window.__holdThresholdWrites = false;
      while (window.__heldThresholdWrites.length > 0) {
        window.__releaseThresholdWrite();
      }
    });
    await page.waitForFunction(() => window.__thresholdWrites.length === 3);
    await settleThresholdWrites(page);
    const state = await thresholdSnapshot(page);
    assert.deepEqual(
      [state.storedThreshold, state.writtenThresholds, state.openPorts],
      [12, [12, 12.5, 12], 0],
      `${platform}: each commit writes once and the mirror clears after the last confirmation`
    );
    await page.close();
  }
}

// ── Site manager rendering ─────────────────────────────────────────────────

// Counts site-manager rows and empty states as the popup creates them and as
// they enter its shadow tree, besides those in the list now. A final count
// alone cannot tell a list built once from one built twice and kept once.
async function installManagerRowProbe(page) {
  await page.addInitScript(() => {
    const created = [];
    const inserted = { rows: 0, empty: 0 };
    const observers = [];
    const createElement = Document.prototype.createElement;
    Document.prototype.createElement = function createElementWithProbe(...args) {
      const element = createElement.apply(this, args);
      if (element.localName === "article" || element.localName === "div") {
        created.push(element);
      }
      return element;
    };
    const countInserted = (records) => records.forEach((record) => record.addedNodes.forEach((node) => {
      if (node.classList?.contains("site-manager__item")) inserted.rows += 1;
      if (node.classList?.contains("site-manager__empty")) inserted.empty += 1;
    }));
    const attachShadow = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function attachShadowWithProbe(init) {
      const root = attachShadow.call(this, init);
      const observer = new MutationObserver(countInserted);
      observer.observe(root, { childList: true, subtree: true });
      observers.push(observer);
      return root;
    };
    Object.defineProperty(window, "__managerProbe", {
      value: {
        // Returns the counts since the previous call and starts again.
        take() {
          observers.forEach((observer) => countInserted(observer.takeRecords()));
          const list = document.getElementById("root").shadowRoot.querySelector(".site-manager__list");
          const result = {
            createdRows: created.filter((element) => element.classList.contains("site-manager__item")).length,
            createdEmpty: created.filter((element) => element.classList.contains("site-manager__empty")).length,
            insertedRows: inserted.rows,
            insertedEmpty: inserted.empty,
            rows: list.querySelectorAll(".site-manager__item").length,
            empty: list.querySelectorAll(".site-manager__empty").length,
          };
          created.length = 0;
          inserted.rows = 0;
          inserted.empty = 0;
          return result;
        },
      },
    });
  });
}

const NO_MANAGER_ROWS = Object.freeze({
  createdRows: 0,
  createdEmpty: 0,
  insertedRows: 0,
  insertedEmpty: 0,
  rows: 0,
  empty: 0,
});

async function takeManagerRows(page) {
  return page.evaluate(() => window.__managerProbe.take());
}

function syntheticHostnames(count) {
  return Array.from({ length: count }, (_, index) => `s${index}.test`);
}

// Thirteen saved sites: disabled ones, custom values, and both at once.
const MANAGER_SITES = Object.freeze({
  disabledDomains: [...syntheticHostnames(10), "both.example"].join(","),
  siteOverrides: "both.example:5.5;tiny.example:0.004;precise.example:7.999;s3.test:12",
});

// The rows the manager should show for stored settings: every disabled site
// and every custom threshold, once each, in hostname order.
function expectedManagerRows(settings) {
  const disabled = new Set(settings.scrollNotifierDisabledDomains);
  const overrides = settings.scrollNotifierSiteOverrides;
  return [...new Set([...disabled, ...Object.keys(overrides)])]
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
    .map((hostname) => {
      const custom = Object.hasOwn(overrides, hostname);
      const value = custom ? overrides[hostname] : settings.scrollNotifierThreshold;
      return {
        hostname,
        state: disabled.has(hostname) ? "Disabled" : "Enabled",
        checked: !disabled.has(hostname),
        label: `Enabled on ${hostname}`,
        threshold: `${custom ? "Custom" : "Global"} threshold · ${value} screen${value === 1 ? "" : "s"}`,
      };
    });
}

async function renderedManagerRows(page) {
  return page.evaluate(() => Array.from(
    document.getElementById("root").shadowRoot.querySelectorAll(".site-manager__item"),
    (item) => {
      const toggle = item.querySelector("[data-manager-action='toggle-enabled']");
      return {
        hostname: item.dataset.hostname,
        state: item.querySelector(".site-manager__state").textContent,
        checked: toggle.checked,
        label: toggle.getAttribute("aria-label"),
        threshold: item.querySelector(".site-manager__threshold").textContent,
      };
    }
  ));
}

async function storedSettings(page) {
  return page.evaluate(() => window.__SURFACED_CAPTURE__.settingsStore.getState());
}

async function managerShell(page) {
  return page.evaluate(() => {
    const root = document.getElementById("root").shadowRoot;
    const button = root.querySelector("[aria-controls='siteSettingsManager']");
    const region = root.getElementById("siteSettingsManager");
    return {
      buttonText: button.textContent,
      expanded: button.getAttribute("aria-expanded"),
      hidden: region.hidden,
      role: region.getAttribute("role"),
      labelledBy: region.getAttribute("aria-labelledby"),
    };
  });
}

function managerControl(page, hostname, action) {
  return page.locator("#root").locator(`[data-hostname='${hostname}'] [data-manager-action='${action}']`);
}

function manageSitesButton(page) {
  return page.locator("#root").locator("[aria-controls='siteSettingsManager']");
}

function managerCloseButton(page) {
  return page.locator("#root").locator("#siteSettingsManager .icon-button");
}

function thresholdStepper(page, inputId, direction) {
  return page.locator("#root").locator(`#${inputId}`).locator("../..").locator(`[data-direction='${direction}']`);
}

async function waitForStoragePhase(page, phase) {
  await page.waitForFunction((expected) => {
    const state = document.getElementById("root").shadowRoot.querySelector(".storage-state");
    return expected === "ready" ? state.hidden : state.dataset.phase === expected;
  }, phase);
}

async function waitForSessionState(page, state) {
  await page.waitForFunction((expected) => (
    document.getElementById("root").shadowRoot.querySelector(".session-section").dataset.state === expected
  ), state);
}

// The list's scroll offset and whether the focused list control is inside
// the list's visible box. Firefox may leave a focused control 1px short of it.
async function managerListPlace(page) {
  return page.evaluate(() => {
    const root = document.getElementById("root").shadowRoot;
    const list = root.querySelector(".site-manager__list");
    const active = root.activeElement;
    const box = list.getBoundingClientRect();
    const rect = active && list.contains(active) ? active.getBoundingClientRect() : null;
    return {
      scrollTop: list.scrollTop,
      focusVisible: Boolean(rect) && rect.top >= box.top - 2 && rect.bottom <= box.bottom + 2,
    };
  });
}

// Opening the popup and changing settings outside the manager build nothing in
// it while it is closed: no rows, no empty state, and no row listeners. The
// current-site section keeps working from the settings alone.
async function closedManagerBuildsNothing(browser, origin, platform) {
  const page = await openThresholdPopup(browser, origin, platform, MANAGER_SITES, { probe: true });
  try {
    const root = page.locator("#root");
    const unbuilt = async (label) => assert.deepEqual(
      await takeManagerRows(page),
      NO_MANAGER_ROWS,
      `${platform}: ${label} builds no manager rows while it is closed`
    );
    await unbuilt("opening the popup");
    assert.deepEqual(await managerShell(page), {
      buttonText: "Manage site settings",
      expanded: "false",
      hidden: true,
      role: "region",
      labelledBy: "siteSettingsManagerTitle",
    }, `${platform}: the closed manager keeps its button and region`);

    const globalInput = root.locator("#globalThresholdValue");
    await typeThreshold(page, globalInput, "12");
    await unbuilt("typing a threshold");
    await page.keyboard.press("Enter");
    await settleThresholdWrites(page);
    await unbuilt("Enter in the threshold field");
    await typeThreshold(page, globalInput, "13");
    await page.keyboard.press("Tab");
    await settleThresholdWrites(page);
    await unbuilt("leaving a changed threshold field");
    await thresholdStepper(page, "globalThresholdValue", "increment").click();
    await thresholdStepper(page, "globalThresholdValue", "decrement").click();
    await settleThresholdWrites(page);
    await unbuilt("the global steppers");
    assert.equal((await thresholdSnapshot(page)).storedThreshold, 13);

    await root.locator("#siteEnabled").click();
    await settleThresholdWrites(page);
    let state = await thresholdSnapshot(page);
    assert.ok(state.disabledDomains.includes("current.example"), `${platform}: the site switch turns the site off`);
    assert.deepEqual(await siteControlsSnapshot(page), {
      global: "13", overrideChecked: false, sitePanelHidden: true, site: "13",
    }, `${platform}: a site without a custom value shows the global threshold`);
    await root.locator("#siteEnabled").click();
    await root.locator("#siteOverrideEnabled").click();
    await settleThresholdWrites(page);
    state = await thresholdSnapshot(page);
    assert.deepEqual([state.disabledDomains.includes("current.example"), state.storedOverride], [false, 13]);

    const siteInput = root.locator("#siteThresholdValue");
    await typeThreshold(page, siteInput, "0.004");
    await page.keyboard.press("Enter");
    await settleThresholdWrites(page);
    assert.deepEqual(
      [(await thresholdSnapshot(page)).storedOverride, (await siteControlsSnapshot(page)).site],
      [0.004, "0.004"],
      `${platform}: a tiny custom value is kept exactly`
    );
    await thresholdStepper(page, "siteThresholdValue", "increment").click();
    await settleThresholdWrites(page);
    assert.equal((await thresholdSnapshot(page)).storedOverride, 0.504, `${platform}: the site stepper adds exactly`);

    await root.locator("#siteEnabled").click();
    await settleThresholdWrites(page);
    state = await thresholdSnapshot(page);
    assert.deepEqual(
      [state.disabledDomains.includes("current.example"), state.storedOverride, await siteControlsSnapshot(page)],
      [true, 0.504, { global: "13", overrideChecked: true, sitePanelHidden: false, site: "0.504" }],
      `${platform}: a disabled site keeps and shows its custom value`
    );
    await root.locator("#siteEnabled").click();
    await settleThresholdWrites(page);
    state = await thresholdSnapshot(page);
    assert.deepEqual(
      [state.disabledDomains.includes("current.example"), state.storedOverride],
      [false, 0.504],
      `${platform}: turning the site back on keeps its custom value`
    );
    await typeThreshold(page, siteInput, "5.75");
    await page.keyboard.press("Tab");
    await settleThresholdWrites(page);
    assert.equal((await thresholdSnapshot(page)).storedOverride, 5.75);
    await root.locator("#siteOverrideEnabled").click();
    await settleThresholdWrites(page);
    assert.deepEqual(
      [(await thresholdSnapshot(page)).storedOverride, await siteControlsSnapshot(page)],
      [null, { global: "13", overrideChecked: false, sitePanelHidden: true, site: "13" }],
      `${platform}: without a custom value the site follows the global threshold again`
    );
    await unbuilt("current-site changes");

    await changeReminderText(page, "Changed while the manager is closed");
    await root.locator("#enabled").click();
    await root.locator("#enabled").click();
    await settleThresholdWrites(page);
    assert.equal((await storedSettings(page)).scrollNotifierEnabled, true);
    await root.locator(".pause-action").click();
    await waitForSessionState(page, "paused");
    await root.locator(".session-action").click();
    await waitForSessionState(page, "active");
    await unbuilt("reminder text, the global switch, and the session pause");
  } finally {
    await page.close();
  }
}

// Without saved sites, the empty state exists only while the manager is open,
// and changes made elsewhere never move focus into it.
async function managerEmptyState(browser, origin, platform) {
  const page = await openThresholdPopup(browser, origin, platform, { siteOverrides: "" }, { probe: true });
  try {
    const root = page.locator("#root");
    assert.deepEqual(await takeManagerRows(page), NO_MANAGER_ROWS, `${platform}: no hidden empty state on load`);
    await manageSitesButton(page).click();
    assert.deepEqual(
      await takeManagerRows(page),
      { ...NO_MANAGER_ROWS, createdEmpty: 1, insertedEmpty: 1, empty: 1 },
      `${platform}: opening builds one empty state`
    );
    assert.match((await popupFocus(page)).className, /icon-button/, `${platform}: opening focuses Close`);

    await typeThreshold(page, root.locator("#globalThresholdValue"), "12");
    await page.keyboard.press("Enter");
    await settleThresholdWrites(page);
    assert.equal((await popupFocus(page)).id, "globalThresholdValue", `${platform}: a threshold commit keeps focus in its field`);
    assert.deepEqual(
      await takeManagerRows(page),
      { ...NO_MANAGER_ROWS, empty: 1 },
      `${platform}: a threshold commit leaves the empty state alone`
    );

    await root.locator("#siteOverrideEnabled").click();
    await settleThresholdWrites(page);
    assert.deepEqual(
      await takeManagerRows(page),
      { ...NO_MANAGER_ROWS, createdRows: 1, insertedRows: 1, rows: 1 },
      `${platform}: a new custom value adds only its row`
    );
    assert.deepEqual(await renderedManagerRows(page), expectedManagerRows(await storedSettings(page)));
    assert.equal((await popupFocus(page)).id, "siteOverrideEnabled");

    await root.locator("#siteOverrideEnabled").click();
    await settleThresholdWrites(page);
    assert.deepEqual(
      await takeManagerRows(page),
      { ...NO_MANAGER_ROWS, createdEmpty: 1, insertedEmpty: 1, empty: 1 },
      `${platform}: removing the only custom value shows the empty state again`
    );
    assert.equal((await popupFocus(page)).id, "siteOverrideEnabled", `${platform}: the empty state does not take focus from the switch`);

    await root.locator("#siteEnabled").click();
    await settleThresholdWrites(page);
    assert.deepEqual(await renderedManagerRows(page), expectedManagerRows(await storedSettings(page)));
    await managerControl(page, "current.example", "remove-site").click();
    await managerControl(page, "current.example", "confirm").click();
    await settleThresholdWrites(page);
    assert.match((await popupFocus(page)).className, /site-manager__empty/, `${platform}: removing the last site focuses the empty state`);
    assert.equal(await page.evaluate(() => getComputedStyle(
      document.getElementById("root").shadowRoot.querySelector(".site-manager__empty")
    ).outlineStyle), "solid", `${platform}: the focused empty state shows focus`);
    await takeManagerRows(page);
    await page.keyboard.press("Escape");
    assert.equal((await popupFocus(page)).controls, "siteSettingsManager");
    assert.deepEqual(await takeManagerRows(page), NO_MANAGER_ROWS, `${platform}: closing removes the empty state`);
  } finally {
    await page.close();
  }
}

// Imports and storage recovery update the settings model, not a hidden list;
// the manager then opens with what they brought.
async function closedManagerImportsAndRecovery(browser, origin, platform) {
  const page = await openThresholdPopup(browser, origin, platform, MANAGER_SITES, { probe: true });
  try {
    const root = page.locator("#root");
    await takeManagerRows(page);
    const imported = {
      scrollNotifierThreshold: 9.5,
      scrollNotifierText: "Imported with the manager closed",
      scrollNotifierEnabled: true,
      scrollNotifierDisabledDomains: ["current.example", "s1.test"],
      scrollNotifierSiteOverrides: { "current.example": 3.25, "s2.test": 0.004 },
    };
    assert.equal(await importInHarness(page, imported), true);
    await settleThresholdWrites(page);
    assert.deepEqual(await siteControlsSnapshot(page), {
      global: "9.5", overrideChecked: true, sitePanelHidden: false, site: "3.25",
    }, `${platform}: the popup shows the import`);
    assert.equal(await root.locator("#siteEnabled").isChecked(), false);
    assert.deepEqual(await takeManagerRows(page), NO_MANAGER_ROWS, `${platform}: an import the popup hears builds no rows`);

    await importInHarness(page, { ...imported, scrollNotifierThreshold: 11 }, { broadcast: false });
    await changeReminderText(page, "Changed after a missed import");
    assert.equal((await siteControlsSnapshot(page)).global, "11", `${platform}: a reply reveals the missed import`);
    assert.deepEqual(await takeManagerRows(page), NO_MANAGER_ROWS, `${platform}: an import learned from a reply builds no rows`);

    await manageSitesButton(page).click();
    assert.deepEqual(
      await renderedManagerRows(page),
      expectedManagerRows(await storedSettings(page)),
      `${platform}: the manager opens with the imported sites`
    );
  } finally {
    await page.close();
  }

  for (const [failure, label] of [["storageSetFailures", "a failed write"], ["storageGetFailures", "a failed read"]]) {
    const failing = await openThresholdPopup(browser, origin, platform, { ...MANAGER_SITES, [failure]: "1" }, { probe: true });
    try {
      if (failure === "storageSetFailures") {
        await typeThreshold(failing, failing.locator("#root").locator("#globalThresholdValue"), "12");
        await failing.keyboard.press("Enter");
      }
      await waitForStoragePhase(failing, "error");
      await failing.locator("#root").locator(".storage-state__retry").click();
      await waitForStoragePhase(failing, "ready");
      await settleThresholdWrites(failing);
      assert.deepEqual(await takeManagerRows(failing), NO_MANAGER_ROWS, `${platform}: ${label} and Retry build no rows`);
      if (failure === "storageSetFailures") {
        assert.equal((await thresholdSnapshot(failing)).storedThreshold, 12);
      }
      await manageSitesButton(failing).click();
      assert.deepEqual(
        await renderedManagerRows(failing),
        expectedManagerRows(await storedSettings(failing)),
        `${platform}: after ${label}, the manager opens with the saved sites`
      );
    } finally {
      await failing.close();
    }
  }
}

// Each opening builds the list from the settings the popup holds then.
async function managerOpensWithCurrentSettings(browser, origin, platform) {
  const page = await openThresholdPopup(browser, origin, platform, MANAGER_SITES, { probe: true });
  try {
    const root = page.locator("#root");
    await takeManagerRows(page);
    let expected = expectedManagerRows(await storedSettings(page));
    assert.equal(expected.length, 13);
    await manageSitesButton(page).click();
    assert.deepEqual(
      await takeManagerRows(page),
      { ...NO_MANAGER_ROWS, createdRows: 13, insertedRows: 13, rows: 13 },
      `${platform}: opening builds each saved site once`
    );
    assert.deepEqual(await renderedManagerRows(page), expected, `${platform}: rows follow hostname order with their saved state`);
    assert.deepEqual(
      (await renderedManagerRows(page)).filter((row) => ["both.example", "tiny.example", "s3.test"].includes(row.hostname)),
      [
        { hostname: "both.example", state: "Disabled", checked: false, label: "Enabled on both.example", threshold: "Custom threshold · 5.5 screens" },
        { hostname: "s3.test", state: "Disabled", checked: false, label: "Enabled on s3.test", threshold: "Custom threshold · 12 screens" },
        { hostname: "tiny.example", state: "Enabled", checked: true, label: "Enabled on tiny.example", threshold: "Custom threshold · 0.004 screens" },
      ],
      `${platform}: a site both disabled and customized is one row with exact values`
    );
    assert.deepEqual(
      [(await managerShell(page)).expanded, (await managerShell(page)).hidden],
      ["true", false]
    );
    assert.match((await popupFocus(page)).className, /icon-button/, `${platform}: opening focuses Close`);
    await managerCloseButton(page).click();

    await thresholdStepper(page, "globalThresholdValue", "increment").click();
    await root.locator("#siteEnabled").click();
    await root.locator("#siteOverrideEnabled").click();
    await typeThreshold(page, root.locator("#siteThresholdValue"), "0.25");
    await page.keyboard.press("Enter");
    await settleThresholdWrites(page);
    await takeManagerRows(page);

    await manageSitesButton(page).focus();
    await page.keyboard.press("Enter");
    expected = expectedManagerRows(await storedSettings(page));
    assert.equal(expected.length, 14);
    assert.deepEqual(
      await takeManagerRows(page),
      { ...NO_MANAGER_ROWS, createdRows: 14, insertedRows: 14, rows: 14 },
      `${platform}: reopening builds the list once`
    );
    assert.deepEqual(await renderedManagerRows(page), expected, `${platform}: reopening shows settings changed while closed`);
    assert.deepEqual(
      (await renderedManagerRows(page)).filter((row) => ["current.example", "s0.test"].includes(row.hostname)),
      [
        { hostname: "current.example", state: "Disabled", checked: false, label: "Enabled on current.example", threshold: "Custom threshold · 0.25 screens" },
        { hostname: "s0.test", state: "Disabled", checked: false, label: "Enabled on s0.test", threshold: "Global threshold · 7.5 screens" },
      ]
    );
  } finally {
    await page.close();
  }
}

// Closing removes every row; reopening builds them again, once.
async function managerReleasesRowsWhenClosed(browser, origin, platform) {
  const page = await openThresholdPopup(browser, origin, platform, MANAGER_SITES, { probe: true });
  try {
    const opened = { ...NO_MANAGER_ROWS, createdRows: 13, insertedRows: 13, rows: 13 };
    await takeManagerRows(page);

    await manageSitesButton(page).click();
    assert.deepEqual(await takeManagerRows(page), opened);
    await managerCloseButton(page).click();
    assert.deepEqual(await takeManagerRows(page), NO_MANAGER_ROWS, `${platform}: Close removes every row`);
    assert.equal((await popupFocus(page)).controls, "siteSettingsManager", `${platform}: Close returns focus to the manager button`);
    assert.deepEqual(
      [(await managerShell(page)).expanded, (await managerShell(page)).hidden],
      ["false", true]
    );

    await manageSitesButton(page).click();
    await managerControl(page, "s4.test", "toggle-enabled").focus();
    assert.deepEqual(await takeManagerRows(page), opened);
    await page.keyboard.press("Escape");
    assert.deepEqual(await takeManagerRows(page), NO_MANAGER_ROWS, `${platform}: Escape removes every row`);
    assert.equal((await popupFocus(page)).controls, "siteSettingsManager", `${platform}: Escape returns focus to the manager button`);

    await manageSitesButton(page).click();
    await managerControl(page, "s1.test", "edit-threshold").click();
    await managerControl(page, "s1.test", "override-input").fill("3.25");
    const writes = (await thresholdSnapshot(page)).writes;
    await managerCloseButton(page).click();
    await settleThresholdWrites(page);
    assert.equal((await takeManagerRows(page)).rows, 0);
    await manageSitesButton(page).click();
    assert.equal(await page.locator("#root").locator(".site-manager__editor").count(), 0, `${platform}: reopening shows no editor`);
    assert.equal(await managerRowText(page, "s1.test", ".site-manager__threshold"), "Global threshold · 7 screens");
    assert.equal((await thresholdSnapshot(page)).writes, writes, `${platform}: closing discards the unsaved editor`);
    await page.keyboard.press("Escape");

    for (let cycle = 1; cycle <= 3; cycle += 1) {
      await takeManagerRows(page);
      await manageSitesButton(page).focus();
      await page.keyboard.press("Enter");
      assert.deepEqual(await takeManagerRows(page), opened, `${platform}: opening ${cycle} builds the list once`);
      await page.keyboard.press("Escape");
      assert.deepEqual(await takeManagerRows(page), NO_MANAGER_ROWS, `${platform}: closing ${cycle} removes every row`);
    }

    await manageSitesButton(page).click();
    const before = (await thresholdSnapshot(page)).writes;
    await managerControl(page, "precise.example", "toggle-enabled").click();
    await settleThresholdWrites(page);
    const after = await thresholdSnapshot(page);
    assert.equal(after.writes, before + 1, `${platform}: after repeated opening, one switch click writes once`);
    assert.ok(after.disabledDomains.includes("precise.example"));
    assert.equal(await managerRowText(page, "precise.example", ".site-manager__state"), "Disabled");
  } finally {
    await page.close();
  }
}

// Opening an editor or a confirmation, and changing one site, rebuild only
// the rows involved; the rest of the list, including an open editor, stays.
async function managerUpdatesOnlyAffectedRows(browser, origin, platform) {
  const page = await openThresholdPopup(browser, origin, platform, MANAGER_SITES, { probe: true });
  try {
    await manageSitesButton(page).click();
    await takeManagerRows(page);
    let total = 13;
    const rebuilt = async (rows, label) => assert.deepEqual(
      await takeManagerRows(page),
      { ...NO_MANAGER_ROWS, createdRows: rows, insertedRows: rows, rows: total },
      `${platform}: ${label}`
    );

    await managerControl(page, "s1.test", "edit-threshold").click();
    await rebuilt(1, "opening an editor rebuilds only its row");
    assert.deepEqual(await managerFocus(page), { hostname: "s1.test", action: "override-input" });
    assert.equal(await managerControl(page, "s1.test", "override-input").inputValue(), "7");
    await managerControl(page, "s1.test", "override-input").fill("3.75");

    await managerControl(page, "s2.test", "edit-threshold").click();
    await rebuilt(2, "moving the editor rebuilds the two rows involved");
    assert.equal(await managerActionCount(page, "s1.test", "override-input"), 0);
    assert.deepEqual(await managerFocus(page), { hostname: "s2.test", action: "override-input" });
    await managerControl(page, "s2.test", "cancel-edit").click();
    await rebuilt(1, "Cancel rebuilds only its row");
    assert.deepEqual(await managerFocus(page), { hostname: "s2.test", action: "edit-threshold" });

    await managerControl(page, "s3.test", "edit-threshold").click();
    await rebuilt(1, "opening another editor rebuilds only its row");
    const draftInput = managerControl(page, "s3.test", "override-input");
    assert.equal(await draftInput.inputValue(), "12");
    await draftInput.fill("9.5");
    await page.evaluate(() => {
      window.__managerDraftInput = document.getElementById("root").shadowRoot
        .querySelector("[data-hostname='s3.test'] [data-manager-action='override-input']");
    });
    const draftInputKept = () => page.evaluate(() => window.__managerDraftInput === document.getElementById("root")
      .shadowRoot.querySelector("[data-hostname='s3.test'] [data-manager-action='override-input']"));

    await managerControl(page, "s0.test", "toggle-enabled").click();
    await settleThresholdWrites(page);
    total -= 1;
    await rebuilt(0, "a site that leaves the list is only removed");
    assert.deepEqual(await managerFocus(page), { hostname: "s1.test", action: "toggle-enabled" }, `${platform}: focus moves to the next row`);
    assert.equal(await draftInputKept(), true, `${platform}: another row's switch leaves the open editor alone`);
    assert.equal(await draftInput.inputValue(), "9.5");

    await managerControl(page, "precise.example", "toggle-enabled").click();
    await settleThresholdWrites(page);
    await rebuilt(1, "a switch rebuilds only its row");
    assert.deepEqual(await managerFocus(page), { hostname: "precise.example", action: "toggle-enabled" });
    assert.equal(await managerRowText(page, "precise.example", ".site-manager__state"), "Disabled");
    assert.equal(await draftInputKept(), true);

    await thresholdStepper(page, "globalThresholdValue", "increment").click();
    await settleThresholdWrites(page);
    await rebuilt(0, "a global threshold change rebuilds no rows");
    assert.equal(await managerRowText(page, "s1.test", ".site-manager__threshold"), "Global threshold · 7.5 screens");
    assert.equal(await managerRowText(page, "s3.test", ".site-manager__threshold"), "Custom threshold · 12 screens");
    assert.equal(await draftInputKept(), true, `${platform}: a global threshold change leaves the open editor alone`);
    assert.equal(await draftInput.inputValue(), "9.5");

    await managerControl(page, "s3.test", "toggle-enabled").focus();
    await page.keyboard.press("Space");
    await settleThresholdWrites(page);
    await rebuilt(1, "switching the edited site rebuilds its row");
    assert.equal(await draftInput.inputValue(), "9.5", `${platform}: and keeps its unsaved value`);
    assert.deepEqual(await managerFocus(page), { hostname: "s3.test", action: "toggle-enabled" });

    await page.keyboard.press("Tab");
    assert.deepEqual(await managerFocus(page), { hostname: "s3.test", action: "override-input" });
    await page.keyboard.press("Enter");
    await settleThresholdWrites(page);
    await rebuilt(1, "Save rebuilds only its row");
    assert.equal(await managerRowText(page, "s3.test", ".site-manager__threshold"), "Custom threshold · 9.5 screens");
    assert.deepEqual(await managerFocus(page), { hostname: "s3.test", action: "edit-threshold" });
    assert.equal((await thresholdSnapshot(page)).overrides["s3.test"], 9.5);

    const writes = (await thresholdSnapshot(page)).writes;
    await managerControl(page, "s2.test", "remove-site").click();
    await rebuilt(1, "a removal confirmation rebuilds only its row");
    assert.deepEqual(await managerFocus(page), { hostname: "s2.test", action: "confirm" });
    await managerControl(page, "s2.test", "cancel-confirm").click();
    await rebuilt(1, "cancelling a confirmation rebuilds only its row");
    assert.deepEqual(await managerFocus(page), { hostname: "s2.test", action: "remove-site" });
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    await rebuilt(2, "a confirmation opened and cancelled with Escape");
    assert.deepEqual(await managerFocus(page), { hostname: "s2.test", action: "remove-site" });
    await settleThresholdWrites(page);
    assert.equal((await thresholdSnapshot(page)).writes, writes, `${platform}: cancelled removals write nothing`);

    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await settleThresholdWrites(page);
    total -= 1;
    await rebuilt(1, "a confirmed removal only removes its row");
    assert.deepEqual(await managerFocus(page), { hostname: "s3.test", action: "toggle-enabled" });

    await managerControl(page, "s3.test", "edit-threshold").click();
    await managerControl(page, "s3.test", "use-global").click();
    await settleThresholdWrites(page);
    total -= 1;
    await rebuilt(1, "Use global threshold on an enabled site removes its row");
    assert.deepEqual(await managerFocus(page), { hostname: "s4.test", action: "toggle-enabled" });
    await managerControl(page, "precise.example", "edit-threshold").click();
    await managerControl(page, "precise.example", "use-global").click();
    await settleThresholdWrites(page);
    await rebuilt(2, "Use global threshold on a disabled site rebuilds its row");
    assert.equal(await managerRowText(page, "precise.example", ".site-manager__threshold"), "Global threshold · 7.5 screens");
    assert.deepEqual(await managerFocus(page), { hostname: "precise.example", action: "edit-threshold" });

    assert.deepEqual(
      await renderedManagerRows(page),
      expectedManagerRows(await storedSettings(page)),
      `${platform}: the updated rows match the stored settings`
    );
  } finally {
    await page.close();
  }
}

// Focus follows the list when a site leaves it, down to the empty state.
async function managerRemovalFocus(browser, origin, platform) {
  const page = await openThresholdPopup(browser, origin, platform, {
    disabledDomains: "a.test,b.test",
    siteOverrides: "c.test:5",
  }, { probe: true });
  try {
    await manageSitesButton(page).click();
    for (const [hostname, next] of [["b.test", "c.test"], ["c.test", "a.test"], ["a.test", null]]) {
      await managerControl(page, hostname, "remove-site").click();
      await managerControl(page, hostname, "confirm").click();
      await settleThresholdWrites(page);
      if (next) {
        assert.deepEqual(await managerFocus(page), { hostname: next, action: "toggle-enabled" }, `${platform}: removing ${hostname} focuses ${next}`);
      }
    }
    assert.match((await popupFocus(page)).className, /site-manager__empty/, `${platform}: removing the last site focuses the empty state`);
    const counts = await takeManagerRows(page);
    assert.deepEqual([counts.rows, counts.empty], [0, 1]);
    const stored = await storedSettings(page);
    assert.deepEqual([stored.scrollNotifierDisabledDomains, stored.scrollNotifierSiteOverrides], [[], {}]);
  } finally {
    await page.close();
  }

  const edited = await openThresholdPopup(browser, origin, platform, {
    disabledDomains: "a.test,b.test",
    siteOverrides: "",
  }, { probe: true });
  try {
    await manageSitesButton(edited).click();
    await managerControl(edited, "a.test", "edit-threshold").click();
    await managerControl(edited, "a.test", "override-input").fill("4");
    await managerControl(edited, "a.test", "toggle-enabled").focus();
    await edited.keyboard.press("Space");
    await settleThresholdWrites(edited);
    assert.equal(await managerActionCount(edited, "a.test", "toggle-enabled"), 0, `${platform}: the enabled site leaves the list`);
    assert.equal(await edited.locator("#root").locator(".site-manager__editor").count(), 0, `${platform}: its editor goes with it`);
    assert.deepEqual(await managerFocus(edited), { hostname: "b.test", action: "toggle-enabled" });
    await edited.keyboard.press("Escape");
    assert.equal((await popupFocus(edited)).controls, "siteSettingsManager", `${platform}: Escape then closes the manager`);
    const stored = await storedSettings(edited);
    assert.deepEqual([stored.scrollNotifierDisabledDomains, stored.scrollNotifierSiteOverrides], [["b.test"], {}]);
  } finally {
    await edited.close();
  }
}

// An import replaces the whole list once, closes an editor or confirmation,
// and keeps focus inside an open manager.
async function managerImportRendersOnce(browser, origin, platform) {
  const page = await openThresholdPopup(browser, origin, platform, MANAGER_SITES, { probe: true });
  try {
    const root = page.locator("#root");
    const snapshot = (disabled, overrides, threshold = 9) => ({
      scrollNotifierThreshold: threshold,
      scrollNotifierText: "Imported while the manager was open",
      scrollNotifierEnabled: true,
      scrollNotifierDisabledDomains: disabled,
      scrollNotifierSiteOverrides: overrides,
    });
    const builtOnce = async (settings, label) => {
      const expected = expectedManagerRows(settings);
      assert.deepEqual(
        await takeManagerRows(page),
        { ...NO_MANAGER_ROWS, createdRows: expected.length, insertedRows: expected.length, rows: expected.length },
        `${platform}: ${label} builds the list once`
      );
      assert.deepEqual(await renderedManagerRows(page), expected, `${platform}: ${label} shows the imported sites`);
    };

    const withEditor = snapshot([...syntheticHostnames(8), "new.example"], { "s1.test": 4, "z.example": 0.004 });
    await manageSitesButton(page).click();
    await managerControl(page, "s1.test", "edit-threshold").click();
    await managerControl(page, "s1.test", "override-input").fill("3.5");
    await takeManagerRows(page);
    assert.equal(await importInHarness(page, withEditor), true);
    await settleThresholdWrites(page);
    await builtOnce(withEditor, "an import with a focused editor");
    assert.equal(await root.locator(".site-manager__editor").count(), 0, `${platform}: the import closes the editor`);
    assert.deepEqual(await managerFocus(page), { hostname: "s1.test", action: "edit-threshold" });
    assert.equal((await thresholdSnapshot(page)).overrides["s1.test"], 4, `${platform}: the unsaved editor value is not written`);

    await managerControl(page, "s2.test", "remove-site").click();
    await takeManagerRows(page);
    const withoutConfirmed = snapshot(["new.example", "s1.test", "s3.test"], { "s1.test": 4 });
    await importInHarness(page, withoutConfirmed);
    await settleThresholdWrites(page);
    await builtOnce(withoutConfirmed, "an import that removes a confirmed site");
    assert.equal(await root.locator(".site-manager__confirmation").count(), 0);
    assert.match((await popupFocus(page)).className, /icon-button/, `${platform}: focus stays in the manager on Close`);

    await managerControl(page, "s3.test", "toggle-enabled").focus();
    await takeManagerRows(page);
    const newerThreshold = { ...withoutConfirmed, scrollNotifierThreshold: 10 };
    await importInHarness(page, newerThreshold);
    await settleThresholdWrites(page);
    await builtOnce(newerThreshold, "an import with a focused row");
    assert.deepEqual(await managerFocus(page), { hostname: "s3.test", action: "toggle-enabled" }, `${platform}: focus stays on the row`);

    await takeManagerRows(page);
    await importInHarness(page, snapshot([], {}));
    await settleThresholdWrites(page);
    assert.deepEqual(
      await takeManagerRows(page),
      { ...NO_MANAGER_ROWS, createdEmpty: 1, insertedEmpty: 1, empty: 1 },
      `${platform}: an import without sites builds one empty state`
    );
    assert.match((await popupFocus(page)).className, /site-manager__empty/, `${platform}: the empty state takes focus from the removed row`);

    await managerCloseButton(page).focus();
    await takeManagerRows(page);
    await importInHarness(page, withoutConfirmed);
    await settleThresholdWrites(page);
    await builtOnce(withoutConfirmed, "an import with focus on Close");
    assert.match((await popupFocus(page)).className, /icon-button/);

    // A missed broadcast: the reply to a row's switch reveals the import.
    await importInHarness(page, withEditor, { broadcast: false });
    await takeManagerRows(page);
    await managerControl(page, "s3.test", "toggle-enabled").click();
    await settleThresholdWrites(page);
    const stored = await storedSettings(page);
    const expected = expectedManagerRows(stored);
    const counts = await takeManagerRows(page);
    assert.ok(
      counts.createdRows <= expected.length + 1,
      `${platform}: a reply that reveals an import builds the list at most once (${counts.createdRows} rows for ${expected.length})`
    );
    assert.equal(counts.rows, expected.length);
    assert.deepEqual(await renderedManagerRows(page), expected);
    assert.equal(stored.scrollNotifierThreshold, 9);
    assert.deepEqual(await managerFocus(page), { hostname: "s1.test", action: "toggle-enabled" });
  } finally {
    await page.close();
  }
}

// In a long list, local changes keep the scroll position and the focused
// control in view.
async function managerLongListKeepsPlace(browser, origin, platform) {
  const hostnames = syntheticHostnames(240);
  const page = await openThresholdPopup(browser, origin, platform, {
    disabledDomains: hostnames.join(","),
    siteOverrides: hostnames.filter((_, index) => index % 2 === 0).map((hostname) => `${hostname}:12`).join(";"),
  }, { probe: true });
  try {
    await manageSitesButton(page).click();
    const start = await page.evaluate(() => {
      const list = document.getElementById("root").shadowRoot.querySelector(".site-manager__list");
      list.scrollTop = Math.round((list.scrollHeight - list.clientHeight) / 2);
      const top = list.getBoundingClientRect().top;
      const row = Array.from(list.querySelectorAll(".site-manager__item")).find((item) => (
        item.getBoundingClientRect().top >= top + 4
        && item.querySelector(".site-manager__threshold").textContent.startsWith("Custom")
      ));
      return { scrollTop: list.scrollTop, hostname: row.dataset.hostname };
    });
    assert.ok(start.scrollTop > 1000, `${platform}: the list scrolls (${start.scrollTop})`);
    let reference = start.scrollTop;
    const kept = async (label) => {
      const place = await managerListPlace(page);
      assert.ok(Math.abs(place.scrollTop - reference) <= 2, `${platform}: ${label} keeps the list in place (${reference} → ${place.scrollTop})`);
      return place;
    };
    const { hostname } = start;

    await managerControl(page, hostname, "edit-threshold").click();
    assert.equal((await kept("opening an editor")).focusVisible, true, `${platform}: the editor field is in view`);
    await page.keyboard.press("Escape");
    assert.equal((await kept("Escape in the editor")).focusVisible, true);
    assert.deepEqual(await managerFocus(page), { hostname, action: "edit-threshold" });

    await managerControl(page, hostname, "toggle-enabled").focus();
    await page.keyboard.press("Space");
    await settleThresholdWrites(page);
    assert.equal((await kept("a switch")).focusVisible, true);
    assert.equal(await managerRowText(page, hostname, ".site-manager__state"), "Enabled");

    await thresholdStepper(page, "globalThresholdValue", "increment").click();
    await settleThresholdWrites(page);
    await kept("a global threshold change");

    // The confirmation may scroll down just enough to show its focused button.
    await managerControl(page, hostname, "remove-site").click();
    const confirming = await managerListPlace(page);
    assert.equal(confirming.focusVisible, true, `${platform}: the confirmation's button is in view`);
    assert.ok(
      confirming.scrollTop >= reference - 2 && confirming.scrollTop <= reference + 240,
      `${platform}: the confirmation only reveals its button (${reference} → ${confirming.scrollTop})`
    );
    reference = confirming.scrollTop;
    // Enter on the focused button: a pointer click would let the test driver
    // scroll the list first.
    await page.keyboard.press("Enter");
    await settleThresholdWrites(page);
    assert.equal((await kept("a removal")).focusVisible, true, `${platform}: the next row's switch is in view`);
    const next = (await managerFocus(page)).hostname;
    assert.ok(next > hostname, `${platform}: focus moves to the next row`);

    await importInHarness(page, { ...(await storedSettings(page)), scrollNotifierThreshold: 20 });
    await settleThresholdWrites(page);
    assert.equal((await kept("an import")).focusVisible, true);
    assert.deepEqual(await managerFocus(page), { hostname: next, action: "toggle-enabled" });
  } finally {
    await page.close();
  }
}

// Committing a global draft by clicking into the open manager must not
// replace the control under the pointer and lose the click.
async function managerClickAfterGlobalDraft(browser, origin, platform) {
  const page = await openThresholdPopup(browser, origin, platform, MANAGER_SITES, { probe: true });
  try {
    await manageSitesButton(page).click();
    await typeThreshold(page, page.locator("#root").locator("#globalThresholdValue"), "12");
    await managerControl(page, "s1.test", "edit-threshold").click();
    await settleThresholdWrites(page);
    assert.equal((await thresholdSnapshot(page)).storedThreshold, 12, `${platform}: leaving the field commits the draft`);
    assert.deepEqual(
      await managerFocus(page),
      { hostname: "s1.test", action: "override-input" },
      `${platform}: the same click opens the editor`
    );
    assert.equal(await managerControl(page, "s1.test", "override-input").inputValue(), "12");
    assert.equal(await managerRowText(page, "s1.test", ".site-manager__threshold"), "Global threshold · 12 screens");
  } finally {
    await page.close();
  }
}

// The current site m.example keeps a custom value of 8 next to other saved sites.
const CURRENT_SITE_MANAGER = Object.freeze({
  tab: "https://m.example/",
  threshold: "7",
  siteOverrides: "m.example:8;z.example:11",
  disabledDomains: "a.example",
});

// Types 9 over the current site's 8 without committing it, then runs `act`,
// whose real pointer click on a manager control is what commits the draft.
async function withCurrentSiteDraft(browser, origin, platform, act, { open = true, before = null } = {}) {
  const page = await openThresholdPopup(browser, origin, platform, CURRENT_SITE_MANAGER, { probe: true });
  try {
    if (open) {
      await manageSitesButton(page).click();
    }
    if (before) {
      await before(page);
    }
    await typeThreshold(page, page.locator("#root").locator("#siteThresholdValue"), "9");
    assert.equal((await thresholdSnapshot(page)).writes, 0, `${platform}: typing writes nothing`);
    await takeManagerRows(page);
    await act(page);
  } finally {
    await page.close();
  }
}

async function assertSiteDraftSaved(page, platform, label, { writes = 1, disabled = false } = {}) {
  await settleThresholdWrites(page);
  const stored = await storedSettings(page);
  assert.deepEqual({
    override: stored.scrollNotifierSiteOverrides["m.example"],
    disabled: stored.scrollNotifierDisabledDomains.includes("m.example"),
    writes: (await thresholdSnapshot(page)).writes,
    field: (await siteControlsSnapshot(page)).site,
  }, { override: 9, disabled, writes, field: "9" }, `${platform}: ${label}: the draft is saved once`);
}

// Leaving the current site's field by clicking into its own manager row must
// keep that row's controls in place, so the same click still reaches them.
async function currentSiteDraftThenOwnEdit(browser, origin, platform) {
  await withCurrentSiteDraft(browser, origin, platform, async (page) => {
    await managerControl(page, "m.example", "edit-threshold").click();
    await assertSiteDraftSaved(page, platform, "Edit in the site's row");
    assert.deepEqual(
      await managerFocus(page),
      { hostname: "m.example", action: "override-input" },
      `${platform}: the same click opens the site's editor`
    );
    assert.equal(await managerControl(page, "m.example", "override-input").inputValue(), "9", `${platform}: the editor starts from the saved 9`);
    assert.deepEqual(
      await takeManagerRows(page),
      { ...NO_MANAGER_ROWS, createdRows: 1, insertedRows: 1, rows: 3 },
      `${platform}: only opening the editor rebuilds the row`
    );
  });
}

async function currentSiteDraftThenOwnRemove(browser, origin, platform) {
  await withCurrentSiteDraft(browser, origin, platform, async (page) => {
    await managerControl(page, "m.example", "remove-site").click();
    await assertSiteDraftSaved(page, platform, "Remove in the site's row");
    assert.deepEqual(
      await managerFocus(page),
      { hostname: "m.example", action: "confirm" },
      `${platform}: the same click opens the removal confirmation`
    );
    assert.deepEqual(
      (await renderedManagerRows(page)).map((row) => row.hostname),
      ["a.example", "m.example", "z.example"],
      `${platform}: nothing is removed before confirmation`
    );
    assert.equal(await managerRowText(page, "m.example", ".site-manager__threshold"), "Custom threshold · 9 screens");
  });
}

async function currentSiteDraftThenOwnToggle(browser, origin, platform) {
  await withCurrentSiteDraft(browser, origin, platform, async (page) => {
    await managerControl(page, "m.example", "toggle-enabled").click();
    await assertSiteDraftSaved(page, platform, "the site's switch", { writes: 2, disabled: true });
    assert.deepEqual(
      (await renderedManagerRows(page)).find((row) => row.hostname === "m.example"),
      {
        hostname: "m.example",
        state: "Disabled",
        checked: false,
        label: "Enabled on m.example",
        threshold: "Custom threshold · 9 screens",
      },
      `${platform}: the same click turns the site off once and keeps its new value`
    );
    assert.deepEqual(await managerFocus(page), { hostname: "m.example", action: "toggle-enabled" });
    assert.equal(await page.locator("#root").locator("#siteEnabled").isChecked(), false);
  });
}

async function currentSiteDraftThenOtherEdit(browser, origin, platform) {
  await withCurrentSiteDraft(browser, origin, platform, async (page) => {
    await managerControl(page, "z.example", "edit-threshold").click();
    await assertSiteDraftSaved(page, platform, "Edit in another row");
    assert.deepEqual(await managerFocus(page), { hostname: "z.example", action: "override-input" });
    assert.equal(await managerControl(page, "z.example", "override-input").inputValue(), "11");
    assert.equal(await managerRowText(page, "m.example", ".site-manager__threshold"), "Custom threshold · 9 screens");
  });
}

// With the manager closed, the commit builds nothing; the click opens it once.
async function currentSiteDraftThenOpenManager(browser, origin, platform) {
  await withCurrentSiteDraft(browser, origin, platform, async (page) => {
    await manageSitesButton(page).click();
    await assertSiteDraftSaved(page, platform, "Manage site settings");
    assert.deepEqual(
      await takeManagerRows(page),
      { ...NO_MANAGER_ROWS, createdRows: 3, insertedRows: 3, rows: 3 },
      `${platform}: the commit builds no rows and the opening builds each once`
    );
    assert.equal(await managerRowText(page, "m.example", ".site-manager__threshold"), "Custom threshold · 9 screens");
    assert.match((await popupFocus(page)).className, /icon-button/);
  }, { open: false });
}

// A new value for an existing custom threshold rewrites its row in place.
async function currentSiteCommitKeepsRows(browser, origin, platform) {
  await withCurrentSiteDraft(browser, origin, platform, async (page) => {
    await page.evaluate(() => {
      window.__currentSiteRow = document.getElementById("root").shadowRoot.querySelector("[data-hostname='m.example']");
    });
    await page.keyboard.press("Enter");
    await assertSiteDraftSaved(page, platform, "Enter");
    assert.deepEqual(
      await takeManagerRows(page),
      { ...NO_MANAGER_ROWS, rows: 3 },
      `${platform}: a new custom value rebuilds no row`
    );
    assert.equal(await page.evaluate(() => (
      window.__currentSiteRow === document.getElementById("root").shadowRoot.querySelector("[data-hostname='m.example']")
    )), true, `${platform}: the site's row stays the same element`);
    assert.equal(await managerRowText(page, "m.example", ".site-manager__threshold"), "Custom threshold · 9 screens");
    assert.equal((await popupFocus(page)).id, "siteThresholdValue");
  });
}

// An open editor or confirmation in the site's row stays usable: an untouched
// editor shows the new value, an edited one keeps its text.
async function currentSiteDraftKeepsInlineEditor(browser, origin, platform) {
  const markEditorInput = (page) => page.evaluate(() => {
    window.__managerEditorInput = document.getElementById("root").shadowRoot
      .querySelector("[data-hostname='m.example'] [data-manager-action='override-input']");
  });
  const sameEditorInput = (page) => page.evaluate(() => window.__managerEditorInput === document.getElementById("root")
    .shadowRoot.querySelector("[data-hostname='m.example'] [data-manager-action='override-input']"));

  await withCurrentSiteDraft(browser, origin, platform, async (page) => {
    await managerControl(page, "m.example", "override-input").click();
    await assertSiteDraftSaved(page, platform, "an untouched editor in the site's row");
    assert.equal(await sameEditorInput(page), true, `${platform}: the editor field stays in place`);
    assert.equal(await managerControl(page, "m.example", "override-input").inputValue(), "9", `${platform}: an untouched editor shows the new value`);
    assert.deepEqual(await managerFocus(page), { hostname: "m.example", action: "override-input" });
  }, {
    before: async (page) => {
      await managerControl(page, "m.example", "edit-threshold").click();
      await markEditorInput(page);
    },
  });

  await withCurrentSiteDraft(browser, origin, platform, async (page) => {
    await managerControl(page, "m.example", "override-input").click();
    await assertSiteDraftSaved(page, platform, "an edited editor in the site's row");
    assert.equal(await sameEditorInput(page), true, `${platform}: the editor field stays in place`);
    assert.equal(await managerControl(page, "m.example", "override-input").inputValue(), "3.5", `${platform}: an edited editor keeps its text`);
    assert.equal(await managerRowText(page, "m.example", ".site-manager__threshold"), "Custom threshold · 9 screens");
    await page.keyboard.press("Enter");
    await settleThresholdWrites(page);
    assert.deepEqual(
      [(await storedSettings(page)).scrollNotifierSiteOverrides["m.example"], (await thresholdSnapshot(page)).writes],
      [3.5, 2],
      `${platform}: Save still writes the editor's own value`
    );
    assert.deepEqual(await managerFocus(page), { hostname: "m.example", action: "edit-threshold" });
  }, {
    before: async (page) => {
      await managerControl(page, "m.example", "edit-threshold").click();
      await managerControl(page, "m.example", "override-input").fill("3.5");
      await markEditorInput(page);
    },
  });

  await withCurrentSiteDraft(browser, origin, platform, async (page) => {
    await managerControl(page, "m.example", "cancel-confirm").click();
    await assertSiteDraftSaved(page, platform, "Cancel in the site's confirmation");
    assert.deepEqual(
      await managerFocus(page),
      { hostname: "m.example", action: "remove-site" },
      `${platform}: the same click cancels the confirmation`
    );
    assert.equal(await page.locator("#root").locator(".site-manager__confirmation").count(), 0);
  }, {
    before: async (page) => {
      await managerControl(page, "m.example", "remove-site").click();
    },
  });
}

const SITE_MANAGER_SCENARIOS = [
  closedManagerBuildsNothing,
  managerEmptyState,
  closedManagerImportsAndRecovery,
  managerOpensWithCurrentSettings,
  managerReleasesRowsWhenClosed,
  managerUpdatesOnlyAffectedRows,
  managerRemovalFocus,
  managerImportRendersOnce,
  managerLongListKeepsPlace,
  managerClickAfterGlobalDraft,
  currentSiteDraftThenOwnEdit,
  currentSiteDraftThenOwnRemove,
  currentSiteDraftThenOwnToggle,
  currentSiteDraftThenOtherEdit,
  currentSiteDraftThenOpenManager,
  currentSiteCommitKeepsRows,
  currentSiteDraftKeepsInlineEditor,
];

// The saved-site list is built only while the manager is open. Every scenario
// runs on both popups; failures are collected so one run shows all of them.
async function testSiteManagerRendering(browser, origin) {
  const failures = [];
  for (const platform of ["desktop", "android"]) {
    for (const scenario of SITE_MANAGER_SCENARIOS) {
      try {
        await scenario(browser, origin, platform);
      } catch (error) {
        console.error(`${scenario.name}, ${platform}:\n${error.message}`);
        failures.push(`${scenario.name}, ${platform}: ${error.message.split("\n")[0]}`);
      }
    }
  }
  assert.deepEqual(failures, [], "site manager rendering");
}

function importEnvelope(settings = {}) {
  return {
    format: "surfaced-settings",
    formatVersion: 1,
    exportedAt: "2026-07-15T12:00:00.000Z",
    settings: {
      scrollNotifierThreshold: 20.5,
      scrollNotifierText: "Imported local reminder",
      scrollNotifierEnabled: false,
      scrollNotifierDisabledDomains: ["current.example", "new-disabled.example"],
      scrollNotifierSiteOverrides: {
        "current.example": 5.5,
        "new-override.example": 100,
      },
      ...settings,
    },
  };
}

async function popupSettingsSnapshot(page) {
  return page.evaluate(() => {
    const root = document.getElementById("root").shadowRoot;
    return {
      threshold: root.querySelector("#globalThresholdValue").value,
      text: root.querySelector("#notificationText").value,
      enabled: root.querySelector("#enabled").checked,
      siteEnabled: root.querySelector("#siteEnabled").checked,
      siteOverrideEnabled: root.querySelector("#siteOverrideEnabled").checked,
      siteThreshold: root.querySelector("#siteThresholdValue").value,
      managerOpen: root.querySelector("#siteSettingsManager").hidden === false,
      managerRows: Array.from(root.querySelectorAll(".site-manager__item")).map((item) => ({
        hostname: item.dataset.hostname,
        state: item.querySelector(".site-manager__state").textContent,
        threshold: item.querySelector(".site-manager__threshold").textContent,
      })),
      sessionState: root.querySelector(".session-section").dataset.state,
      stored: window.__SURFACED_CAPTURE__.settingsStore.getState(),
    };
  });
}

async function setImportFile(page, contents, name = "surfaced-settings.json") {
  await page.locator("#settingsImportFile").setInputFiles({
    name,
    mimeType: "application/json",
    buffer: Buffer.from(contents),
  });
}

// The import comparison as text: one "label|status|now|after" line per
// setting, or "label|status|value" when it is unchanged.
async function importComparisonText(page) {
  return page.evaluate(() => ({
    file: document.getElementById("backupFileName").textContent,
    exported: document.getElementById("backupExportedAt").textContent,
    rows: Array.from(document.querySelectorAll(".change")).map((row) => {
      const values = row.querySelector(".change__values");
      return [
        row.querySelector(".change__label").textContent,
        row.querySelector(".change__status").textContent,
        ...(values.hidden
          ? [row.querySelector(".change__same").textContent]
          : Array.from(values.querySelectorAll("dd"), (dd) => dd.textContent)),
      ].join("|");
    }),
    breakdown: Array.from(document.querySelectorAll("#siteBreakdown li:not([hidden])"), (item) => item.textContent),
  }));
}

async function waitForImportPreview(page) {
  await page.waitForFunction(() => (
    document.getElementById("importPreview").hidden === false
  ));
}

async function testPopupSettingsImportExport(browser, origin) {
  for (const platform of ["desktop", "android"]) {
    const params = new URLSearchParams({
      platform,
      tab: "https://current.example/article",
      threshold: "7",
      text: "Current reminder",
      enabled: "1",
      disabledDomains: "old-disabled.example",
      siteOverrides: "old-override.example:9",
      sessionPaused: "1",
    });
    const page = await browser.newPage({ viewport: { width: 1280, height: 980 } });
    await page.goto(`${origin}/tools/capture/popup-harness.html?${params}`, {
      waitUntil: "networkidle",
    });
    await waitForReady(page);
    assert.equal(await page.evaluate(() => document.getElementById("root").shadowRoot
      .querySelector("input[type='file']")), null, `${platform}: popup contains no file picker`);

    assert.equal(await page.evaluate(async () => {
      const response = await browser.runtime.sendMessage({
        type: "SURFACED_SETTINGS_UPDATE",
        patch: { scrollNotifierThreshold: 9.125 },
      });
      return response.ok;
    }), true, `${platform}: external settings update succeeds before export`);

    const downloadPromise = page.waitForEvent("download");
    await page.evaluate(() => document.getElementById("root").shadowRoot.querySelector("#settingsExport").click());
    const download = await downloadPromise;
    assert.match(download.suggestedFilename(), /^surfaced-settings-\d{4}-\d{2}-\d{2}\.json$/);
    const downloadStream = await download.createReadStream();
    const downloadChunks = [];
    for await (const chunk of downloadStream) downloadChunks.push(chunk);
    const downloaded = JSON.parse(Buffer.concat(downloadChunks).toString("utf8"));
    assert.equal(downloaded.format, "surfaced-settings");
    assert.equal(downloaded.formatVersion, 1);
    assert.equal(downloaded.settings.scrollNotifierThreshold, 9.125, `${platform}: export reads the fresh authoritative state`);
    assert.deepEqual(Object.keys(downloaded.settings), [
      "scrollNotifierThreshold",
      "scrollNotifierText",
      "scrollNotifierEnabled",
      "scrollNotifierDisabledDomains",
      "scrollNotifierSiteOverrides",
    ]);
    assert.equal(Object.prototype.hasOwnProperty.call(downloaded, "scrollNotifierSessionPaused"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(downloaded.settings, "scrollNotifierSessionPaused"), false);

    if (platform === "desktop") {
      await page.evaluate(() => document.getElementById("root").shadowRoot.querySelector("#settingsImport").click());
      assert.deepEqual(await page.evaluate(() => window.__SURFACED_CAPTURE__.tabCalls), [{
        method: "create",
        details: {
          url: `${origin}/settings-import/index.html`,
          active: true,
        },
      }], "desktop popup opens the persistent import page in a new active tab");
    }
    await page.close();
  }

  const oversizedExportPage = await browser.newPage({ viewport: { width: 900, height: 780 } });
  await oversizedExportPage.goto(`${origin}/tools/capture/popup-harness.html?platform=desktop`, {
    waitUntil: "networkidle",
  });
  await waitForReady(oversizedExportPage);
  assert.equal(await oversizedExportPage.evaluate(async (oversizedText) => {
    const current = window.__SURFACED_CAPTURE__.settingsStore.getState();
    const response = await browser.runtime.sendMessage({
      type: "SURFACED_SETTINGS_REPLACE",
      settings: { ...current, scrollNotifierText: oversizedText },
    });
    return response.ok;
  }, "🌊".repeat(70_000)), true);
  let oversizedDownloadCount = 0;
  oversizedExportPage.on("download", () => { oversizedDownloadCount += 1; });
  await oversizedExportPage.evaluate(() => document.getElementById("root").shadowRoot
    .querySelector("#settingsExport").click());
  await oversizedExportPage.waitForFunction(() => document.getElementById("root").shadowRoot
    .querySelector(".status").textContent.includes("too large"));
  assert.equal(oversizedDownloadCount, 0, "over-limit settings must not create a download");
  await oversizedExportPage.close();

  const popupErrorPage = await browser.newPage({ viewport: { width: 900, height: 780 } });
  await popupErrorPage.goto(`${origin}/tools/capture/popup-harness.html?platform=desktop&tabCreateFailures=1`, {
    waitUntil: "networkidle",
  });
  await waitForReady(popupErrorPage);
  await popupErrorPage.evaluate(() => document.getElementById("root").shadowRoot.querySelector("#settingsImport").click());
  await popupErrorPage.waitForFunction(() => !document.getElementById("root").shadowRoot.querySelector(".import-error").hidden);
  assert.match(await popupErrorPage.evaluate(() => document.getElementById("root").shadowRoot
    .querySelector(".import-error").textContent), /couldn't open the settings import page/i);
  await popupErrorPage.close();

  const importParams = new URLSearchParams({
    platform: "desktop",
    threshold: "7",
    text: "Current reminder",
    enabled: "1",
    disabledDomains: "old-disabled.example",
    siteOverrides: "old-override.example:9",
    sessionPaused: "1",
  });
  const importPage = await browser.newPage({ viewport: { width: 900, height: 780 } });
  await importPage.goto(`${origin}/tools/capture/settings-import-harness.html?${importParams}`, {
    waitUntil: "networkidle",
  });
  await waitForReady(importPage);
  const initialStore = await importPage.evaluate(() => window.__SURFACED_CAPTURE__.storageArea.get(null));

  await setImportFile(importPage, JSON.stringify(importEnvelope()));
  await waitForImportPreview(importPage);
  assert.deepEqual(await importComparisonText(importPage), {
    file: "surfaced-settings.json",
    exported: `Exported ${await importPage.evaluate(() => new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeStyle: "short" })
      .format(new Date("2026-07-15T12:00:00.000Z")))}`,
    rows: [
      "Reminder threshold|Changed|7 screens|20.5 screens",
      "First reminder text|Changed|Current reminder|Imported local reminder",
      "Globally enabled|Changed|Yes|No",
      "Site settings|Changed|2 sites|3 sites",
    ],
    breakdown: ["Removed: 2", "New: 3"],
  });
  assert.equal(await importPage.evaluate(() => document.activeElement?.id), "previewTitle");
  await importPage.locator("#cancelImport").click();
  assert.deepEqual(await importPage.evaluate(() => window.__SURFACED_CAPTURE__.storageArea.get(null)), initialStore);
  assert.equal(await importPage.evaluate(() => window.__SURFACED_CAPTURE__.sessionPaused), true);

  await setImportFile(importPage, JSON.stringify(importEnvelope()));
  await waitForImportPreview(importPage);
  await importPage.evaluate(() => {
    const original = browser.runtime.sendMessage;
    browser.runtime.sendMessage = (message) => new Promise((resolve) => {
      window.__releaseImportWrite = () => original(message).then(resolve);
    });
  });
  await importPage.locator("#replaceSettings").click();
  assert.equal(await importPage.locator("#replaceSettings").isDisabled(), true);
  assert.equal(await importPage.locator("#replaceSettings").getAttribute("aria-busy"), "true");
  await importPage.evaluate(() => window.__releaseImportWrite());
  await importPage.waitForFunction(() => !document.getElementById("importSuccess").hidden);
  assert.deepEqual(await importPage.evaluate(() => window.__SURFACED_CAPTURE__.storageArea.get(null)), importEnvelope().settings);
  assert.equal(await importPage.evaluate(() => window.__SURFACED_CAPTURE__.sessionPaused), true, "session pause survives import");
  assert.equal(await importPage.evaluate(() => document.activeElement?.id), "successTitle");
  await importPage.locator("#closeTab").click();
  assert.deepEqual(await importPage.evaluate(() => window.__SURFACED_CAPTURE__.tabCalls), [
    { method: "getCurrent" },
    { method: "remove", tabId: 1 },
  ], "close action uses tabs.getCurrent and tabs.remove");
  await importPage.locator("#importAnother").click();
  assert.equal(await importPage.evaluate(() => document.activeElement?.id), "chooseFileLabel");

  await setImportFile(importPage, "{ invalid JSON");
  await importPage.waitForFunction(() => !document.getElementById("importError").hidden);
  assert.match(await importPage.locator("#importError").textContent(), /isn't valid JSON/i);
  assert.equal(await importPage.evaluate(() => document.activeElement?.id), "importError");
  await importPage.close();

  const writeErrorPage = await browser.newPage({ viewport: { width: 390, height: 780 } });
  await writeErrorPage.goto(`${origin}/tools/capture/settings-import-harness.html?${importParams}&storageSetFailures=1`, {
    waitUntil: "networkidle",
  });
  await waitForReady(writeErrorPage);
  await setImportFile(writeErrorPage, JSON.stringify(importEnvelope()));
  await waitForImportPreview(writeErrorPage);
  await writeErrorPage.locator("#replaceSettings").click();
  await writeErrorPage.waitForFunction(() => !document.getElementById("importError").hidden);
  assert.equal(await writeErrorPage.locator("#importPreview").isVisible(), true, "write error preserves preview");
  assert.equal(await writeErrorPage.evaluate(() => document.activeElement?.id), "replaceSettings");
  assert.deepEqual(await writeErrorPage.evaluate(() => window.__SURFACED_CAPTURE__.storageArea.get(null)), initialStore);
  await writeErrorPage.close();
}

// Holds every storage.set behind the harness settings store until the test calls
// window.__settleImportWrite(). Writes still pass through the harness storage
// afterwards, so its storageSetFailures counter can turn one into a failure.
async function holdImportWrites(page) {
  await page.evaluate(() => {
    const area = window.__SURFACED_CAPTURE__.storageArea;
    const set = area.set.bind(area);
    window.__importWrites = 0;
    area.set = (values) => {
      window.__importWrites += 1;
      return new Promise((resolve) => {
        window.__settleImportWrite = resolve;
      }).then(() => set(values));
    };
  });
}

async function confirmHeldImport(page, expectedWrites) {
  await page.locator("#replaceSettings").click();
  await page.waitForFunction((count) => window.__importWrites === count, expectedWrites);
}

async function importWriteLock(page) {
  return page.evaluate(() => {
    const progress = document.getElementById("importProgress");
    return {
      replace: document.getElementById("replaceSettings").getAttribute("aria-disabled"),
      cancel: document.getElementById("cancelImport").getAttribute("aria-disabled"),
      chooseOther: document.getElementById("chooseOtherFileLabel").getAttribute("aria-disabled"),
      fileInputDisabled: document.getElementById("settingsImportFile").disabled,
      replaceBusy: document.getElementById("replaceSettings").getAttribute("aria-busy"),
      previewBusy: document.getElementById("importPreview").getAttribute("aria-busy"),
      progress: progress.textContent,
      progressShown: progress.getBoundingClientRect().height > 0,
    };
  });
}

const IMPORT_WRITE_LOCKED = Object.freeze({
  replace: "true",
  cancel: "true",
  chooseOther: "true",
  fileInputDisabled: true,
  replaceBusy: "true",
  previewBusy: "true",
  progress: "Saving settings…",
  progressShown: true,
});

const IMPORT_WRITE_UNLOCKED = Object.freeze({
  replace: null,
  cancel: null,
  chooseOther: null,
  fileInputDisabled: false,
  replaceBusy: null,
  previewBusy: null,
  progress: "",
  progressShown: false,
});

async function visibleImportPanel(page) {
  return page.evaluate(() => ["importStart", "importPreview", "importSuccess"]
    .filter((id) => !document.getElementById(id).hidden)
    .join(","));
}

async function chooseImportFileWithKeyboard(page, labelId, contents) {
  await page.locator(`#${labelId}`).focus();
  const chooserPromise = page.waitForEvent("filechooser");
  await page.keyboard.press("Enter");
  const chooser = await chooserPromise;
  await chooser.setFiles({ name: "surfaced-settings.json", mimeType: "application/json", buffer: Buffer.from(contents) });
  await waitForImportPreview(page);
}

// Once confirmed, an import is on its way to the background, which finishes it
// even if the tab closes. While that write is held open, no mouse, touch or
// keyboard path may cancel it, start another file or send a second write.
async function testSettingsImportWriteLock(browser, origin) {
  const context = await browser.newContext({ viewport: { width: 900, height: 780 }, hasTouch: true });
  const page = await context.newPage();
  await page.goto(`${origin}/tools/capture/settings-import-harness.html?platform=desktop&threshold=7`, {
    waitUntil: "networkidle",
  });
  await waitForReady(page);
  let fileChoosers = 0;
  page.on("filechooser", () => { fileChoosers += 1; });
  const storedSettings = () => page.evaluate(() => window.__SURFACED_CAPTURE__.storageArea.get(null));
  const replaceMessages = () => page.evaluate(() => window.__SURFACED_CAPTURE__.runtimeMessages
    .filter((message) => message.type === "SURFACED_SETTINGS_REPLACE").length);
  const focusedId = () => page.evaluate(() => document.activeElement?.id || "");
  const previewThreshold = () => page.locator("#changeThresholdAfter").textContent();
  const initialStore = await storedSettings();
  await holdImportWrites(page);

  await setImportFile(page, JSON.stringify(importEnvelope()));
  await waitForImportPreview(page);
  // Positive control: before confirmation, the keyboard path opens a chooser.
  await chooseImportFileWithKeyboard(page, "chooseOtherFileLabel", JSON.stringify(importEnvelope()));
  assert.equal(fileChoosers, 1);
  assert.deepEqual(await importWriteLock(page), IMPORT_WRITE_UNLOCKED);

  await confirmHeldImport(page, 1);
  assert.deepEqual(await importWriteLock(page), IMPORT_WRITE_LOCKED);
  assert.equal(await focusedId(), "replaceSettings", "focus stays on the busy confirmation");
  assert.equal(await page.locator("#replaceSettings").isDisabled(), true);
  assert.equal(await page.locator("#cancelImport").isDisabled(), true);

  await page.locator("#replaceSettings").click({ force: true });
  await page.locator("#replaceSettings").tap({ force: true });
  await page.keyboard.press("Enter");
  await page.keyboard.press(" ");
  await page.locator("#cancelImport").click({ force: true });
  await page.locator("#cancelImport").tap({ force: true });
  await page.locator("#chooseOtherFileLabel").click({ force: true });
  await page.locator("#chooseOtherFileLabel").tap({ force: true });
  await page.locator("#replaceSettings").focus();
  await page.keyboard.press("Tab");
  assert.equal(await focusedId(), "cancelImport", "locked actions stay in the tab order");
  await page.keyboard.press("Enter");
  await page.keyboard.press(" ");
  await page.keyboard.press("Tab");
  assert.equal(await focusedId(), "chooseOtherFileLabel");
  await page.keyboard.press("Enter");
  await page.keyboard.press(" ");
  // A file change that reaches the input anyway must not replace the preview.
  await page.evaluate((contents) => {
    const input = document.getElementById("settingsImportFile");
    const transfer = new DataTransfer();
    transfer.items.add(new File([contents], "late.json", { type: "application/json" }));
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, JSON.stringify(importEnvelope({ scrollNotifierThreshold: 3 })));
  // File chooser events arrive within a few dozen milliseconds when allowed.
  await page.waitForTimeout(300);

  assert.equal(fileChoosers, 1, "no file chooser opens while the write is pending");
  assert.equal(await visibleImportPanel(page), "importPreview", "cancel is unavailable while the write is pending");
  assert.equal(await previewThreshold(), "20.5 screens");
  assert.equal(await replaceMessages(), 1, "repeated confirmation sends one write");
  assert.equal(await page.evaluate(() => window.__importWrites), 1);
  assert.deepEqual(await importWriteLock(page), IMPORT_WRITE_LOCKED);
  assert.deepEqual(await storedSettings(), initialStore, "nothing is stored before the held write settles");

  await page.evaluate(() => window.__settleImportWrite());
  await page.waitForFunction(() => !document.getElementById("importSuccess").hidden);
  assert.equal(await visibleImportPanel(page), "importSuccess");
  assert.equal(await focusedId(), "successTitle");
  assert.deepEqual(await importWriteLock(page), IMPORT_WRITE_UNLOCKED);
  assert.deepEqual(await storedSettings(), importEnvelope().settings, "success applies the confirmed file");
  const firstImport = await storedSettings();

  await page.locator("#importAnother").click();
  assert.equal(await focusedId(), "chooseFileLabel");
  await chooseImportFileWithKeyboard(page, "chooseFileLabel", JSON.stringify(importEnvelope({ scrollNotifierThreshold: 9.5 })));
  assert.equal(fileChoosers, 2);
  assert.equal(await previewThreshold(), "9.5 screens");

  // Failure keeps the preview, says why, and hands every action back.
  await page.evaluate(() => { window.__SURFACED_CAPTURE__.failureState.set = 1; });
  await confirmHeldImport(page, 2);
  assert.deepEqual(await importWriteLock(page), IMPORT_WRITE_LOCKED);
  await page.evaluate(() => window.__settleImportWrite());
  await page.waitForFunction(() => !document.getElementById("importError").hidden);
  assert.match(await page.locator("#importError").textContent(), /couldn't replace your settings/i);
  assert.equal(await visibleImportPanel(page), "importPreview");
  assert.equal(await previewThreshold(), "9.5 screens");
  assert.equal(await focusedId(), "replaceSettings");
  assert.deepEqual(await importWriteLock(page), IMPORT_WRITE_UNLOCKED);
  assert.deepEqual(await storedSettings(), firstImport);

  await chooseImportFileWithKeyboard(page, "chooseOtherFileLabel", JSON.stringify(importEnvelope({ scrollNotifierThreshold: 11 })));
  assert.equal(fileChoosers, 3, "another file can be chosen after a failure");
  assert.equal(await previewThreshold(), "11 screens");
  assert.equal(await page.locator("#importError").isHidden(), true);

  await page.evaluate(() => { window.__SURFACED_CAPTURE__.failureState.set = 1; });
  await confirmHeldImport(page, 3);
  await page.evaluate(() => window.__settleImportWrite());
  await page.waitForFunction(() => !document.getElementById("importError").hidden);
  await page.locator("#cancelImport").click();
  assert.equal(await visibleImportPanel(page), "importStart", "cancel works again after a failure");
  assert.equal(await focusedId(), "chooseFileLabel");
  assert.deepEqual(await storedSettings(), firstImport);

  await setImportFile(page, JSON.stringify(importEnvelope({ scrollNotifierThreshold: 12.5 })));
  await waitForImportPreview(page);
  await page.evaluate(() => { window.__SURFACED_CAPTURE__.failureState.set = 1; });
  await confirmHeldImport(page, 4);
  await page.evaluate(() => window.__settleImportWrite());
  await page.waitForFunction(() => !document.getElementById("importError").hidden);
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.__importWrites === 5);
  assert.deepEqual(await importWriteLock(page), IMPORT_WRITE_LOCKED, "a retry locks the page again");
  await page.evaluate(() => window.__settleImportWrite());
  await page.waitForFunction(() => !document.getElementById("importSuccess").hidden);
  assert.deepEqual(await storedSettings(), importEnvelope({ scrollNotifierThreshold: 12.5 }).settings);
  assert.equal(await replaceMessages(), 5);
  assert.equal(fileChoosers, 3);
  await context.close();
}

// The import page follows the system theme, holds still, keeps its brand mark
// decorative, and stays inside a narrow viewport with a long unbroken value.
async function testSettingsImportAppearance(browser, origin) {
  const backgrounds = {};
  for (const colorScheme of ["light", "dark"]) {
    const page = await browser.newPage({ viewport: { width: 320, height: 640 }, colorScheme });
    await page.goto(`${origin}/tools/capture/settings-import-harness.html?locale=fr-FR`, {
      waitUntil: "networkidle",
    });
    await waitForReady(page);
    backgrounds[colorScheme] = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    assert.equal(await page.evaluate(() => document.getAnimations().length), 0, `${colorScheme}: no running animations`);
    assert.deepEqual(await page.evaluate(() => {
      const mark = document.querySelector(".brand__mark");
      return {
        ariaHidden: mark.getAttribute("aria-hidden"),
        text: mark.textContent.trim(),
        icon: Boolean(mark.querySelector("svg")),
      };
    }), { ariaHidden: "true", text: "", icon: true });

    await setImportFile(page, JSON.stringify(importEnvelope({ scrollNotifierText: "W".repeat(120) })));
    await waitForImportPreview(page);
    const widths = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
    }));
    assert.ok(widths.scroll <= widths.client, `${colorScheme}: preview overflows at 320px (${widths.scroll}px in ${widths.client}px)`);

    await holdImportWrites(page);
    await confirmHeldImport(page, 1);
    const saving = await page.evaluate(() => {
      const progress = document.getElementById("importProgress");
      const box = progress.getBoundingClientRect();
      return {
        text: progress.textContent,
        right: Math.ceil(box.right),
        height: box.height,
        scroll: document.documentElement.scrollWidth,
        client: document.documentElement.clientWidth,
        animations: document.getAnimations().length,
      };
    });
    assert.equal(saving.text, "Enregistrement des paramètres…");
    assert.ok(saving.height > 0, `${colorScheme}: saving status is shown`);
    assert.ok(
      saving.scroll <= saving.client && saving.right <= saving.client,
      `${colorScheme}: saving state overflows at 320px (${saving.scroll}px, status ends at ${saving.right}px, in ${saving.client}px)`
    );
    assert.equal(saving.animations, 0, `${colorScheme}: saving state holds still`);
    await page.evaluate(() => window.__settleImportWrite());
    await page.waitForFunction(() => !document.getElementById("importSuccess").hidden);
    await page.close();
  }
  assert.notEqual(backgrounds.light, backgrounds.dark, "page background follows the system theme");
}

// ── Import comparison (ADR-010) ────────────────────────────────────────────
// The preview names the backup, compares it with the stored settings through
// the background, keeps site details collapsed and bounded, follows settings
// that change before confirmation, and never mistakes a lost reply for a
// damaged file. Layout is checked at 320px in both themes.
const IMPORT_COMPARISON_CURRENT = Object.freeze({
  platform: "desktop",
  threshold: "7",
  text: "Time to look up",
  enabled: "1",
  disabledDomains: "news.example,forum.example,video.example",
  siteOverrides: "forum.example:10;shop.example:12;video.example:4",
});

const IMPORT_COMPARISON_LONG_HOST = "bardzo-dluga-nazwa-domeny-ktora-sie-nie-miesci.w-jednej-linii-na-waskim-ekranie-telefonu.przyklad.example";

async function openImportComparison(context, origin, extraParams = {}) {
  const page = await context.newPage();
  const params = new URLSearchParams({ ...IMPORT_COMPARISON_CURRENT, ...extraParams });
  await page.goto(`${origin}/tools/capture/settings-import-harness.html?${params}`, { waitUntil: "networkidle" });
  await waitForReady(page);
  return page;
}

async function importStoredSettings(page) {
  return page.evaluate(() => window.__SURFACED_CAPTURE__.storageArea.get(null));
}

async function importOverflow(page) {
  return page.evaluate(() => {
    const client = document.documentElement.clientWidth;
    const offenders = Array.from(document.querySelectorAll(".import-card *"))
      .filter((element) => element.getClientRects().length > 0 && element.getBoundingClientRect().right > client + 0.5)
      .map((element) => element.id || element.className || element.tagName);
    return { scroll: document.documentElement.scrollWidth, client, offenders };
  });
}

async function testSettingsImportComparison(browser, origin) {
  const failures = [];
  const check = async (label, run) => {
    try {
      await run();
    } catch (error) {
      failures.push(`${label}: ${error.message}`);
    }
  };

  // Same counts, different hosts, an override lost on a site that stays off.
  await check("site details", async () => {
    const context = await browser.newContext({ viewport: { width: 900, height: 900 } });
    const page = await openImportComparison(context, origin);
    await setImportFile(page, JSON.stringify(importEnvelope({
      scrollNotifierThreshold: 7,
      scrollNotifierText: "Time to look up",
      scrollNotifierEnabled: true,
      scrollNotifierDisabledDomains: ["news.example", "forum.example", "social.example"],
      scrollNotifierSiteOverrides: { "shop.example": 12, "docs.example": 4, "video.example": 4 },
    })), "backup-same-counts.json");
    await waitForImportPreview(page);
    const view = await importComparisonText(page);
    assert.deepEqual(view.rows, [
      "Reminder threshold|Unchanged|7 screens",
      "First reminder text|Unchanged|Time to look up",
      "Globally enabled|Unchanged|Yes",
      "Site settings|Changed|4 sites|6 sites",
    ]);
    // Three disabled sites and three overrides on both sides.
    assert.deepEqual(view.breakdown, ["Changed: 2", "New: 2"]);
    assert.equal(await page.locator(".site-change").count(), 0, "details start collapsed and empty");
    await page.locator("#siteDetailsToggle").click();
    assert.deepEqual(await page.locator(".site-change").evaluateAll((items) => items.map((item) => item.innerText.replace(/\n/g, " | "))), [
      "forum.example | Stays disabled | Custom threshold removed (now 10 screens)",
      "video.example | Becomes enabled | Custom threshold stays 4 screens",
      "docs.example | Custom threshold added: 4 screens",
      "social.example | Becomes disabled",
    ]);
    assert.deepEqual(await importStoredSettings(page), {
      scrollNotifierThreshold: 7,
      scrollNotifierText: "Time to look up",
      scrollNotifierEnabled: true,
      scrollNotifierDisabledDomains: ["news.example", "forum.example", "video.example"],
      scrollNotifierSiteOverrides: { "forum.example": 10, "shop.example": 12, "video.example": 4 },
    }, "previewing writes nothing");
    await context.close();
  });

  await check("identical", async () => {
    const context = await browser.newContext({ viewport: { width: 900, height: 900 } });
    const page = await openImportComparison(context, origin);
    await setImportFile(page, JSON.stringify(importEnvelope({
      scrollNotifierThreshold: 7,
      scrollNotifierText: "Time to look up",
      scrollNotifierEnabled: true,
      scrollNotifierDisabledDomains: ["video.example", "forum.example", "news.example"],
      scrollNotifierSiteOverrides: { "video.example": 4, "shop.example": 12, "forum.example": 10 },
    })));
    await waitForImportPreview(page);
    assert.equal(await page.locator("#comparisonSummary").textContent(),
      "This backup matches your current settings. Replacing them changes nothing.");
    assert.equal(await page.locator("#siteDetailsToggle").isHidden(), true);
    assert.equal(await page.locator(".change[data-state='changed']").count(), 0);
    await context.close();
  });

  // Keyboard only: reach the disclosure, open it, page through a large list.
  await check("keyboard and large backup", async () => {
    const context = await browser.newContext({ viewport: { width: 900, height: 900 } });
    const page = await openImportComparison(context, origin, { disabledDomains: "", siteOverrides: "" });
    const count = 3000;
    await setImportFile(page, JSON.stringify(importEnvelope({
      scrollNotifierThreshold: 7,
      scrollNotifierText: "Time to look up",
      scrollNotifierEnabled: true,
      scrollNotifierDisabledDomains: Array.from({ length: count }, (_, index) => `h${index}.example`),
      scrollNotifierSiteOverrides: {},
    })));
    await waitForImportPreview(page);
    assert.equal(await page.evaluate(() => document.querySelectorAll(".site-change").length), 0);
    assert.equal(await page.evaluate(() => document.activeElement?.id), "previewTitle");
    for (let step = 0; step < 6 && await page.evaluate(() => document.activeElement?.id) !== "siteDetailsToggle"; step += 1) {
      await page.keyboard.press("Tab");
    }
    assert.equal(await page.evaluate(() => document.activeElement?.id), "siteDetailsToggle", "Tab reaches the disclosure");
    const ring = await page.evaluate(() => {
      const style = getComputedStyle(document.activeElement);
      return `${style.outlineStyle} ${parseFloat(style.outlineWidth) >= 2}`;
    });
    assert.equal(ring, "solid true", "the disclosure shows a focus ring");
    const started = Date.now();
    await page.keyboard.press("Enter");
    const expandMs = Date.now() - started;
    assert.equal(await page.locator("#siteDetailsToggle").getAttribute("aria-expanded"), "true");
    assert.equal(await page.locator(".site-change").count(), 50);
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Show more (2,950 left)");
    await page.keyboard.press("Enter");
    assert.equal(await page.locator(".site-change").count(), 250);
    assert.equal(await page.evaluate(() => Array.from(document.querySelectorAll(".site-change")).indexOf(document.activeElement)), 50,
      "focus moves to the first new site");
    await page.locator("#siteDetailsToggle").focus();
    await page.keyboard.press("Space");
    assert.equal(await page.locator(".site-change").count(), 0, "collapsing removes the rows");
    console.log(`  import comparison: ${count} new sites, expand with first batch ${expandMs} ms`);
    await context.close();
  });

  // The older file's comparison answers last and must not win.
  await check("rapid file replacement", async () => {
    const context = await browser.newContext({ viewport: { width: 900, height: 900 } });
    const page = await openImportComparison(context, origin);
    await page.evaluate(() => {
      const original = browser.runtime.sendMessage;
      let reads = 0;
      browser.runtime.sendMessage = (message) => {
        if (message.type === "SURFACED_SETTINGS_GET" && ++reads === 1) {
          return new Promise((resolve) => setTimeout(resolve, 300)).then(() => original(message));
        }
        return original(message);
      };
    });
    await setImportFile(page, JSON.stringify(importEnvelope({ scrollNotifierThreshold: 3 })), "first.json");
    await setImportFile(page, JSON.stringify(importEnvelope({ scrollNotifierThreshold: 11 })), "second.json");
    await waitForImportPreview(page);
    await page.waitForTimeout(450);
    assert.equal(await page.locator("#backupFileName").textContent(), "second.json");
    assert.equal(await page.locator("#changeThresholdAfter").textContent(), "11 screens");
    await context.close();
  });

  await check("failed comparison", async () => {
    const context = await browser.newContext({ viewport: { width: 900, height: 900 } });
    const page = await openImportComparison(context, origin, { storageGetFailures: "1" });
    await setImportFile(page, JSON.stringify(importEnvelope()));
    await page.waitForFunction(() => !document.getElementById("importError").hidden);
    assert.match(await page.locator("#importError").textContent(), /couldn't read your current settings/);
    assert.equal(await page.locator("#comparison").isHidden(), true);
    assert.equal(await page.locator("#replaceSettings").isHidden(), true);
    await page.locator("#retryCheck").focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => !document.getElementById("comparison").hidden);
    assert.equal(await page.evaluate(() => document.activeElement?.id), "replaceSettings");
    assert.equal(await page.locator("#importError").isHidden(), true);
    await context.close();
  });

  await check("settings change before confirmation", async () => {
    const context = await browser.newContext({ viewport: { width: 900, height: 900 } });
    const page = await openImportComparison(context, origin);
    const messageCount = (type) => page.evaluate((wanted) => window.__SURFACED_CAPTURE__.runtimeMessages
      .filter((sent) => sent.type === wanted).length, type);
    await setImportFile(page, JSON.stringify(importEnvelope()));
    await waitForImportPreview(page);
    const reads = await messageCount("SURFACED_SETTINGS_GET");
    // A popup edit while the preview is open: the preview stays as shown.
    await page.evaluate(() => browser.runtime.sendMessage({ type: "SURFACED_SETTINGS_UPDATE", patch: { scrollNotifierThreshold: 9 } }));
    await page.waitForTimeout(300);
    assert.equal(await page.locator("#changeThresholdBefore").textContent(), "7 screens", "the preview does not change on its own");
    assert.equal(await messageCount("SURFACED_SETTINGS_GET"), reads, "nothing is read again on its own");
    assert.equal(await page.locator("#replaceSettings").isVisible(), true);

    // Replace with the stale comparison: refused before anything is written
    // or numbered, then compared again and held for a review.
    await page.locator("#replaceSettings").click();
    await page.waitForFunction(() => !document.getElementById("importError").hidden);
    assert.match(await page.locator("#importError").textContent(), /changed before the import started/);
    assert.equal(await page.locator("#changeThresholdBefore").textContent(), "9 screens");
    assert.equal((await importStoredSettings(page)).scrollNotifierThreshold, 9, "the refused import wrote nothing");
    assert.equal(await page.evaluate(() => window.__SURFACED_CAPTURE__.settingsStore.generation), 0, "no import was numbered");
    assert.equal(await page.locator("#replaceSettings").isHidden(), true);
    assert.equal(await page.evaluate(() => document.activeElement?.id), "reviewComparison");
    await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "previewTitle");

    // A popup edit that lands between the click and the import: the check
    // still holds.
    await page.evaluate(() => {
      const original = browser.runtime.sendMessage;
      browser.runtime.sendMessage = async (message) => {
        if (message.type === "SURFACED_SETTINGS_REPLACE") {
          browser.runtime.sendMessage = original;
          await original({ type: "SURFACED_SETTINGS_UPDATE", patch: { scrollNotifierText: "Edited in the popup" } });
        }
        return original(message);
      };
    });
    await page.locator("#replaceSettings").click();
    await page.waitForFunction(() => document.getElementById("changeTextBefore").textContent === "Edited in the popup");
    assert.match(await page.locator("#importError").textContent(), /changed before the import started/);
    assert.equal((await importStoredSettings(page)).scrollNotifierText, "Edited in the popup", "the refused import wrote nothing");
    assert.equal(await page.evaluate(() => window.__SURFACED_CAPTURE__.settingsStore.generation), 0);
    assert.equal(await page.evaluate(() => document.activeElement?.id), "reviewComparison");
    await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "previewTitle");
    await page.locator("#replaceSettings").click();
    await page.waitForFunction(() => !document.getElementById("importSuccess").hidden);
    assert.deepEqual(await importStoredSettings(page), importEnvelope().settings);
    assert.equal(await page.evaluate(() => window.__SURFACED_CAPTURE__.settingsStore.generation), 1);
    assert.equal(await messageCount("SURFACED_SETTINGS_REPLACE"), 3, "each confirmation was a click; none was sent again on its own");
    await context.close();
  });

  await check("unanswered confirmation", async () => {
    const context = await browser.newContext({ viewport: { width: 900, height: 900 } });
    const page = await openImportComparison(context, origin);
    const before = await importStoredSettings(page);
    await setImportFile(page, JSON.stringify(importEnvelope()));
    await waitForImportPreview(page);
    await page.evaluate(() => {
      const original = browser.runtime.sendMessage;
      browser.runtime.sendMessage = (message) => (message.type === "SURFACED_SETTINGS_REPLACE"
        ? Promise.reject(new Error("Could not establish connection. Receiving end does not exist."))
        : original(message));
    });
    await page.locator("#replaceSettings").click();
    await page.waitForFunction(() => !document.getElementById("importError").hidden);
    const message = await page.locator("#importError").textContent();
    assert.match(message, /didn't confirm the import.*differed from this backup/);
    assert.equal(await page.locator("#replaceSettings").isHidden(), true);
    assert.doesNotMatch(message, /complete Surfaced settings backup/);
    assert.deepEqual(await importStoredSettings(page), before);
    assert.equal(await page.evaluate(() => window.__SURFACED_CAPTURE__.runtimeMessages
      .filter((sent) => sent.type === "SURFACED_SETTINGS_REPLACE").length), 0, "the stub never received a write");
    await context.close();
  });

  // Narrow layout with long values in both themes.
  for (const colorScheme of ["light", "dark"]) {
    await check(`320px ${colorScheme}`, async () => {
      const context = await browser.newContext({ viewport: { width: 320, height: 700 }, colorScheme });
      const page = await openImportComparison(context, origin, { locale: "pl-PL" });
      await setImportFile(page, JSON.stringify(importEnvelope({
        scrollNotifierThreshold: 123456.789,
        scrollNotifierText: `Zrób przerwę 🌊🧘‍♀️ ${"Ż".repeat(90)} i wróć później.`,
        scrollNotifierDisabledDomains: [IMPORT_COMPARISON_LONG_HOST],
        scrollNotifierSiteOverrides: { [IMPORT_COMPARISON_LONG_HOST]: 0.004, "xn--mnchen-3ya.example": 1e-7 },
      })), `kopia-ustawień-${"przed-wyjazdem-na-urlop-".repeat(4)}📦.json`);
      await waitForImportPreview(page);
      await page.locator("#siteDetailsToggle").click();
      const overflow = await importOverflow(page);
      assert.ok(overflow.scroll <= overflow.client && overflow.offenders.length === 0,
        `no horizontal overflow (${overflow.scroll}px in ${overflow.client}px; ${overflow.offenders.slice(0, 5).join(", ")})`);
      const actions = await page.evaluate(() => ["replaceSettings", "cancelImport", "chooseOtherFileLabel"].map((id) => {
        const box = document.getElementById(id).getBoundingClientRect();
        return box.width >= 200 && box.height >= 44;
      }));
      assert.deepEqual(actions, [true, true, true], "actions stay full width and touch-sized");
      assert.equal(await page.locator("#changeThresholdAfter").textContent(), "123456,789 ekranu");
      await context.close();
    });
  }

  assert.deepEqual(failures, [], `import comparison:\n  ${failures.join("\n  ")}`);
}

// ── Backups near the size limit (ADR-010) ──────────────────────────────────
// An export whose indented JSON is too large goes out as compact JSON and
// imports again; one that does not fit even compact makes no download. A valid
// backup that Surfaced could not export again warns before confirmation and
// still imports with one click. Sizes are real UTF-8 bytes of the downloaded
// or uploaded file. SURFACED_SMOKE_SCREENSHOTS=<dir> saves the warning in both
// themes at 320px and 900px.
const requireShared = createRequire(import.meta.url);
const backupSettingsApi = requireShared("../shared/settings.js");
const BACKUP_LIMIT = backupSettingsApi.SETTINGS_IMPORT_MAX_BYTES;
const BACKUP_KEYS = backupSettingsApi.KEYS;
const BACKUP_DATE = "2026-12-15T00:00:00.000Z";

// 13,000 disabled sites, padded so the compact export of any
// export date with the usual 24 characters is exactly `bytes` long.
function settingsWithCompactExport(bytes) {
  const envelope = backupSettingsApi.createSettingsExport({
    [BACKUP_KEYS.text]: "Jedno zdanie",
    [BACKUP_KEYS.disabledDomains]: Array.from({ length: 13000 }, (_, index) => `h${index}.example`),
  }, { exportedAt: BACKUP_DATE });
  envelope.settings[BACKUP_KEYS.text] += "a".repeat(bytes - Buffer.byteLength(JSON.stringify(envelope)));
  assert.equal(Buffer.byteLength(JSON.stringify(envelope)), bytes);
  assert.ok(Buffer.byteLength(`${JSON.stringify(envelope, null, 2)}\n`) > BACKUP_LIMIT, "indented JSON would not fit");
  return envelope.settings;
}

// An external backup that writes 1e3, written back as 1000.
function exponentBackupSource(inputBytes) {
  const envelope = backupSettingsApi.createSettingsExport(
    { [BACKUP_KEYS.threshold]: 1000, [BACKUP_KEYS.text]: "Ż🌊" },
    { exportedAt: BACKUP_DATE }
  );
  envelope.settings[BACKUP_KEYS.text] += "a".repeat(inputBytes + 1 - Buffer.byteLength(JSON.stringify(envelope)));
  const source = JSON.stringify(envelope).replace('"scrollNotifierThreshold":1000', '"scrollNotifierThreshold":1e3');
  assert.equal(Buffer.byteLength(source), inputBytes);
  return source;
}

async function readDownload(download) {
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function popupStatus(page) {
  return page.evaluate(() => document.getElementById("root").shadowRoot.querySelector(".status").textContent);
}

async function exportLimitWarningState(page) {
  return page.evaluate(() => {
    const warning = document.getElementById("exportLimitWarning");
    const describedBy = document.getElementById("replaceSettings").getAttribute("aria-describedby");
    return {
      shown: !warning.hidden && warning.getClientRects().length > 0,
      text: warning.hidden ? "" : document.getElementById("exportLimitWarningText").textContent,
      describedBy,
      description: describedBy ? document.getElementById(describedBy)?.textContent ?? null : null,
    };
  });
}

async function testSettingsBackupSizeLimit(browser, origin) {
  const failures = [];
  const check = async (label, run) => {
    try {
      await run();
    } catch (error) {
      failures.push(`${label}: ${error.message}`);
    }
  };
  const localeMessages = async (locale) => JSON.parse(await fs.readFile(path.join(repoRoot, `shared/_locales/${locale}/messages.json`), "utf8"));
  const english = await localeMessages("en");
  const warningText = english.settingsImportExportLimitWarning.message;
  const screenshotDir = process.env.SURFACED_SMOKE_SCREENSHOTS || "";
  if (screenshotDir) await fs.mkdir(screenshotDir, { recursive: true });

  await check("compact export downloads at the limit, none over it, and imports again", async () => {
    const context = await browser.newContext({ viewport: { width: 900, height: 780 }, acceptDownloads: true });
    const popup = await context.newPage();
    await popup.goto(`${origin}/tools/capture/popup-harness.html?platform=desktop`, { waitUntil: "networkidle" });
    await waitForReady(popup);
    let downloads = 0;
    popup.on("download", () => { downloads += 1; });
    const replaceStored = (settings) => popup.evaluate(async (value) => (await browser.runtime.sendMessage({
      type: "SURFACED_SETTINGS_REPLACE",
      settings: value,
    })).ok, settings);
    const clickExport = () => popup.evaluate(() => document.getElementById("root").shadowRoot.querySelector("#settingsExport").click());

    const atLimit = settingsWithCompactExport(BACKUP_LIMIT);
    assert.equal(await replaceStored(atLimit), true);
    const downloadPromise = popup.waitForEvent("download");
    await clickExport();
    const download = await downloadPromise;
    const file = await readDownload(download);
    assert.match(download.suggestedFilename(), /^surfaced-settings-\d{4}-\d{2}-\d{2}\.json$/);
    assert.equal(file.length, BACKUP_LIMIT, "the compact file is exactly 262,144 bytes");
    const text = file.toString("utf8");
    assert.ok(text.startsWith('{"format":"surfaced-settings","formatVersion":1,"exportedAt":"'), "compact JSON in the usual field order");
    assert.ok(!text.endsWith("\n") && !text.includes("\n"), "no indentation or final newline");
    assert.deepEqual(JSON.parse(text).settings, atLimit);
    assert.equal(await popupStatus(popup), english.settingsExportSuccess.message);

    // One byte more does not fit even as compact JSON.
    assert.equal(await replaceStored(settingsWithCompactExport(BACKUP_LIMIT + 1)), true);
    await clickExport();
    await popup.waitForFunction((message) => document.getElementById("root").shadowRoot
      .querySelector(".status").textContent === message, english.settingsExportErrorTooLarge.message);
    assert.equal(downloads, 1, "the over-limit export makes no download");

    // The downloaded compact file imports again, unchanged and without a warning.
    const importPage = await openImportComparison(context, origin);
    await setImportFile(importPage, text, download.suggestedFilename());
    await waitForImportPreview(importPage);
    assert.equal(await importPage.locator("#importError").isHidden(), true);
    assert.equal((await exportLimitWarningState(importPage)).shown, false, "a compact export can be exported again");
    await importPage.locator("#replaceSettings").click();
    await importPage.waitForFunction(() => !document.getElementById("importSuccess").hidden);
    assert.deepEqual(await importStoredSettings(importPage), atLimit);
    await context.close();
  });

  await check("warning before confirmation, through a refused confirmation and review, and another file", async () => {
    const context = await browser.newContext({ viewport: { width: 900, height: 900 } });
    const page = await openImportComparison(context, origin);
    const showFile = async (source, name) => {
      await setImportFile(page, source, name);
      await page.waitForFunction((fileName) => !document.getElementById("importPreview").hidden
        && document.getElementById("backupFileName").textContent === fileName, name);
    };

    await showFile(exponentBackupSource(BACKUP_LIMIT - 1), "fits-again.json");
    assert.equal((await exportLimitWarningState(page)).shown, false, "262,143 bytes come back as exactly 262,144");

    await showFile(exponentBackupSource(BACKUP_LIMIT), "too-large-to-export.json");
    const expected = { shown: true, text: warningText, describedBy: "exportLimitWarningText", description: warningText };
    assert.deepEqual(await exportLimitWarningState(page), expected, "shown before confirmation");
    assert.equal(await page.locator("#importError").isHidden(), true, "the warning is not an error");
    assert.equal(await page.locator("#replaceSettings").isVisible(), true);
    const placement = await page.evaluate(() => {
      const warning = document.getElementById("exportLimitWarning");
      const error = document.createElement("p");
      error.className = "message message--error";
      document.querySelector(".import-card").append(error);
      const errorStyle = getComputedStyle(error);
      const warningStyle = getComputedStyle(warning);
      const result = {
        beforeActions: warning.nextElementSibling?.classList.contains("actions") === true,
        distinctBorder: warningStyle.borderTopColor !== errorStyle.borderTopColor,
        distinctBackground: warningStyle.backgroundColor !== errorStyle.backgroundColor,
        inkText: getComputedStyle(document.getElementById("exportLimitWarningText")).color
          === getComputedStyle(document.getElementById("previewTitle")).color,
        iconHidden: warning.querySelector("svg")?.getAttribute("aria-hidden"),
      };
      error.remove();
      return result;
    });
    assert.deepEqual(placement, { beforeActions: true, distinctBorder: true, distinctBackground: true, inkText: true, iconHidden: "true" });

    // Keyboard: the warning adds no stop between the heading and Replace settings.
    await page.locator("#previewTitle").focus();
    const stops = [];
    for (let step = 0; step < 8 && stops.at(-1) !== "replaceSettings"; step += 1) {
      await page.keyboard.press("Tab");
      stops.push(await page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName));
    }
    assert.equal(stops.at(-1), "replaceSettings", `Tab reaches Replace settings (${stops.join(", ")})`);
    assert.ok(!stops.some((id) => id.startsWith("exportLimitWarning")), "the warning is not a tab stop");

    // A popup edit, then a confirmation refused for it: the comparison is
    // read again and the warning stays with the backup.
    await page.evaluate(() => browser.runtime.sendMessage({ type: "SURFACED_SETTINGS_UPDATE", patch: { scrollNotifierThreshold: 9 } }));
    await page.locator("#replaceSettings").click();
    await page.waitForFunction(() => document.getElementById("changeThresholdBefore").textContent === "9 screens");
    assert.equal(await page.locator("#reviewComparison").isVisible(), true);
    assert.deepEqual(await exportLimitWarningState(page), expected, "after the refused confirmation");
    await page.locator("#reviewComparison").click();
    assert.deepEqual(await exportLimitWarningState(page), expected, "after review");

    // Another, ordinary backup removes it.
    await showFile(JSON.stringify(importEnvelope()), "ordinary.json");
    assert.deepEqual(await exportLimitWarningState(page), { shown: false, text: "", describedBy: null, description: null });

    // The warning never blocks an explicit confirmation.
    await showFile(exponentBackupSource(BACKUP_LIMIT), "too-large-to-export.json");
    assert.deepEqual(await exportLimitWarningState(page), expected, "shown again for the same backup");
    await page.locator("#replaceSettings").click();
    await page.waitForFunction(() => !document.getElementById("importSuccess").hidden);
    const stored = await importStoredSettings(page);
    assert.equal(stored.scrollNotifierThreshold, 1000);
    assert.equal(stored.scrollNotifierText, JSON.parse(exponentBackupSource(BACKUP_LIMIT)).settings.scrollNotifierText);
    assert.equal((await exportLimitWarningState(page)).shown, false, "cleared after the import");
    await context.close();
  });

  const layouts = [
    { width: 320, colorScheme: "light", locale: "en-US", messages: "en" },
    { width: 320, colorScheme: "dark", locale: "en-US", messages: "en" },
    { width: 320, colorScheme: "light", locale: "pl-PL", messages: "pl" },
    { width: 320, colorScheme: "dark", locale: "fr-FR", messages: "fr" },
    { width: 900, colorScheme: "light", locale: "en-US", messages: "en" },
    { width: 900, colorScheme: "dark", locale: "pl-PL", messages: "pl" },
  ];
  for (const layout of layouts) {
    const name = `${layout.width}px ${layout.colorScheme} ${layout.locale}`;
    await check(name, async () => {
      const context = await browser.newContext({ viewport: { width: layout.width, height: 900 }, colorScheme: layout.colorScheme });
      const page = await openImportComparison(context, origin, { locale: layout.locale });
      await setImportFile(page, exponentBackupSource(BACKUP_LIMIT), `kopia-ustawień-${"przed-wyjazdem-".repeat(3)}.json`);
      await waitForImportPreview(page);
      const messages = await localeMessages(layout.messages);
      assert.equal((await exportLimitWarningState(page)).text, messages.settingsImportExportLimitWarning.message);
      const overflow = await importOverflow(page);
      assert.ok(overflow.scroll <= overflow.client && overflow.offenders.length === 0,
        `no horizontal overflow (${overflow.scroll}px in ${overflow.client}px; ${overflow.offenders.slice(0, 5).join(", ")})`);
      const box = await page.evaluate(() => {
        const warning = document.getElementById("exportLimitWarning").getBoundingClientRect();
        const icon = document.querySelector("#exportLimitWarning svg").getBoundingClientRect();
        const text = document.getElementById("exportLimitWarningText").getBoundingClientRect();
        const preview = document.getElementById("importPreview").getBoundingClientRect();
        return { warningWidth: warning.width, previewWidth: preview.width, icon: icon.width, textRight: text.right, warningRight: warning.right };
      });
      assert.ok(Math.abs(box.warningWidth - box.previewWidth) < 1, `the warning spans the preview (${box.warningWidth} vs ${box.previewWidth})`);
      assert.ok(box.icon >= 16 && box.textRight <= box.warningRight, "icon visible and text inside the box");
      if (screenshotDir) {
        await page.locator("#exportLimitWarning").scrollIntoViewIfNeeded();
        await page.screenshot({
          path: path.join(screenshotDir, `export-limit-warning-${layout.width}-${layout.colorScheme}-${layout.locale}.png`),
          fullPage: true,
        });
      }
      await context.close();
    });
  }

  assert.deepEqual(failures, [], `backup size limit:\n  ${failures.join("\n  ")}`);
}

async function openStoreScene(browser, origin, scene) {
  const page = await browser.newPage(capturePageOptions(scene));
  await installClosedShadowProbe(page);
  await page.goto(`${origin}${scene.page}?${new URLSearchParams(scene.params)}`, { waitUntil: "networkidle" });
  await waitForReady(page);
  if (scene.params.accent && !scene.params.motion) {
    const { title, accent, subtitle } = scene.params;
    const caption = await page.evaluate(() => {
      const heading = document.querySelector("h1");
      const support = document.querySelector("#copySubtitle, .capture-copy__subtitle, body > p");
      const copy = document.getElementById("copyPanel");
      const product = document.querySelector(".stage__product");
      return {
        title: heading.textContent,
        subtitle: support.textContent,
        fits: [heading, support].every(el => el.scrollWidth <= el.clientWidth)
          && (!copy || (copy.getBoundingClientRect().right <= product.getBoundingClientRect().left
            && copy.getBoundingClientRect().bottom < 570)),
      };
    });
    assert.deepEqual(caption, { title: `${title} ${accent}`, subtitle, fits: true }, scene.output);
  }
  return page;
}

async function testReminderContext(browser, origin, locale) {
  const scene = getStaticScene("desktop-reminder-context", locale);
  const page = await openStoreScene(browser, origin, scene);
  const messages = JSON.parse(await fs.readFile(path.join(repoRoot, `shared/_locales/${locale}/messages.json`), "utf8"));
  const rendered = await page.evaluate(() => {
    const { state, runtimeMessages } = window.__SURFACED_CAPTURE__;
    const host = document.getElementById("surfaced-notification-host");
    const card = window.__surfacedTestShadowRoots.get(host).querySelector(".notification");
    const message = card.querySelector(".notification__title");
    const { x, y, width, height } = card.getBoundingClientRect();
    const title = document.querySelector(".capture-copy__title");
    const subtitle = document.querySelector(".capture-copy__subtitle");
    const lines = (el) => Math.round(el.clientHeight / parseFloat(getComputedStyle(el).lineHeight));
    // The font extends beyond the headline's line box. Check the actual text
    // against the available space between the brand and the waterline.
    const textBox = (el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getBoundingClientRect();
    };
    const heading = textBox(title);
    const support = textBox(subtitle);
    const brand = document.querySelector(".capture-copy__eyebrow");
    const mark = brand.querySelector("img");
    return {
      lang: document.documentElement.lang,
      caption: [title.textContent, subtitle.textContent],
      feed: [...document.querySelector(".feed-shell article").children].map(el => el.textContent),
      lines: [lines(title), lines(subtitle), lines(message)],
      icon: mark.complete && mark.naturalWidth > 0,
      accent: getComputedStyle(title.querySelector("strong")).color,
      captionFits: brand.getBoundingClientRect().bottom <= heading.top && heading.bottom <= support.top
        && support.bottom < document.querySelector(".capture-copy").getBoundingClientRect().bottom,
      overflow: [title, subtitle, message].some(el => el.scrollWidth > el.clientWidth)
        || message.scrollHeight > message.clientHeight + 1,
      threshold: state.storage.scrollNotifierThreshold,
      screens: window.scrollY / window.innerHeight,
      badge: runtimeMessages.filter(m => m.type === "SCROLL_DEPTH").at(-1)?.value,
      depth: Number(card.dataset.depth),
      litChevrons: card.querySelectorAll(".notification__chevron--lit").length,
      opacity: getComputedStyle(card).opacity,
      box: [x, y, width, height],
      text: message.textContent,
      dismiss: card.querySelector("button.notification__close").getAttribute("aria-label"),
      water: card.querySelectorAll(".notification__water").length,
      layers: [...card.querySelectorAll(".notification__water > svg")].map(svg => ({
        visible: svg.getBoundingClientRect().height > 0 && Number(getComputedStyle(svg).opacity) > 0,
        animation: getComputedStyle(svg).animationName,
      })),
    };
  });
  const image = await page.screenshot();
  await page.close();
  assert.deepEqual([image.readUInt32BE(16), image.readUInt32BE(20)], [1280, 800]);
  const { title, accent, subtitle, feedMeta, feedTitle, feedCopy } = scene.params;
  assert.deepEqual(rendered, {
    lang: locale,
    caption: [`${title} ${accent}`, subtitle],
    feed: [feedMeta, feedTitle, feedCopy],
    lines: [1, 2, 1],
    icon: true,
    accent: "rgb(8, 124, 145)",
    captionFits: true,
    overflow: false,
    threshold: 7, screens: 7, badge: 7,
    depth: 1, litChevrons: 1, opacity: "1",
    box: [60, 326, 520, 54],
    text: messages.defaultNotificationText.message,
    dismiss: messages.ariaNotificationDismiss.message,
    water: 1,
    layers: [{ visible: true, animation: "none" }, { visible: true, animation: "none" }],
  }, `S1 ${locale} shows the localized first reminder at rest after seven screens`);
}

async function renderedDepth(browser, origin, scene) {
  const page = await openStoreScene(browser, origin, scene);
  const depth = await page.evaluate(() => {
    const host = document.getElementById("surfaced-notification-host");
    const card = host && window.__surfacedTestShadowRoots.get(host).querySelector(".notification");
    return card ? Number(card.dataset.depth) : 0;
  });
  await page.close();
  return depth;
}

async function renderedPopupScene(browser, origin, scene) {
  const page = await openStoreScene(browser, origin, scene);
  const state = await page.evaluate(() => {
    const root = document.getElementById("root").shadowRoot;
    const popupWindow = document.getElementById("popupScreen").getBoundingClientRect();
    const header = root.querySelector(".header").getBoundingClientRect();
    const footer = root.querySelector(".footer").getBoundingClientRect();
    const preview = root.querySelector(".preview-block .notification").getBoundingClientRect();
    const site = root.querySelector("#siteSettingsManager").closest(".section").getBoundingClientRect();
    const editor = root.querySelector("#notificationText").closest(".section").getBoundingClientRect();
    const pause = root.querySelector(".pause-row").getBoundingClientRect();
    const bottom = Math.min(footer.top, popupWindow.bottom);
    return {
      lang: document.documentElement.lang,
      explainer: root.querySelector(".header-description span").textContent,
      global: root.querySelector("#globalThresholdValue").value,
      local: root.querySelector("#siteThresholdValue").value,
      siteFits: site.top >= header.bottom && site.bottom <= bottom && pause.top >= bottom - 2,
      editorFits: editor.top >= header.bottom && editor.bottom <= bottom && pause.bottom <= header.bottom + 1,
      previewText: root.querySelector(".preview-block .notification__title").textContent,
      field: root.querySelector("#notificationText").value,
      focused: root.activeElement?.className ?? null,
      managerExpanded: root.querySelector("[aria-controls='siteSettingsManager']").getAttribute("aria-expanded"),
      customThresholdVisible: !root.querySelector(".site-override-panel").hidden,
      stageBackground: getComputedStyle(document.body).backgroundColor,
      popupBackground: getComputedStyle(root.querySelector(".shell")).backgroundColor,
      windowInsideFrame: popupWindow.top >= 0 && popupWindow.bottom <= window.innerHeight
        && popupWindow.left >= 0 && popupWindow.right <= window.innerWidth,
      previewInsideWindow: preview.top >= header.bottom && preview.bottom <= footer.top,
    };
  });
  await page.close();
  return state;
}

async function testGallery(browser, origin, locale) {
  const scene = name => getStaticScene(name, locale);
  const messages = JSON.parse(await fs.readFile(path.join(repoRoot, `shared/_locales/${locale}/messages.json`), "utf8"));
  const unit = { en: "screens", pl: "ekranów", fr: "écrans" }[locale];

  for (const name of ["reminder-depths", "chrome-small-promo-tile"]) {
    const page = await openStoreScene(browser, origin, scene(name));
    const cards = await page.evaluate(() => [...document.querySelectorAll(".notification")].map(card => {
      const title = card.querySelector(".notification__title");
      const box = card.getBoundingClientRect();
      return {
        label: card.parentElement.querySelector(".depths__label")?.textContent ?? null,
        text: title.textContent,
        depth: Number(card.dataset.depth),
        lit: card.querySelectorAll(".notification__chevron--lit").length,
        layers: card.querySelectorAll(".notification__water svg").length,
        interactive: card.querySelectorAll("button, a, [role='status']").length,
        fits: box.top > 0 && box.bottom < innerHeight && box.left > 0 && box.right < innerWidth
          && title.scrollHeight <= title.clientHeight + 1 && title.scrollWidth <= title.clientWidth,
        lines: Math.round(title.clientHeight / parseFloat(getComputedStyle(title).lineHeight)),
      };
    }));
    const depths = name === "reminder-depths";
    const keys = depths ? ["defaultNotificationText", "notificationMid", "notificationDeep"] : ["defaultNotificationText"];
    assert.equal(cards.length, keys.length);
    for (const [i, key] of keys.entries()) {
      const { lines, ...card } = cards[i];
      assert.ok(lines >= 1 && lines <= (depths && locale === "en" ? 1 : 2), `${locale} ${name} card ${i} lines: ${lines}`);
      assert.deepEqual(card, {
        label: depths ? `${7 * (i + 1)} ${unit}` : null, text: messages[key].message,
        depth: i + 1, lit: i + 1, layers: 2, interactive: 0, fits: true,
      }, `${locale} ${name} renders the real localized reminder`);
    }
    await page.close();
  }

  const site = await renderedPopupScene(browser, origin, scene("desktop-site-settings"));
  const preview = scene("desktop-custom-preview");
  const editor = await renderedPopupScene(browser, origin, preview);
  const android = await renderedPopupScene(browser, origin, scene("android-popup"));
  for (const popup of [site, editor, android]) {
    assert.equal(popup.lang, locale);
    assert.equal(popup.explainer, messages.popupExplainer.message);
    assert.equal(popup.managerExpanded, "false");
    assert.equal(popup.focused, null);
    assert.equal(popup.windowInsideFrame, true);
    assert.equal(popup.global, "7");
  }
  assert.ok(site.customThresholdVisible && site.siteFits, `${locale} S3 site section fits`);
  assert.equal(site.local, locale === "en" ? "11.5" : "11,5");
  assert.ok(editor.editorFits && editor.previewInsideWindow, `${locale} S4 shows the complete editor and no preceding controls`);
  assert.equal(editor.field, preview.params.text);
  assert.equal(editor.previewText, editor.field);
  assert.ok(android.siteFits, `${locale} S5 site section fits`);
  assert.notEqual(android.popupBackground, site.popupBackground);
  assert.equal(android.stageBackground, site.stageBackground);
}

async function testKeepScrolling(browser, origin) {
  const scene = MOTION_SCENES["anim-keep-scrolling"];
  const page = await openStoreScene(browser, origin, scene);
  const transitions = [];
  await scene.play(page, 40, async (_, { screens, badge }) => {
    const state = await page.evaluate(() => {
      const host = document.getElementById("surfaced-notification-host");
      const card = host && window.__surfacedTestShadowRoots.get(host).querySelector(".notification");
      return {
        depth: card ? Number(card.dataset.depth) : 0,
        lit: card?.querySelectorAll(".notification__chevron--lit").length ?? 0,
        caption: document.querySelector(".capture-copy__title strong").textContent,
      };
    });
    assert.equal(state.lit, state.depth);
    assert.equal(state.caption, `${screens} screens`);
    if (transitions.at(-1)?.depth !== state.depth) transitions.push({ screens, badge, depth: state.depth });
  });
  assert.deepEqual(transitions, [
    { screens: 4, badge: 0, depth: 0 },
    { screens: 7, badge: 7, depth: 1 },
    { screens: 7, badge: 7, depth: 0 },
    { screens: 14, badge: 14, depth: 2 },
  ], "The click dismisses just the first level, then the same tab earns the second");
  await page.close();
}

// Store scenes must show what they claim, so this reads what each one rendered
// under the capture tool's own page options, not the scene's parameters.
async function testStoreScenes(browser, origin) {
  for (const locale of ["en", "pl", "fr"]) {
    await testReminderContext(browser, origin, locale);
    await testGallery(browser, origin, locale);
  }

  await testKeepScrolling(browser, origin);

  const social = await openStoreScene(browser, origin, STATIC_SCENES["github-social-preview"]);
  assert.ok(await social.evaluate(() => {
    const brand = document.querySelector(".capture-copy__eyebrow");
    const title = document.querySelector(".capture-copy__title");
    const size = el => parseFloat(getComputedStyle(el).fontSize);
    return brand.textContent === "Surfaced" && size(brand) > size(title)
      && document.querySelector(".capture-copy__subtitle").getBoundingClientRect().bottom
        < document.querySelector(".capture-copy").getBoundingClientRect().bottom
      && scrollY === 7 * innerHeight && !!document.getElementById("surfaced-notification-host");
  }), "The brand leads the GitHub preview and the reminder is visible");
  await social.close();

  const depthAnimation = MOTION_SCENES["anim-reminder-depth"];
  for (const [name, scene] of [
    ["s1", STATIC_SCENES["desktop-reminder-context"]],
    ["the last depth animation frame", depthAnimation.build(1)],
  ]) {
    const page = await openStoreScene(browser, origin, scene);
    assert.deepEqual(await page.evaluate(() => {
      const filterOf = (element) => getComputedStyle(element).filter;
      return {
        pageBlurred: filterOf(document.querySelector(".article-shell, .feed-shell")) !== "none",
        copy: filterOf(document.querySelector(".capture-copy")),
        reminder: filterOf(document.getElementById("surfaced-notification-host")),
      };
    }), { pageBlurred: true, copy: "none", reminder: "none" }, `${name} softens only the placeholder page`);
    await page.close();
  }

  const backdropPage = await openStoreScene(browser, origin, STATIC_SCENES["promo-tile-backdrop"]);
  assert.equal(
    await backdropPage.evaluate(() => document.querySelector(".capture-copy").hidden),
    true,
    "the promo tile backdrop carries no caption for the tile to crop"
  );
  await backdropPage.close();

  const firstFramePage = await openStoreScene(browser, origin, depthAnimation.build(0));
  assert.notEqual(
    await firstFramePage.evaluate(() => getComputedStyle(document.querySelector(".feed-shell")).filter),
    "none",
    "the depth animation keeps the page soft before the first reminder, so the blur does not start with it"
  );
  await firstFramePage.close();

  const depths = [];
  for (let frame = 0; frame < depthAnimation.frames; frame += 1) {
    depths.push(await renderedDepth(browser, origin, depthAnimation.build(frame / (depthAnimation.frames - 1))));
  }
  assert.equal(depths[0], 0, "the depth animation starts before the first reminder");
  assert.deepEqual(depths, [...depths].sort(), `the depth animation only goes deeper: ${depths}`);
  for (const zone of [1, 2, 3]) {
    assert.ok(depths.filter((depth) => depth === zone).length >= 3, `the depth animation holds zone ${zone}: ${depths}`);
  }

  const savedSites = await renderedPopupScene(browser, origin, STATIC_SCENES["site-settings-list"]);
  assert.equal(savedSites.managerExpanded, "true");
  assert.equal(savedSites.focused, null, "the open manager leaves no focus ring in the scene");
}

async function testFrenchLocalization(browser, origin) {
  const reminderMessages = {
    shallow: "Vous voilà déjà bien loin. Remontez prendre l’air.",
    mid: "Vous continuez ? Vous êtes maintenant bien loin dans le fil.",
    deep: "Vous êtes ici depuis un moment. Il est temps de remonter.",
  };
  for (const [zone, expectedMessage] of Object.entries(reminderMessages)) {
    const reminderPage = await browser.newPage({ viewport: { width: 360, height: 640 } });
    await installClosedShadowProbe(reminderPage);
    await reminderPage.goto(`${origin}/fixtures/marketing/long-article.html?threshold=1&zone=${zone}&locale=fr-FR`, {
      waitUntil: "networkidle",
    });
    await waitForReady(reminderPage);
    await reminderPage.waitForFunction(() => document.getElementById("surfaced-notification-host"));
    const reminderCopy = await reminderPage.evaluate(() => {
      const host = document.getElementById("surfaced-notification-host");
      const root = window.__surfacedTestShadowRoots.get(host);
      return {
        message: root.querySelector(".notification__title").textContent,
        dismiss: root.querySelector(".notification__close").getAttribute("aria-label"),
      };
    });
    assert.deepEqual(reminderCopy, {
      message: expectedMessage,
      dismiss: "Fermer ce rappel",
    });
    await reminderPage.close();
  }

  for (const platform of ["desktop", "android"]) {
    const popupPage = await browser.newPage({ viewport: { width: platform === "android" ? 360 : 1280, height: 900 } });
    await popupPage.goto(`${origin}/tools/capture/popup-harness.html?platform=${platform}&locale=fr-FR&tab=https%3A%2F%2Fexample.com%2F`, {
      waitUntil: "networkidle",
    });
    await waitForReady(popupPage);
    const popupCopy = await popupPage.evaluate(() => {
      const root = document.getElementById("root").shadowRoot;
      const shell = root.querySelector(".shell");
      return {
        lang: document.documentElement.lang,
        thresholdTitle: root.querySelector("#globalThresholdValue").getAttribute("aria-label"),
        site: root.querySelector("#siteEnabled").closest("section").querySelector(".section__title").textContent,
        pause: root.querySelector(".pause-action").textContent,
        exportAction: root.querySelector("#settingsExport").textContent,
        previewSubtitle: root.querySelector(".preview-block .notification__sub"),
        previewInteractive: root.querySelectorAll(".preview-block button, .preview-block [role='status']").length,
        scrollWidth: shell.scrollWidth,
        clientWidth: shell.clientWidth,
      };
    });
    assert.deepEqual(popupCopy, {
      lang: "fr-FR",
      thresholdTitle: "Valeur du seuil du premier rappel",
      site: "Ce site : example.com",
      pause: "Mettre en pause jusqu’au redémarrage du navigateur",
      exportAction: "Exporter les paramètres",
      previewSubtitle: null,
      previewInteractive: 0,
      scrollWidth: popupCopy.clientWidth,
      clientWidth: popupCopy.clientWidth,
    });
    await popupPage.close();
  }

  const importPage = await browser.newPage({ viewport: { width: 900, height: 780 } });
  await importPage.goto(`${origin}/tools/capture/settings-import-harness.html?locale=fr-FR`, {
    waitUntil: "networkidle",
  });
  await waitForReady(importPage);
  for (const [threshold, expected] of [
    [1, "1 écran"],
    [2, "2 écrans"],
    [0.004, "0,004 écran"],
    [5.254, "5,254 écrans"],
  ]) {
    await setImportFile(importPage, JSON.stringify(importEnvelope({ scrollNotifierThreshold: threshold })));
    await waitForImportPreview(importPage);
    assert.equal(await importPage.locator("#changeThresholdAfter").textContent(), expected);
    assert.equal(await importPage.locator("#replaceSettings").textContent(), "Remplacer les paramètres");
    await importPage.locator("#cancelImport").click();
  }
  await setImportFile(importPage, "{ invalid JSON");
  await importPage.waitForFunction(() => !document.getElementById("importError").hidden);
  assert.match(await importPage.locator("#importError").textContent(), /JSON valide/);
  await importPage.close();
}

// ── Threshold schedule: the three reminder levels in the popup ─────────────
// The popup shows the three reminder levels once, below the threshold that
// applies on the current page, says which threshold that is, and says in words
// when no reminder can appear now. Drafts update the levels without writing.
const SCHEDULE_COPY = Object.freeze({
  "pl-PL": {
    describe: (list, unit) => `Progi przypomnień: ${list} ${unit}.`,
    siteDefault: "Na tej stronie obowiązuje próg domyślny.",
    siteCustom: "Ta strona ma własny próg przypomnień.",
    siteOff: "Przypomnienia na tej stronie są wyłączone.",
    role: "Próg domyślny dla pozostałych stron.",
    header: "Dyskretne przypomnienie, gdy przewijasz zbyt daleko.",
    headerOff: "Przypomnienia wyłączone. Nadal możesz zmieniać ustawienia.",
    fallback: "Następne przypomnienia: 2× i 3× tej wartości.",
    globalSwitch: "Włącz rozszerzenie globalnie",
    seven: { values: ["7", "14", "21"], unit: "ekranów", list: "7, 14 i 21" },
    custom: { values: ["5,5", "11", "16,5"], unit: "ekranu", list: "5,5, 11 i 16,5" },
  },
  "en-US": {
    describe: (list, unit) => `Reminder thresholds: ${list} ${unit}.`,
    siteDefault: "This site uses the default threshold.",
    siteCustom: "This site has its own reminder threshold.",
    siteOff: "Reminders are off on this site.",
    role: "Default threshold for other sites.",
    header: "A gentle reminder when you scroll too far.",
    headerOff: "Reminders off. You can still change settings.",
    fallback: "Later reminders: 2× and 3× this value.",
    globalSwitch: "Enable extension globally",
    seven: { values: ["7", "14", "21"], unit: "screens", list: "7, 14, and 21" },
    custom: { values: ["5.5", "11", "16.5"], unit: "screens", list: "5.5, 11, and 16.5" },
  },
  "fr-FR": {
    describe: (list, unit) => `Seuils de rappel : ${list} ${unit}.`,
    siteDefault: "Ce site utilise le seuil par défaut.",
    siteCustom: "Ce site a son propre seuil de rappel.",
    siteOff: "Les rappels sont désactivés sur ce site.",
    role: "Seuil par défaut des autres sites.",
    header: "Un rappel discret lorsque vous faites défiler trop loin.",
    headerOff: "Rappels désactivés. Vous pouvez toujours modifier les paramètres.",
    fallback: "Rappels suivants : 2× et 3× cette valeur.",
    globalSwitch: "Activer l’extension globalement",
    seven: { values: ["7", "14", "21"], unit: "écrans", list: "7, 14 et 21" },
    custom: { values: ["5,5", "11", "16,5"], unit: "écrans", list: "5,5, 11 et 16,5" },
  },
});

const SCHEDULE_PL = SCHEDULE_COPY["pl-PL"];

async function scheduleState(page) {
  return page.evaluate(() => {
    const root = document.getElementById("root").shadowRoot;
    const shown = (element) => Boolean(element) && !element.closest("[hidden]") && element.getClientRects().length > 0;
    const clean = (text) => (text ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
    const view = (id) => {
      const element = root.getElementById(id);
      const levels = element.querySelector(".threshold-schedule__levels");
      const fallback = element.querySelector(".threshold-schedule__fallback");
      const tops = new Set([...element.querySelectorAll(".threshold-schedule__level")]
        .map((level) => Math.round(level.getBoundingClientRect().top)));
      return {
        shown: shown(element),
        active: element.dataset.active,
        levelsShown: shown(levels),
        values: [...element.querySelectorAll(".threshold-schedule__value")].map((value) => clean(value.textContent)),
        unit: clean(element.querySelector(".threshold-schedule__unit").textContent),
        lit: [...element.querySelectorAll(".depth-mark__icon")].map((icon) => icon.querySelectorAll(".depth-mark__chevron--lit").length),
        iconsHidden: [...element.querySelectorAll(".depth-mark__icon")].every((icon) => icon.closest("[aria-hidden='true']")),
        levelsAriaHidden: levels.getAttribute("aria-hidden"),
        fallback: shown(fallback) ? clean(fallback.textContent) : null,
        fallbackAriaHidden: fallback.getAttribute("aria-hidden"),
        description: clean(root.getElementById(`${id}Description`).textContent),
        rows: shown(levels) ? tops.size : 0,
        overflows: element.scrollWidth > element.clientWidth + 1,
      };
    };
    const header = root.querySelector(".header-description");
    const globalInput = root.getElementById("globalThresholdValue");
    const siteInput = root.getElementById("siteThresholdValue");
    const siteSection = root.getElementById("siteEnabled").closest(".section");
    const siteDescription = siteSection.querySelector(".section__description");
    const role = root.getElementById("globalThresholdRole");
    const settings = root.querySelector(".persistent-settings");
    return {
      global: view("globalThresholdSchedule"),
      site: view("siteThresholdSchedule"),
      visibleSchedules: [...root.querySelectorAll(".threshold-schedule")].filter(shown).length,
      globalValue: globalInput.value,
      siteValue: siteInput.value,
      globalEffective: globalInput.closest(".threshold-control").dataset.effective,
      siteEffective: siteInput.closest(".threshold-control").dataset.effective,
      globalColor: getComputedStyle(globalInput).color,
      siteColor: getComputedStyle(siteInput).color,
      globalDescribedBy: globalInput.getAttribute("aria-describedby"),
      siteDescribedBy: siteInput.getAttribute("aria-describedby"),
      role: shown(role) ? clean(role.textContent) : null,
      siteDescription: shown(siteDescription) ? clean(siteDescription.textContent) : null,
      siteNoteShown: shown(root.querySelector(".site-note")),
      header: clean([...header.children].filter(shown).map((child) => child.textContent).join(" ")),
      headerOffShown: shown(root.querySelector(".header-status")),
      globalSwitchName: root.getElementById("enabled").getAttribute("aria-label"),
      liveRegions: root.querySelectorAll(
        ".threshold-schedule[aria-live], .threshold-schedule [aria-live], .threshold-role[aria-live], .header-description[aria-live]"
      ).length,
      settingsOpacity: getComputedStyle(settings).opacity,
      settingsFilter: getComputedStyle(settings).filter,
      settingsInlineStyle: settings.getAttribute("style") || "",
    };
  });
}

// WCAG contrast of each element's text over its composited background,
// including any opacity or filter on the way up.
async function scheduleContrast(page, selectors) {
  return page.evaluate((list) => {
    const root = document.getElementById("root").shadowRoot;
    const parse = (color) => {
      const parts = color.match(/rgba?\(([^)]+)\)/)[1].split(/[,\s/]+/).filter(Boolean).map(Number);
      return [parts[0], parts[1], parts[2], parts[3] ?? 1];
    };
    const over = (fg, bg) => [0, 1, 2].map((index) => fg[index] * fg[3] + bg[index] * (1 - fg[3])).concat(1);
    const luminance = ([r, g, b]) => {
      const channel = (value) => {
        const v = value / 255;
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    const chain = (element) => {
      const nodes = [];
      for (let node = element; node && node.nodeType === 1; node = node.parentElement || node.getRootNode().host) {
        nodes.push(node);
      }
      return nodes;
    };
    return Object.fromEntries(list.map((selector) => {
      const element = root.querySelector(selector);
      const nodes = chain(element);
      let background = [255, 255, 255, 1];
      for (let index = nodes.length - 1; index >= 0; index -= 1) {
        const color = parse(getComputedStyle(nodes[index]).backgroundColor);
        if (color[3] > 0) background = over(color, background);
      }
      const foreground = over(parse(getComputedStyle(element).color), background);
      const [light, dark] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
      return [selector, {
        ratio: Math.round(((light + 0.05) / (dark + 0.05)) * 100) / 100,
        opacity: nodes.reduce((product, node) => product * Number(getComputedStyle(node).opacity), 1),
        filtered: nodes.some((node) => getComputedStyle(node).filter !== "none"),
      }];
    }));
  }, selectors);
}

async function waitForPopupChecks(page) {
  await page.waitForFunction(() => {
    const root = document.getElementById("root").shadowRoot;
    return root.querySelector(".session-section").dataset.state !== "loading"
      && root.querySelector(".permission-section").getAttribute("aria-busy") === "false";
  });
}

function assertSchedule(view, expected, copy, label) {
  assert.deepEqual(
    { shown: view.shown, levelsShown: view.levelsShown, values: view.values, unit: view.unit },
    { shown: true, levelsShown: true, values: expected.values, unit: expected.unit },
    `${label}: the levels`
  );
  assert.equal(view.description, copy.describe(expected.list, expected.unit), `${label}: the levels in words`);
}

async function scheduleLocalesAndPlacement(browser, origin, platform) {
  for (const [locale, copy] of Object.entries(SCHEDULE_COPY)) {
    const label = `${platform} ${locale}`;
    const page = await openThresholdPopup(browser, origin, platform, { locale });
    let state = await scheduleState(page);
    assertSchedule(state.global, copy.seven, copy, `${label} global`);
    assert.deepEqual(state.global.lit, [1, 2, 3], `${label}: each level lights one more chevron`);
    assert.equal(state.global.iconsHidden, true, `${label}: the icons are decorative`);
    assert.deepEqual([state.global.levelsAriaHidden, state.global.fallbackAriaHidden], ["true", "true"], `${label}: only the words are announced`);
    assert.equal(state.global.active, "true", `${label}: reminders can appear`);
    assert.equal(state.global.rows, 1, `${label}: one row`);
    assert.equal(state.visibleSchedules, 1, `${label}: one schedule`);
    assert.deepEqual([state.globalEffective, state.siteEffective, state.role], ["true", "false", null], `${label}: the global value applies`);
    assert.equal(state.globalDescribedBy, "globalThresholdScheduleDescription", `${label}: the field is described by its levels`);
    assert.equal(state.siteDescription, copy.siteDefault, `${label}: the site follows the default`);
    assert.deepEqual([state.header, state.headerOffShown], [copy.header, false], `${label}: the usual explainer`);
    assert.equal(state.liveRegions, 0, `${label}: nothing here is a live region`);
    await page.close();

    for (const [kind, overrides, expected] of [
      ["custom", "current.example:5.5;tiny.example:0.004", copy.custom],
      ["equal", "current.example:7", copy.seven],
    ]) {
      const overridePage = await openThresholdPopup(browser, origin, platform, { locale, siteOverrides: overrides });
      state = await scheduleState(overridePage);
      assertSchedule(state.site, expected, copy, `${label} ${kind} site`);
      assert.equal(state.global.shown, false, `${label} ${kind}: no global schedule`);
      assert.equal(state.visibleSchedules, 1, `${label} ${kind}: exactly one schedule`);
      assert.deepEqual(
        [state.globalEffective, state.siteEffective, state.role, state.siteDescription],
        ["false", "true", copy.role, copy.siteCustom],
        `${label} ${kind}: the site's own value applies, even when it equals the global one`
      );
      assert.notEqual(state.globalColor, state.siteColor, `${label} ${kind}: only the value in effect keeps the accent`);
      assert.deepEqual(
        [state.globalDescribedBy, state.siteDescribedBy],
        ["globalThresholdRole", "siteThresholdScheduleDescription"],
        `${label} ${kind}: each field is described by its role`
      );
      assert.ok(!/\d/.test(state.role + state.siteDescription), `${label} ${kind}: the notes repeat no number`);
      await overridePage.close();
    }
  }
}

async function scheduleFollowsDrafts(browser, origin, platform) {
  const page = await openThresholdPopup(browser, origin, platform, { locale: "pl-PL" });
  const input = page.locator("#root").locator("#globalThresholdValue");
  const values = async () => (await scheduleState(page)).global.values;

  await input.focus();
  await page.keyboard.press("Control+A");
  await page.keyboard.type("1");
  assert.deepEqual(await values(), ["1", "2", "3"], `${platform}: the first digit of a draft`);
  assert.equal((await scheduleState(page)).global.unit, "ekrany", `${platform}: 3 takes its own form`);
  await page.waitForTimeout(150);
  await page.keyboard.type("2");
  assert.deepEqual(await values(), ["12", "24", "36"], `${platform}: a slowly typed draft`);
  let stored = await thresholdSnapshot(page);
  assert.deepEqual([stored.writes, stored.storedThreshold], [0, 7], `${platform}: a draft writes nothing`);

  await page.keyboard.press("Escape");
  assert.deepEqual([await values(), await input.inputValue()], [["7", "14", "21"], "7"], `${platform}: Escape restores the saved levels`);

  for (const invalid of ["0", "", "-3"]) {
    await typeThreshold(page, input, invalid);
    const state = await scheduleState(page);
    assert.deepEqual(state.global.values, ["7", "14", "21"], `${platform}: "${invalid}" keeps the saved levels`);
    assert.ok(!/NaN|Infinity|-/.test(state.global.description), `${platform}: "${invalid}" shows nothing misleading`);
  }
  await page.keyboard.press("Escape");

  await typeThreshold(page, input, "12");
  await page.keyboard.press("Enter");
  await settleThresholdWrites(page);
  stored = await thresholdSnapshot(page);
  assert.deepEqual([stored.storedThreshold, stored.writes, await values()], [12, 1, ["12", "24", "36"]], `${platform}: Enter commits`);

  await typeThreshold(page, input, "9");
  await page.keyboard.press("Tab");
  await settleThresholdWrites(page);
  stored = await thresholdSnapshot(page);
  assert.deepEqual([stored.storedThreshold, stored.writes, await values()], [9, 2, ["9", "18", "27"]], `${platform}: leaving the field commits`);

  await thresholdStepper(page, "globalThresholdValue", "increment").click();
  await settleThresholdWrites(page);
  stored = await thresholdSnapshot(page);
  const state = await scheduleState(page);
  assert.deepEqual(
    [stored.storedThreshold, stored.writes, state.global.values, state.global.unit],
    [9.5, 3, ["9,5", "19", "28,5"], "ekranu"],
    `${platform}: + commits and updates the levels`
  );
  await page.close();
}

async function scheduleWithOverrideDrafts(browser, origin, platform) {
  const page = await openThresholdPopup(browser, origin, platform, { locale: "pl-PL", siteOverrides: "current.example:5.5" });
  const root = page.locator("#root");
  const globalInput = root.locator("#globalThresholdValue");
  const siteInput = root.locator("#siteThresholdValue");

  await typeThreshold(page, globalInput, "20");
  let state = await scheduleState(page);
  assert.deepEqual(
    [state.site.values, state.global.shown, state.visibleSchedules],
    [SCHEDULE_PL.custom.values, false, 1],
    `${platform}: a global draft leaves the site's levels alone`
  );
  await page.keyboard.press("Escape");

  await typeThreshold(page, siteInput, "8");
  assert.deepEqual((await scheduleState(page)).site.values, ["8", "16", "24"], `${platform}: a site draft updates its levels`);
  assert.equal((await thresholdSnapshot(page)).writes, 0, `${platform}: and writes nothing`);
  await thresholdStepper(page, "siteThresholdValue", "increment").click();
  await settleThresholdWrites(page);
  state = await scheduleState(page);
  assert.deepEqual(
    [(await thresholdSnapshot(page)).storedOverride, state.site.values],
    [8.5, ["8,5", "17", "25,5"]],
    `${platform}: + steps from the site draft`
  );

  await root.locator("#siteOverrideEnabled").click();
  await settleThresholdWrites(page);
  state = await scheduleState(page);
  assertSchedule(state.global, SCHEDULE_PL.seven, SCHEDULE_PL, `${platform} override off`);
  assert.deepEqual(
    [state.site.shown, state.role, state.siteDescription, state.globalEffective, state.visibleSchedules],
    [false, null, SCHEDULE_PL.siteDefault, "true", 1],
    `${platform}: turning the site's value off returns to the global levels`
  );

  await root.locator("#siteOverrideEnabled").click();
  await settleThresholdWrites(page);
  state = await scheduleState(page);
  assertSchedule(state.site, SCHEDULE_PL.seven, SCHEDULE_PL, `${platform} override on`);
  assert.deepEqual(
    [state.global.shown, state.role, state.siteDescription, state.siteEffective],
    [false, SCHEDULE_PL.role, SCHEDULE_PL.siteCustom, "true"],
    `${platform}: turning it on starts from the global value`
  );
  await page.close();
}

async function scheduleAcrossManagerImportsAndFailures(browser, origin, platform) {
  const page = await openThresholdPopup(
    browser,
    origin,
    platform,
    { locale: "pl-PL", siteOverrides: "current.example:5.5;tiny.example:0.004;a.example:9;b.example:10" },
    { probe: true }
  );
  const root = page.locator("#root");
  await takeManagerRows(page);
  await typeThreshold(page, root.locator("#siteThresholdValue"), "15");
  await page.keyboard.press("Escape");
  await typeThreshold(page, root.locator("#globalThresholdValue"), "15");
  await page.keyboard.press("Escape");
  assert.deepEqual(await takeManagerRows(page), NO_MANAGER_ROWS, `${platform}: updating the levels builds no manager rows`);

  await manageSitesButton(page).click();
  await takeManagerRows(page);
  await managerControl(page, "current.example", "edit-threshold").click();
  await managerControl(page, "current.example", "override-input").fill("6");
  await managerControl(page, "current.example", "save-override").click();
  await settleThresholdWrites(page);
  let state = await scheduleState(page);
  assert.deepEqual([state.siteValue, state.site.values], ["6", ["6", "12", "18"]], `${platform}: a manager edit of this site`);
  const rows = await takeManagerRows(page);
  assert.ok(rows.createdRows <= 2 && rows.createdEmpty === 0, `${platform}: the manager still rebuilds only the edited row (${JSON.stringify(rows)})`);
  await managerCloseButton(page).click();

  await importInHarness(page, importedSnapshot({ scrollNotifierSiteOverrides: {} }));
  await settleThresholdWrites(page);
  state = await scheduleState(page);
  assert.deepEqual(
    [state.global.values, state.global.unit, state.site.shown, state.siteDescription],
    [["20,5", "41", "61,5"], "ekranu", false, SCHEDULE_PL.siteDefault],
    `${platform}: an import shows its global levels`
  );
  await importInHarness(page, importedSnapshot({ scrollNotifierSiteOverrides: { "current.example": 3 } }));
  await settleThresholdWrites(page);
  state = await scheduleState(page);
  assert.deepEqual(
    [state.site.values, state.site.unit, state.global.shown, state.role],
    [["3", "6", "9"], "ekranów", false, SCHEDULE_PL.role],
    `${platform}: an import of this site's own value`
  );
  await page.close();

  // A late reply from before an import does not bring back its levels.
  const latePage = await openThresholdPopup(browser, origin, platform, { locale: "pl-PL" });
  await holdNextResponse(latePage, "SURFACED_SETTINGS_UPDATE");
  await typeThreshold(latePage, latePage.locator("#root").locator("#globalThresholdValue"), "12");
  await latePage.keyboard.press("Enter");
  await latePage.waitForFunction(() => window.__heldResponse?.ok === true);
  await importInHarness(latePage, importedSnapshot({ scrollNotifierThreshold: 30 }));
  await settleThresholdWrites(latePage);
  await releaseHeldResponse(latePage);
  assert.deepEqual((await scheduleState(latePage)).global.values, ["30", "60", "90"], `${platform}: a late reply keeps the imported levels`);
  await latePage.close();

  // Settings that failed to load say nothing about being off; a retry does.
  const failurePage = await openThresholdPopup(browser, origin, platform, { locale: "pl-PL", enabled: "0", storageGetFailures: "1" });
  await waitForStoragePhase(failurePage, "error");
  state = await scheduleState(failurePage);
  assert.deepEqual([state.header, state.headerOffShown], [SCHEDULE_PL.header, false], `${platform}: unread settings keep the explainer`);
  await failurePage.locator("#root").locator(".storage-state__retry").click();
  await waitForStoragePhase(failurePage, "ready");
  state = await scheduleState(failurePage);
  assert.deepEqual(
    [state.header, state.global.values, state.global.active],
    [SCHEDULE_PL.headerOff, SCHEDULE_PL.seven.values, "false"],
    `${platform}: settings read on retry show the off state`
  );
  await failurePage.close();
}

async function scheduleStates(browser, origin, platform) {
  const open = async (params) => {
    const page = await openThresholdPopup(browser, origin, platform, { locale: "pl-PL", ...params });
    await waitForPopupChecks(page);
    return page;
  };

  // Off everywhere: words in the header, neutral levels, nothing faded.
  let page = await open({ enabled: "0" });
  let state = await scheduleState(page);
  assert.deepEqual(
    [state.header, state.headerOffShown, state.global.active, state.global.values],
    [SCHEDULE_PL.headerOff, true, "false", SCHEDULE_PL.seven.values],
    `${platform}: reminders off`
  );
  assert.deepEqual(
    [state.settingsOpacity, state.settingsFilter, state.settingsInlineStyle, state.globalSwitchName],
    ["1", "none", "", SCHEDULE_PL.globalSwitch],
    `${platform}: settings are not faded and the switch keeps its name`
  );
  const offContrast = await scheduleContrast(page, [
    "#globalThresholdValue", ".pause-action", "[aria-controls='siteSettingsManager']",
    "#notificationText", "#settingsExport", ".section-row__title", ".threshold-schedule__value",
    ".threshold-schedule__unit", ".header-status__title",
  ]);
  for (const [selector, { ratio, opacity, filtered }] of Object.entries(offContrast)) {
    assert.ok(ratio >= 4.5 && opacity === 1 && !filtered, `${platform}: ${selector} stays legible while off (${ratio}:1)`);
  }
  await page.locator("#root").locator("#enabled").click();
  state = await scheduleState(page);
  assert.deepEqual([state.header, state.headerOffShown, state.global.active], [SCHEDULE_PL.header, false, "true"], `${platform}: turning on`);
  await page.locator("#root").locator("#enabled").click();
  assert.equal((await scheduleState(page)).header, SCHEDULE_PL.headerOff, `${platform}: turning off again`);
  // Pause and Resume work as before while reminders are off.
  await page.locator("#root").locator(".pause-action").click();
  await waitForSessionState(page, "paused");
  assert.equal((await popupFocus(page)).className.includes("session-action"), true, `${platform}: focus follows to Resume`);
  await page.locator("#root").locator(".session-action").click();
  await waitForSessionState(page, "active");
  assert.equal((await popupFocus(page)).className.includes("pause-action"), true, `${platform}: focus returns to Pause`);
  await page.close();

  // Off on this site only.
  page = await open({ disabledDomains: "current.example" });
  state = await scheduleState(page);
  assert.deepEqual(
    [state.siteDescription, state.global.active, state.header, state.global.shown],
    [SCHEDULE_PL.siteOff, "false", SCHEDULE_PL.header, true],
    `${platform}: off on this site`
  );
  await page.locator("#root").locator("#siteEnabled").click();
  await settleThresholdWrites(page);
  state = await scheduleState(page);
  assert.deepEqual([state.siteDescription, state.global.active], [SCHEDULE_PL.siteDefault, "true"], `${platform}: on again on this site`);
  await page.close();

  // Off everywhere and here, with this site's own value: nothing suggests that
  // one switch alone brings reminders back.
  page = await open({ enabled: "0", disabledDomains: "current.example", siteOverrides: "current.example:5.5" });
  state = await scheduleState(page);
  assert.deepEqual(
    [state.header, state.siteDescription, state.role, state.site.active, state.site.values, state.visibleSchedules],
    [SCHEDULE_PL.headerOff, SCHEDULE_PL.siteOff, SCHEDULE_PL.role, "false", SCHEDULE_PL.custom.values, 1],
    `${platform}: off everywhere and here`
  );
  await page.locator("#root").locator("#enabled").click();
  state = await scheduleState(page);
  assert.deepEqual([state.header, state.siteDescription, state.site.active], [SCHEDULE_PL.header, SCHEDULE_PL.siteOff, "false"], `${platform}: the site stays off`);
  await page.close();

  // Paused, and back.
  page = await open({ sessionPaused: "1" });
  state = await scheduleState(page);
  assert.deepEqual([state.global.active, state.header, state.siteDescription], ["false", SCHEDULE_PL.header, SCHEDULE_PL.siteDefault], `${platform}: paused`);
  await page.locator("#root").locator(".session-action").click();
  await waitForSessionState(page, "active");
  assert.equal((await scheduleState(page)).global.active, "true", `${platform}: resumed`);
  assert.equal((await popupFocus(page)).className.includes("pause-action"), true, `${platform}: focus moves to Pause`);
  await page.locator("#root").locator(".pause-action").click();
  await waitForSessionState(page, "paused");
  assert.equal((await scheduleState(page)).global.active, "false", `${platform}: paused again`);
  await page.close();

  // An unknown pause state is not shown as active.
  page = await open({ sessionGetFailures: "1" });
  await waitForSessionState(page, "error");
  assert.equal((await scheduleState(page)).global.active, "false", `${platform}: unknown pause state`);
  await page.locator("#root").locator(".session-action").click();
  await waitForSessionState(page, "active");
  assert.equal((await scheduleState(page)).global.active, "true", `${platform}: pause state read on retry`);
  await page.close();

  // Page access: none at all means no reminder; partial proves nothing here.
  for (const [permission, active] of [["missing", "false"], ["partial", "true"]]) {
    page = await open({ permission });
    state = await scheduleState(page);
    assert.deepEqual(
      [state.global.active, state.header, state.siteDescription],
      [active, SCHEDULE_PL.header, SCHEDULE_PL.siteDefault],
      `${platform}: ${permission} page access`
    );
    await page.close();
  }

  // An unsupported page shows the default levels and no site description.
  page = await open({ tab: "about:addons" });
  state = await scheduleState(page);
  assert.deepEqual(
    [state.global.shown, state.global.active, state.siteDescription, state.siteNoteShown, state.visibleSchedules],
    [true, "true", null, true, 1],
    `${platform}: unsupported page`
  );
  await page.close();
}

// The pause state as the popup shows it, and how the visible levels are
// painted. The paint is compared with the same icons re-rendered neutral and
// colored on the spot, so no palette is hard-coded.
async function sessionScheduleView(page) {
  return page.evaluate(() => {
    const root = document.getElementById("root").shadowRoot;
    const section = root.querySelector(".session-section");
    const schedule = [...root.querySelectorAll(".threshold-schedule")].find((element) => !element.hidden);
    const paint = () => [...schedule.querySelectorAll(".depth-mark__icon")].map((icon) => {
      const lit = icon.querySelector(".depth-mark__chevron--lit");
      return `${getComputedStyle(icon).backgroundColor} ${getComputedStyle(lit).stroke}`;
    }).join(" | ");
    const active = schedule.dataset.active;
    const painted = paint();
    schedule.dataset.active = "false";
    const neutral = paint();
    schedule.dataset.active = "true";
    const colored = paint();
    schedule.dataset.active = active;
    const pause = root.querySelector(".pause-action");
    return {
      phase: section.dataset.state,
      schedule: schedule.id,
      active,
      painted: painted === neutral ? "neutral" : painted === colored ? "colored" : "other",
      values: [...schedule.querySelectorAll(".threshold-schedule__value")].map((value) => value.textContent),
      valuesShown: schedule.querySelector(".threshold-schedule__levels").getClientRects().length > 0,
      banner: section.hidden ? null : section.dataset.state,
      pause: pause.hidden ? null : pause.disabled ? "disabled" : "enabled",
      writes: window.__thresholdWrites.length,
    };
  });
}

// A popup whose first session read is held, inspected once its settings are
// shown, its page access is checked and the read is known to be waiting.
async function openUnverifiedSessionPopup(browser, origin, platform, params = {}) {
  const page = await openThresholdPopup(browser, origin, platform, {
    locale: "pl-PL",
    sessionGetFaults: "hold",
    ...params,
  });
  await waitForStoragePhase(page, "ready");
  await page.waitForFunction(() => (
    window.__SURFACED_CAPTURE__.heldSessionGets === 1
    && document.getElementById("root").shadowRoot.querySelector(".permission-section").getAttribute("aria-busy") === "false"
  ));
  return page;
}

async function releaseHeldSessionRead(page, phase) {
  await page.evaluate(() => window.__SURFACED_CAPTURE__.releaseSessionGet());
  await waitForSessionState(page, phase);
}

// Lets the popup handle a reply that is no longer awaited by the test.
async function drainPopupTasks(page) {
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0))));
}

async function broadcastToPopup(page, message) {
  await page.evaluate((payload) => {
    window.__SURFACED_CAPTURE__.runtimeListeners.forEach((listener) => listener(payload, {}));
  }, message);
}

// Holds the popup's pause and resume requests until released, or answers
// them with a fixed reply that never reaches the harness background.
async function interceptSessionChanges(page, { reply = null } = {}) {
  await page.evaluate((fixedReply) => {
    const runtime = window.browser.runtime;
    const send = runtime.sendMessage.bind(runtime);
    window.__heldSessionSets = [];
    window.__releaseSessionSet = () => window.__heldSessionSets.shift()?.();
    runtime.sendMessage = (message) => {
      if (message?.type !== "SET_SESSION_PAUSED") {
        return send(message);
      }
      if (fixedReply) {
        return Promise.resolve(fixedReply);
      }
      return new Promise((resolve) => window.__heldSessionSets.push(() => resolve(send(message))));
    };
  }, reply);
}

function expectSessionView(view, expected, label) {
  const actual = Object.fromEntries(Object.keys(expected).map((key) => [key, view[key]]));
  assert.deepEqual(actual, expected, `${label}: ${JSON.stringify(actual)}`);
}

const PENDING_NEUTRAL = Object.freeze({ phase: "loading", active: "false", painted: "neutral", valuesShown: true });
const CHANGED_MESSAGE = "SESSION_PAUSED_CHANGED";

const SESSION_SCHEDULE_SCENARIOS = [
  async function heldPausedRead(browser, origin, platform) {
    const page = await openUnverifiedSessionPopup(browser, origin, platform, { sessionPaused: "1" });
    expectSessionView(await sessionScheduleView(page), {
      ...PENDING_NEUTRAL, values: SCHEDULE_PL.seven.values, banner: null, pause: "disabled",
    }, "a paused session's levels stay neutral while its first read waits");
    await releaseHeldSessionRead(page, "paused");
    expectSessionView(await sessionScheduleView(page), {
      phase: "paused", active: "false", painted: "neutral", banner: "paused", pause: null, writes: 0,
    }, "the confirmed pause keeps them neutral");
    await page.close();
  },

  async function heldActiveRead(browser, origin, platform) {
    const page = await openUnverifiedSessionPopup(browser, origin, platform);
    expectSessionView(await sessionScheduleView(page), {
      ...PENDING_NEUTRAL, values: SCHEDULE_PL.seven.values, banner: null, pause: "disabled",
    }, "an active session's levels stay neutral while its first read waits");
    await releaseHeldSessionRead(page, "active");
    expectSessionView(await sessionScheduleView(page), {
      phase: "active", active: "true", painted: "colored", banner: null, pause: "enabled", writes: 0,
    }, "the confirmed active session colors them at once");
    await page.close();
  },

  async function failedFirstRead(browser, origin, platform) {
    const page = await openThresholdPopup(browser, origin, platform, { locale: "pl-PL", sessionGetFaults: "fail" });
    await waitForSessionState(page, "error");
    expectSessionView(await sessionScheduleView(page), {
      phase: "error", active: "false", painted: "neutral", valuesShown: true, banner: "error", pause: null, writes: 0,
    }, "a failed read leaves the levels neutral");
    await page.close();
  },

  async function retryAwaitsVerification(browser, origin, platform) {
    const page = await openThresholdPopup(browser, origin, platform, { locale: "pl-PL", sessionGetFaults: "fail,hold" });
    await waitForSessionState(page, "error");
    await page.locator("#root").locator(".session-action").click();
    await page.waitForFunction(() => window.__SURFACED_CAPTURE__.heldSessionGets === 1);
    expectSessionView(await sessionScheduleView(page), PENDING_NEUTRAL, "a retry waiting for its answer keeps the levels neutral");
    await releaseHeldSessionRead(page, "active");
    expectSessionView(await sessionScheduleView(page), {
      phase: "active", active: "true", painted: "colored", banner: null, writes: 0,
    }, "the retry's confirmed state colors them");
    await page.close();
  },

  async function malformedFirstRead(browser, origin, platform) {
    const page = await openThresholdPopup(browser, origin, platform, { locale: "pl-PL", sessionGetFaults: "malformed" });
    await page.waitForFunction(() => (
      document.getElementById("root").shadowRoot.querySelector(".session-section").dataset.state !== "loading"
    ));
    expectSessionView(await sessionScheduleView(page), {
      phase: "error", active: "false", painted: "neutral", banner: "error", pause: null,
    }, "a successful reply without a pause flag is a failed read");
    await page.locator("#root").locator(".session-action").click();
    await waitForSessionState(page, "active");
    expectSessionView(await sessionScheduleView(page), {
      phase: "active", active: "true", painted: "colored", writes: 0,
    }, "Retry still confirms the state");
    await page.close();
  },

  async function malformedBroadcasts(browser, origin, platform) {
    const page = await openUnverifiedSessionPopup(browser, origin, platform, { sessionPaused: "1" });
    await broadcastToPopup(page, { type: CHANGED_MESSAGE, resumeCount: 0 });
    await broadcastToPopup(page, { type: CHANGED_MESSAGE, paused: "false", resumeCount: 0 });
    expectSessionView(await sessionScheduleView(page), PENDING_NEUTRAL, "a broadcast without a usable state confirms nothing");
    await releaseHeldSessionRead(page, "paused");
    expectSessionView(await sessionScheduleView(page), {
      phase: "paused", painted: "neutral",
    }, "nor does it cancel the read in progress");
    await broadcastToPopup(page, { type: CHANGED_MESSAGE, paused: null });
    await drainPopupTasks(page);
    expectSessionView(await sessionScheduleView(page), {
      phase: "paused", active: "false", painted: "neutral", banner: "paused", writes: 0,
    }, "nor does it replace a confirmed pause");
    await page.close();
  },

  async function malformedChangeReply(browser, origin, platform) {
    const page = await openThresholdPopup(browser, origin, platform, { locale: "pl-PL", sessionPaused: "1" });
    await waitForSessionState(page, "paused");
    await interceptSessionChanges(page, { reply: { ok: true, resumeCount: 1 } });
    await page.locator("#root").locator(".session-action").click();
    await page.waitForFunction(() => (
      document.getElementById("root").shadowRoot.querySelector(".session-section").dataset.state !== "loading"
    ));
    expectSessionView(await sessionScheduleView(page), {
      phase: "error", active: "false", painted: "neutral", banner: "error", writes: 0,
    }, "a resume reply without a pause flag confirms nothing");
    await page.close();
  },

  async function newerBroadcastBeatsHeldReply(browser, origin, platform) {
    for (const [initial, broadcast, phase, painted] of [
      ["0", true, "paused", "neutral"],
      ["1", false, "active", "colored"],
    ]) {
      const label = `held reply paused=${initial === "1"}, broadcast paused=${broadcast}`;
      const page = await openUnverifiedSessionPopup(browser, origin, platform, { sessionPaused: initial });
      await broadcastToPopup(page, { type: CHANGED_MESSAGE, paused: broadcast, resumeCount: 0 });
      expectSessionView(await sessionScheduleView(page), { phase, painted }, `${label}: the broadcast is shown`);
      await page.evaluate(() => window.__SURFACED_CAPTURE__.releaseSessionGet());
      await page.waitForFunction(() => window.__SURFACED_CAPTURE__.heldSessionGets === 0);
      await drainPopupTasks(page);
      expectSessionView(await sessionScheduleView(page), {
        phase, painted, active: String(painted === "colored"), writes: 0,
      }, `${label}: the late reply changes nothing`);
      await page.close();
    }
  },

  async function pendingWhileOff(browser, origin, platform) {
    for (const [params, label] of [
      [{ enabled: "0" }, "off everywhere"],
      [{ disabledDomains: "current.example" }, "off on this site"],
      [{ permission: "missing" }, "no page access"],
    ]) {
      const page = await openUnverifiedSessionPopup(browser, origin, platform, params);
      expectSessionView(await sessionScheduleView(page), PENDING_NEUTRAL, `${label}: neutral while the read waits`);
      await releaseHeldSessionRead(page, "active");
      expectSessionView(await sessionScheduleView(page), {
        phase: "active", active: "false", painted: "neutral", writes: 0,
      }, `${label}: still neutral once the session is confirmed`);
      await page.close();
    }
  },

  async function pendingWithSiteThreshold(browser, origin, platform) {
    const page = await openUnverifiedSessionPopup(browser, origin, platform, { siteOverrides: "current.example:5.5" });
    expectSessionView(await sessionScheduleView(page), {
      ...PENDING_NEUTRAL, schedule: "siteThresholdSchedule", values: SCHEDULE_PL.custom.values,
    }, "the site's own levels are shown, neutral, while the read waits");
    await releaseHeldSessionRead(page, "active");
    expectSessionView(await sessionScheduleView(page), {
      phase: "active", schedule: "siteThresholdSchedule", active: "true", painted: "colored",
      values: SCHEDULE_PL.custom.values, writes: 0,
    }, "and colored once the session is confirmed");
    await page.close();
  },

  async function pendingPauseAndResume(browser, origin, platform) {
    const page = await openThresholdPopup(browser, origin, platform, { locale: "pl-PL" });
    await waitForSessionState(page, "active");
    await interceptSessionChanges(page);
    await page.locator("#root").locator(".pause-action").click();
    await page.waitForFunction(() => window.__heldSessionSets.length === 1);
    expectSessionView(await sessionScheduleView(page), {
      phase: "loading", active: "false", painted: "neutral",
    }, "a pause in progress is not shown as active");
    await page.evaluate(() => window.__releaseSessionSet());
    await waitForSessionState(page, "paused");
    await page.locator("#root").locator(".session-action").click();
    await page.waitForFunction(() => window.__heldSessionSets.length === 1);
    expectSessionView(await sessionScheduleView(page), {
      phase: "loading", active: "false", painted: "neutral",
    }, "a resume in progress is not shown as active");
    await page.evaluate(() => window.__releaseSessionSet());
    await waitForSessionState(page, "active");
    expectSessionView(await sessionScheduleView(page), {
      phase: "active", active: "true", painted: "colored", writes: 0,
    }, "the confirmed resume colors the levels");
    await page.close();
  },
];

// The levels turn colored only once the session state is confirmed active.
// Every scenario runs on both popups; failures are collected.
async function scheduleSessionVerification(browser, origin) {
  const failures = [];
  for (const platform of ["desktop", "android"]) {
    for (const scenario of SESSION_SCHEDULE_SCENARIOS) {
      const contexts = new Set(browser.contexts());
      try {
        await scenario(browser, origin, platform);
      } catch (error) {
        failures.push(`${scenario.name}, ${platform}: ${String(error.message).split("\n")[0]}`);
      } finally {
        await Promise.all(browser.contexts().filter((context) => !contexts.has(context)).map((context) => context.close()));
      }
    }
  }
  if (failures.length > 0) {
    throw new Error(`${failures.length} of ${SESSION_SCHEDULE_SCENARIOS.length * 2} schedule session scenarios failed:\n- ${failures.join("\n- ")}`);
  }
}

const SCHEDULE_EXTREMES = Object.freeze([
  ["0.1", { values: ["0,1", "0,2", "0,3"], unit: "ekranu", list: "0,1, 0,2 i 0,3" }],
  ["0.004", { values: ["0,004", "0,008", "0,012"], unit: "ekranu", list: "0,004, 0,008 i 0,012" }],
  ["7.25", { values: ["7,25", "14,5", "21,75"], unit: "ekranu", list: "7,25, 14,5 i 21,75" }],
  ["20", { values: ["20", "40", "60"], unit: "ekranów", list: "20, 40 i 60" }],
  ["1234.5", { values: ["1234,5", "2469", "3703,5"], unit: "ekranu", list: "1234,5, 2469 i 3703,5" }],
  ["123456.789", { fallback: true, list: "123 456,789, 246 913,578 i 370 370,367", unit: "ekranu" }],
  ["1e-7", { fallback: true, list: "0,0000001, 0,0000002 i 0,0000003", unit: "ekranu" }],
  ["0.333333333333", { fallback: true }],
  ["1e21", { fallback: true }],
  ["1.7976931348623157e308", { fallback: true }],
]);

async function scheduleExtremeValues(browser, origin, platform) {
  for (const [threshold, expected] of SCHEDULE_EXTREMES) {
    const label = `${platform} ${threshold}`;
    for (const [where, params] of [
      ["global", { threshold }],
      ["site", { siteOverrides: `current.example:${threshold}` }],
    ]) {
      const page = await openThresholdPopup(browser, origin, platform, { locale: "pl-PL", ...params });
      const view = (await scheduleState(page))[where];
      if (expected.fallback) {
        assert.deepEqual([view.levelsShown, view.fallback], [false, SCHEDULE_PL.fallback], `${label} ${where}: the 2× and 3× wording`);
        assert.equal(
          view.description,
          expected.list ? SCHEDULE_PL.describe(expected.list, expected.unit) : SCHEDULE_PL.fallback,
          `${label} ${where}: the exact values in words where they can be read`
        );
      } else {
        assertSchedule(view, expected, SCHEDULE_PL, `${label} ${where}`);
      }
      assert.ok(!/NaN|Infinity|e[+-]?\d/.test(`${view.values.join(" ")} ${view.fallback} ${view.description}`), `${label} ${where}: no NaN, Infinity or exponent`);
      assert.equal(view.overflows, false, `${label} ${where}: nothing runs past the card`);
      await page.close();
    }
  }
}

// The configurations that fit the popup before must keep Pause in view.
const SCHEDULE_FIT_CASES = Object.freeze([
  ["pl-PL", { siteOverrides: "forum.example:5.5" }],
  ["en-US", { siteOverrides: "forum.example:5.5" }],
  ["fr-FR", { siteOverrides: "forum.example:5.5" }],
  ["pl-PL", { enabled: "0", disabledDomains: "forum.example", siteOverrides: "forum.example:5.5" }],
  ["pl-PL", {
    tab: "https://discussions.very-long-community-subdomain.example-forum-hosting.co.uk/feed",
    siteOverrides: "discussions.very-long-community-subdomain.example-forum-hosting.co.uk:5.5",
  }],
  ["pl-PL", {}],
]);

async function popupLayout(page) {
  return page.evaluate(() => {
    const root = document.getElementById("root").shadowRoot;
    const bottom = (selector) => {
      const element = root.querySelector(selector);
      return element && !element.closest("[hidden]") ? Math.ceil(element.getBoundingClientRect().bottom + scrollY) : null;
    };
    return {
      pause: bottom(".pause-action"),
      siteSwitch: bottom("#siteEnabled"),
      overrideSwitch: bottom("#siteOverrideEnabled"),
      manage: bottom("[aria-controls='siteSettingsManager']"),
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    };
  });
}

async function scheduleLayout(browser, origin) {
  for (const [index, [locale, params]] of SCHEDULE_FIT_CASES.entries()) {
    const colorScheme = index % 2 ? "dark" : "light";
    const context = `desktop 360×600 ${locale} ${colorScheme} ${JSON.stringify(params)}`;
    const page = await openIsolatedPopup(browser, origin, {
      platform: "desktop", width: 360, height: 600, colorScheme,
      params: { locale, tab: "https://forum.example/t/1", ...params },
    });
    const layout = await popupLayout(page);
    for (const control of ["siteSwitch", "overrideSwitch", "manage", "pause"]) {
      assert.ok(layout[control] !== null && layout[control] <= 600, `${context}: ${control} ends at ${layout[control]}, within 600 px`);
    }
    assert.ok(layout.scrollWidth <= layout.clientWidth, `${context}: no horizontal overflow`);
    await page.close();
  }

  for (const [index, width] of [320, 360, 386].entries()) {
    for (const [localeIndex, locale] of Object.keys(SCHEDULE_COPY).entries()) {
      const colorScheme = (index + localeIndex) % 2 ? "dark" : "light";
      for (const params of [{}, { siteOverrides: "forum.example:5.5" }, { enabled: "0" }]) {
        const context = `android ${width} ${locale} ${colorScheme} ${JSON.stringify(params)}`;
        const page = await openIsolatedPopup(browser, origin, {
          platform: "android", width, colorScheme,
          params: { locale, tab: "https://forum.example/t/1", ...params },
        });
        const layout = await popupLayout(page);
        assert.ok(layout.scrollWidth <= layout.clientWidth, `${context}: no horizontal overflow`);
        const state = await scheduleState(page);
        const view = params.siteOverrides ? state.site : state.global;
        assert.deepEqual([view.rows, view.overflows], [1, false], `${context}: the levels fit one row`);
        const contrast = await scheduleContrast(page, [
          ".threshold-schedule:not([hidden]) .threshold-schedule__value",
          ".threshold-schedule:not([hidden]) .threshold-schedule__unit",
          params.enabled ? ".header-status" : ".header-description > span",
          "#globalThresholdValue",
        ]);
        for (const [selector, { ratio }] of Object.entries(contrast)) {
          assert.ok(ratio >= 4.5, `${context}: ${selector} contrast ${ratio}:1`);
        }
        await page.close();
      }
    }
  }
}

async function testThresholdSchedule(browser, origin) {
  for (const platform of ["desktop", "android"]) {
    await scheduleLocalesAndPlacement(browser, origin, platform);
    await scheduleFollowsDrafts(browser, origin, platform);
    await scheduleWithOverrideDrafts(browser, origin, platform);
    await scheduleAcrossManagerImportsAndFailures(browser, origin, platform);
    await scheduleStates(browser, origin, platform);
    await scheduleExtremeValues(browser, origin, platform);
  }
  await scheduleSessionVerification(browser, origin);
  await scheduleLayout(browser, origin);
}

// Decodes the 8-bit, non-interlaced RGB or RGBA PNGs that Playwright writes.
function decodePng(buffer) {
  let offset = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  const data = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const chunk = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = chunk.readUInt32BE(0);
      height = chunk.readUInt32BE(4);
      channels = { 2: 3, 6: 4 }[chunk[9]];
      assert.ok(chunk[8] === 8 && channels && chunk[12] === 0, "an 8-bit, non-interlaced RGB or RGBA screenshot");
    } else if (type === "IDAT") {
      data.push(chunk);
    } else if (type === "IEND") {
      break;
    }
    offset += 12 + length;
  }
  const raw = zlib.inflateSync(Buffer.concat(data));
  const stride = width * channels;
  const pixels = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? pixels[y * stride + x - channels] : 0;
      const up = y > 0 ? pixels[(y - 1) * stride + x] : 0;
      const corner = x >= channels && y > 0 ? pixels[(y - 1) * stride + x - channels] : 0;
      const estimate = left + up - corner;
      const predictor = [
        0,
        left,
        up,
        (left + up) >> 1,
        Math.abs(estimate - left) <= Math.abs(estimate - up) && Math.abs(estimate - left) <= Math.abs(estimate - corner)
          ? left
          : Math.abs(estimate - up) <= Math.abs(estimate - corner) ? up : corner,
      ][filter];
      pixels[y * stride + x] = (line[x] + predictor) & 0xff;
    }
  }
  return {
    width,
    height,
    at(x, y) {
      const index = (Math.round(y) * width + Math.round(x)) * channels;
      return [pixels[index], pixels[index + 1], pixels[index + 2]];
    },
  };
}

function contrastRatio(first, second) {
  const luminance = (color) => {
    const [r, g, b] = color.map((value) => {
      const channel = value / 255;
      return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [light, dark] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return Math.round(((light + 0.05) / (dark + 0.05)) * 100) / 100;
}

function colorDistance(first, second) {
  return Math.round(Math.hypot(...first.map((value, index) => value - second[index])));
}

function mostCommonColor(colors) {
  const counts = new Map();
  colors.forEach((color) => counts.set(String(color), (counts.get(String(color)) || 0) + 1));
  const [winner] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  return winner.split(",").map(Number);
}

// A switch's state, accessible semantics, boxes and computed paint.
async function switchGeometry(page, selector, { scroll = true } = {}) {
  const input = page.locator("#root").locator(selector);
  if (scroll) {
    await input.evaluate((element) => element.closest(".switch").scrollIntoView({ block: "center" }));
  }
  return input.evaluate((element) => {
    const track = element.parentElement.querySelector(".switch__track");
    const thumb = track.querySelector(".switch__thumb");
    const box = (node) => {
      const rect = node.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    };
    const trackStyle = getComputedStyle(track);
    const thumbStyle = getComputedStyle(thumb);
    return {
      checked: element.checked,
      disabled: element.disabled,
      focusVisible: element.matches(":focus-visible"),
      role: element.getAttribute("role"),
      name: element.getAttribute("aria-label"),
      wrap: box(element.closest(".switch")),
      input: box(element),
      track: box(track),
      thumb: box(thumb),
      paint: {
        trackBorder: `${trackStyle.borderTopWidth} ${trackStyle.borderTopStyle} ${trackStyle.borderTopColor}`,
        trackBackground: trackStyle.backgroundColor,
        trackOpacity: trackStyle.opacity,
        thumbBackground: thumbStyle.backgroundColor,
        thumbShadow: thumbStyle.boxShadow,
        thumbSize: `${thumbStyle.width}×${thumbStyle.height}`,
      },
    };
  });
}

// Waits until running transitions, such as a track changing color when forced
// colors start or end, have finished and been painted.
async function settlePopupPaint(page) {
  await page.evaluate(async () => {
    const root = document.getElementById("root").shadowRoot;
    const frames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await frames();
    await Promise.all(root.getAnimations().map((animation) => animation.finished.catch(() => undefined)));
    await frames();
  });
}

// What the switch looks like on screen, sampled from a real screenshot: the
// track's top edge, the thumb's center, the track opposite the thumb, the band
// where a focus ring is drawn, and the most common color around the switch.
async function switchRendering(page, selector, { scroll = true } = {}) {
  if (scroll) {
    await page.locator("#root").locator(selector).evaluate((element) => element.closest(".switch").scrollIntoView({ block: "center" }));
  }
  await settlePopupPaint(page);
  const geometry = await switchGeometry(page, selector, { scroll: false });
  const image = decodePng(await page.screenshot());
  const { track, thumb } = geometry;
  const centerX = track.x + track.width / 2;
  const centerY = track.y + track.height / 2;
  const background = mostCommonColor([
    [track.x - 7, centerY], [track.x + track.width + 7, centerY],
    [centerX, track.y - 7], [centerX, track.y + track.height + 7],
  ].map(([x, y]) => image.at(x, y)));
  const thumbX = thumb.x + thumb.width / 2;
  const thumbY = thumb.y + thumb.height / 2;
  const edge = image.at(centerX, track.y + 1);
  const thumbPixel = image.at(thumbX, thumbY);
  const fill = image.at(track.x + track.width - (thumbX - track.x), thumbY);
  const ring = image.at(centerX, track.y - 3);
  return {
    ...geometry,
    background,
    fill,
    edgeContrast: contrastRatio(edge, background),
    thumbContrast: contrastRatio(thumbPixel, fill),
    ringContrast: contrastRatio(ring, background),
    side: Math.sign(thumbX - centerX),
  };
}

function createCheckList(prefix) {
  const failures = [];
  return {
    failures,
    check(condition, message, detail) {
      if (!condition) {
        failures.push(`${prefix}: ${message}${detail === undefined ? "" : ` (${JSON.stringify(detail)})`}`);
      }
    },
  };
}

// Visible means more than a box: the track's edge stands out from what is
// around it, the thumb stands out inside the track, and the thumb's side, not
// a color alone, tells the state.
function checkSwitchShown(check, view, checked, label) {
  check(view.checked === checked, `${label}: checked is ${checked}`, view.checked);
  check(view.edgeContrast >= 3, `${label}: the track stands out from its background`, view.edgeContrast);
  check(view.thumbContrast >= 2.5, `${label}: the thumb stands out inside the track`, view.thumbContrast);
  check(view.side === (checked ? 1 : -1), `${label}: the thumb sits at the ${checked ? "end" : "start"}`, view.side);
}

async function checkSwitchSemantics(page, check, view, label) {
  const control = page.locator("#root").getByRole("switch", { name: view.name, exact: true });
  check(view.role === "switch" && await control.count() === 1, `${label}: one switch with its name`, view.name);
  check(await control.isChecked() === view.checked, `${label}: the checked state is exposed`, view.checked);
}

async function settlePopupWrites(page) {
  await page.evaluate(() => window.__SURFACED_CAPTURE__.settingsStore.whenIdle());
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function blurPopup(page) {
  await page.evaluate(() => {
    document.getElementById("root").shadowRoot.activeElement?.blur();
    document.activeElement?.blur();
  });
}

async function pointerActivate(page, selector, touch) {
  const { track } = await switchGeometry(page, selector);
  const x = track.x + track.width / 2;
  const y = track.y + track.height / 2;
  if (touch) {
    await page.touchscreen.tap(x, y);
  } else {
    await page.mouse.click(x, y);
  }
  await settlePopupWrites(page);
}

const FORCED_COLORS_POPUP = Object.freeze({
  locale: "pl-PL",
  tab: "https://forum.example/t/1",
  siteOverrides: "forum.example:5.5;news.example:9",
  disabledDomains: "news.example",
});
const POPUP_SWITCHES = Object.freeze(["#enabled", "#siteEnabled", "#siteOverrideEnabled"]);
const MANAGER_SWITCH = (hostname) => `[data-hostname='${hostname}'] [data-manager-action='toggle-enabled']`;

// Pixel blocks around each switch, at the top of an unscrolled popup.
async function switchBlocks(page) {
  await page.evaluate(() => {
    document.getElementById("root").shadowRoot.querySelector(".content").scrollTop = 0;
    window.scrollTo(0, 0);
  });
  await settlePopupPaint(page);
  const image = decodePng(await page.screenshot());
  const blocks = [];
  for (const selector of POPUP_SWITCHES) {
    const { track, paint } = await switchGeometry(page, selector, { scroll: false });
    const pixels = [];
    for (let y = Math.round(track.y) - 6; y < Math.round(track.y + track.height) + 6; y += 1) {
      for (let x = Math.round(track.x) - 6; x < Math.round(track.x + track.width) + 6; x += 1) {
        pixels.push(image.at(x, y).join(","));
      }
    }
    blocks.push({ selector, paint, track, pixels });
  }
  return blocks;
}

function checkBlocksUnchanged(check, before, after, label) {
  before.forEach((block, index) => {
    const changed = block.pixels.filter((pixel, pixelIndex) => pixel !== after[index].pixels[pixelIndex]).length;
    check(changed === 0, `${label}: ${block.selector} looks as it did before forced colors`, `${changed} pixels differ`);
    check(
      JSON.stringify([block.paint, block.track]) === JSON.stringify([after[index].paint, after[index].track]),
      `${label}: ${block.selector} keeps its paint and size`,
      after[index].paint
    );
  });
}

// Every popup switch in forced colors: shown on and off, operated by pointer
// and keyboard, focused visibly, inert and distinct when disabled, and
// unchanged once forced colors end. Each platform's switch track and touch
// area keep their size.
async function forcedColorsSwitches(browser, origin, platform) {
  const touch = platform === "android";
  const { failures, check } = createCheckList(`${platform} forced colors`);
  const page = await openIsolatedPopup(browser, origin, {
    platform,
    width: 360,
    height: touch ? 740 : 600,
    params: FORCED_COLORS_POPUP,
    pageOptions: { hasTouch: touch },
  });
  try {
    await settlePopupWrites(page);
    const normalBlocks = await switchBlocks(page);
    const normal = {};
    for (const selector of POPUP_SWITCHES) {
      normal[selector] = await switchGeometry(page, selector);
      check(
        normal[selector].paint.trackBorder.startsWith("0px none") && normal[selector].paint.thumbShadow !== "none",
        `${selector}: the normal switch has no border and keeps its shadow`,
        normal[selector].paint
      );
    }

    await page.emulateMedia({ forcedColors: "active" });
    check(await page.evaluate(() => matchMedia("(forced-colors: active)").matches), "forced colors are active");

    for (const selector of POPUP_SWITCHES) {
      const view = await switchRendering(page, selector);
      checkSwitchShown(check, view, true, `${selector} on`);
      await checkSwitchSemantics(page, check, view, `${selector} on`);
      check(
        JSON.stringify([view.track.width, view.track.height, view.wrap, view.input])
          === JSON.stringify([normal[selector].track.width, normal[selector].track.height, normal[selector].wrap, normal[selector].input]),
        `${selector}: the track and its touch area keep their size`,
        { forced: [view.track, view.wrap], normal: [normal[selector].track, normal[selector].wrap] }
      );
    }

    // Pointer: a real click or tap on the track turns each switch off.
    const fills = {};
    for (const selector of [...POPUP_SWITCHES].reverse()) {
      fills[selector] = (await switchRendering(page, selector)).fill;
      await pointerActivate(page, selector, touch);
      await blurPopup(page);
      const view = await switchRendering(page, selector);
      checkSwitchShown(check, view, false, `${selector} off by ${touch ? "touch" : "mouse"}`);
      await checkSwitchSemantics(page, check, view, `${selector} off`);
      check(colorDistance(view.fill, fills[selector]) >= 60, `${selector}: an on track and an off track are filled differently`, [fills[selector], view.fill]);
    }

    // Keyboard: Tab shows a focus ring, Space turns the switch back on, and
    // the ring leaves with focus.
    for (const selector of POPUP_SWITCHES) {
      const id = selector.slice(1);
      await blurPopup(page);
      const unfocused = await switchRendering(page, selector);
      await tabUntil(page, (focus) => focus?.id === id);
      const focused = await switchRendering(page, selector);
      check(focused.focusVisible && focused.ringContrast >= 3, `${selector}: keyboard focus draws a ring`, focused.ringContrast);
      check(unfocused.ringContrast < 1.5, `${selector}: no ring without focus`, unfocused.ringContrast);
      await page.keyboard.press("Space");
      await settlePopupWrites(page);
      const view = await switchRendering(page, selector);
      checkSwitchShown(check, view, true, `${selector} on by Space`);
      check(view.ringContrast >= 3, `${selector}: the ring stays while focused`, view.ringContrast);
      await checkSwitchSemantics(page, check, view, `${selector} on by Space`);
    }

    // The saved-site manager's switches.
    await blurPopup(page);
    await manageSitesButton(page).click();
    await page.locator("#root").locator(MANAGER_SWITCH("news.example")).waitFor();
    for (const [hostname, checked] of [["forum.example", true], ["news.example", false]]) {
      const view = await switchRendering(page, MANAGER_SWITCH(hostname));
      checkSwitchShown(check, view, checked, `manager ${hostname}`);
      await checkSwitchSemantics(page, check, view, `manager ${hostname}`);
    }
    await pointerActivate(page, MANAGER_SWITCH("news.example"), touch);
    await blurPopup(page);
    let view = await switchRendering(page, MANAGER_SWITCH("news.example"));
    checkSwitchShown(check, view, true, `manager news.example on by ${touch ? "touch" : "mouse"}`);
    await manageSitesButton(page).focus();
    await tabUntil(page, (focus) => focus?.id === "managerEnabled-news.example");
    view = await switchRendering(page, MANAGER_SWITCH("news.example"));
    check(view.focusVisible && view.ringContrast >= 3, "manager news.example: keyboard focus draws a ring", view.ringContrast);
    await page.keyboard.press("Space");
    await settlePopupWrites(page);
    view = await switchRendering(page, MANAGER_SWITCH("news.example"));
    checkSwitchShown(check, view, false, "manager news.example off by Space");
    await checkSwitchSemantics(page, check, view, "manager news.example off by Space");
    await blurPopup(page);
    await manageSitesButton(page).click();
    await blurPopup(page);
    if (!touch) {
      await page.mouse.move(1, 1);
    }

    // Leaving forced colors restores the normal switches exactly.
    await page.emulateMedia({ forcedColors: "none" });
    checkBlocksUnchanged(check, normalBlocks, await switchBlocks(page), "light theme");
  } finally {
    await page.close();
  }

  // A disabled switch only exists without a current site, where its row is
  // hidden. Shown here on purpose, it must still read as disabled and inert.
  const disabledPage = await openIsolatedPopup(browser, origin, {
    platform,
    width: 360,
    height: touch ? 740 : 600,
    params: { ...FORCED_COLORS_POPUP, tab: "about:addons" },
    pageOptions: { hasTouch: touch, forcedColors: "active" },
  });
  try {
    await disabledPage.evaluate(() => {
      document.getElementById("root").shadowRoot.getElementById("siteEnabled").closest(".section-row").hidden = false;
    });
    const disabled = await switchRendering(disabledPage, "#siteEnabled");
    const enabled = await switchRendering(disabledPage, "#enabled");
    check(disabled.disabled && !disabled.checked, "the switch without a site is disabled and off");
    check(disabled.edgeContrast >= 2 && disabled.thumbContrast >= 2, "a disabled switch is still drawn", [disabled.edgeContrast, disabled.thumbContrast]);
    check(disabled.paint.trackBorder !== enabled.paint.trackBorder, "a disabled switch is drawn apart from an enabled one", [disabled.paint.trackBorder, enabled.paint.trackBorder]);
    await pointerActivate(disabledPage, "#siteEnabled", touch);
    await disabledPage.locator("#root").locator("#siteEnabled").evaluate((element) => element.focus());
    const after = await switchGeometry(disabledPage, "#siteEnabled");
    const focusId = (await popupFocus(disabledPage))?.id || "";
    check(!after.checked && focusId !== "siteEnabled", "a disabled switch ignores pointer and focus", { checked: after.checked, focusId });
    const control = disabledPage.locator("#root").getByRole("switch", { name: after.name, exact: true });
    check(await control.isDisabled(), "a disabled switch is exposed as disabled");
  } finally {
    await disabledPage.close();
  }

  // The dark theme returns unchanged too, and forced colors draw over it.
  const darkPage = await openIsolatedPopup(browser, origin, {
    platform,
    width: 360,
    height: touch ? 740 : 600,
    colorScheme: "dark",
    params: FORCED_COLORS_POPUP,
    pageOptions: { hasTouch: touch },
  });
  try {
    await settlePopupWrites(darkPage);
    const darkBlocks = await switchBlocks(darkPage);
    await darkPage.emulateMedia({ forcedColors: "active" });
    for (const selector of POPUP_SWITCHES) {
      checkSwitchShown(check, await switchRendering(darkPage, selector), true, `${selector} on, dark preference`);
    }
    await darkPage.emulateMedia({ forcedColors: "none" });
    checkBlocksUnchanged(check, darkBlocks, await switchBlocks(darkPage), "dark theme");
  } finally {
    await darkPage.close();
  }

  return failures;
}

async function testForcedColorsSwitches(browser, origin) {
  const failures = [];
  for (const platform of ["desktop", "android"]) {
    try {
      failures.push(...await forcedColorsSwitches(browser, origin, platform));
    } catch (error) {
      failures.push(`${platform} forced colors stopped: ${String(error.message).split("\n")[0]}`);
    }
  }
  if (failures.length > 0) {
    throw new Error(`${failures.length} forced-colors switch checks failed:\n- ${failures.join("\n- ")}`);
  }
}

// ── Threshold inputs (ADR-009) ──────────────────────────────────────────────
// The threshold fields show every digit of every valid value in the popup's
// language, read both decimal separators where that is unambiguous, and never
// hide part of a value: they size to it, shrink a little, move the unit below
// it, and only past a readable minimum show its start with an ellipsis and
// the whole value written out. Checks collect their failures, so one run
// against an older tree shows every regression.

const THRESHOLD_INPUT_VALUES = Object.freeze([
  ["ordinary", 7], ["ordinary", 1], ["ordinary", 12], ["ordinary", 20], ["ordinary", 100],
  ["fractional", 0.5], ["fractional", 0.1], ["fractional", 5.5], ["fractional", 7.25], ["fractional", 0.004],
  ["long", 123.75], ["long", 1234.5], ["long", 123456.789], ["long", 0.333333333333], ["long", 1e-7], ["long", 1e21],
  ["extreme", Number.MAX_VALUE],
]);

const THRESHOLD_INPUT_LAYOUTS = Object.freeze([
  { platform: "desktop", width: 360, height: 600, locale: "en-US", colorScheme: "light" },
  { platform: "desktop", width: 360, height: 600, locale: "pl-PL", colorScheme: "dark" },
  { platform: "desktop", width: 360, height: 600, locale: "fr-FR", colorScheme: "light" },
  { platform: "desktop", width: 360, height: 600, locale: "pl-PL", colorScheme: "light", forced: true },
  { platform: "android", width: 320, height: 900, locale: "pl-PL", colorScheme: "light" },
  { platform: "android", width: 320, height: 900, locale: "fr-FR", colorScheme: "dark" },
  { platform: "android", width: 360, height: 900, locale: "en-US", colorScheme: "light" },
  { platform: "android", width: 386, height: 900, locale: "pl-PL", colorScheme: "dark", forced: true },
]);

const THRESHOLD_INPUT_HOST = "forum.example";

// The text a value must show: every digit, the locale's decimal symbol, no grouping.
function localizedThreshold(value, locale) {
  const text = String(value);
  return locale.startsWith("en") ? text : text.replace(".", ",");
}

function thresholdInputSettings(value, overrides = {}) {
  return {
    scrollNotifierThreshold: value,
    scrollNotifierText: "Surfaced",
    scrollNotifierEnabled: true,
    scrollNotifierDisabledDomains: [],
    scrollNotifierSiteOverrides: { [THRESHOLD_INPUT_HOST]: value, "news.example": value },
    ...overrides,
  };
}

// Replaces the settings as an import from another page does, which both
// threshold fields show at once, and waits for the paint.
async function showThresholdValue(page, value, locale) {
  assert.equal(await importInHarness(page, thresholdInputSettings(value)), true, `the import of ${value} succeeds`);
  await page.waitForFunction((expected) => {
    const root = document.getElementById("root").shadowRoot;
    const fields = ["globalThresholdValue", "siteThresholdValue"].map((id) => root.getElementById(id));
    return fields.every((field) => field.value === expected || (field.type === "number" && field.valueAsNumber === Number(expected.replace(",", "."))));
  }, localizedThreshold(value, locale));
  await settlePopupPaint(page);
}

// Ink columns in a screenshot region: columns with a pixel that differs from
// the region's most common color.
function inkWidth(png) {
  const background = mostCommonColor(Array.from({ length: png.width * png.height }, (_, index) => (
    png.at(index % png.width, Math.floor(index / png.width))
  )));
  let first = -1;
  let last = -1;
  for (let x = 0; x < png.width; x += 1) {
    for (let y = 0; y < png.height; y += 1) {
      if (colorDistance(png.at(x, y), background) > 60) {
        if (first < 0) first = x;
        last = x;
        break;
      }
    }
  }
  return first < 0 ? 0 : last - first + 1;
}

// A threshold field as drawn: its text against its room, and the ink it shows
// against the ink of the same text drawn on its own in the same font. A field
// can clip text without any scroll size saying so, so the pixels decide.
async function thresholdFieldRendering(page, id, { ink = true } = {}) {
  const view = await page.evaluate((id) => {
    const root = document.getElementById("root").shadowRoot;
    const input = root.getElementById(id);
    const style = getComputedStyle(input);
    const box = (element) => {
      const rect = element.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height };
    };
    const display = input.closest(".stepper-display");
    const stepper = input.closest(".threshold-stepper");
    const control = input.closest(".threshold-control");
    const unit = display.querySelector(".threshold-unit");
    const fullValue = control.querySelector(".threshold-full-value");
    const probe = document.createElement("span");
    probe.dataset.thresholdProbe = "";
    probe.style.cssText = [
      "position:fixed", "left:0", "top:0", "z-index:2147483647", "padding:4px", "white-space:pre",
      `font-family:${style.fontFamily}`, `font-size:${style.fontSize}`, `font-weight:${style.fontWeight}`,
      `letter-spacing:${style.letterSpacing}`, `font-variant-numeric:${style.fontVariantNumeric}`,
      "color:#000", "background:#fff", "forced-color-adjust:none",
    ].join(";");
    probe.textContent = input.value;
    root.appendChild(probe);
    const frame = ["paddingLeft", "paddingRight", "borderLeftWidth", "borderRightWidth"]
      .reduce((total, property) => total + parseFloat(style[property]), 0);
    const field = box(input);
    const shown = (element) => Boolean(element) && !element.closest("[hidden]") && element.getClientRects().length > 0;
    return {
      type: input.type,
      role: input.getAttribute("role"),
      inputMode: input.inputMode,
      autocomplete: input.getAttribute("autocomplete"),
      value: input.value,
      valueNow: input.getAttribute("aria-valuenow"),
      valueText: input.getAttribute("aria-valuetext"),
      fit: display.dataset.fit || "",
      fontSize: parseFloat(style.fontSize),
      textOverflow: style.textOverflow,
      textWidth: box(probe).width - 8,
      room: field.width - frame,
      field,
      probe: box(probe),
      display: box(display),
      unit: box(unit),
      unitText: unit.textContent,
      buttons: [...stepper.querySelectorAll(".stepper-button")].map(box),
      stepperHeight: Math.round(box(stepper).height),
      fullValue: shown(fullValue) ? {
        text: fullValue.textContent,
        hidden: fullValue.getAttribute("aria-hidden"),
        clipped: fullValue.scrollWidth > fullValue.clientWidth + 1,
        inside: box(fullValue).left >= box(control).left - 0.5 && box(fullValue).right <= box(control).right + 0.5,
      } : null,
      documentOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    };
  }, id);
  if (ink) {
    const clip = (rect) => ({ x: Math.max(0, rect.left), y: Math.max(0, rect.top), width: Math.max(1, rect.width), height: Math.max(1, rect.height) });
    view.probeInk = inkWidth(decodePng(await page.screenshot({ clip: clip(view.probe) })));
    await page.evaluate(() => document.getElementById("root").shadowRoot.querySelector("[data-threshold-probe]").remove());
    view.fieldInk = inkWidth(decodePng(await page.screenshot({ clip: clip(view.field) })));
  } else {
    await page.evaluate(() => document.getElementById("root").shadowRoot.querySelector("[data-threshold-probe]").remove());
  }
  return view;
}

function overlaps(first, second) {
  return first.left < second.right - 0.5 && second.left < first.right - 0.5
    && first.top < second.bottom - 0.5 && second.top < first.bottom - 0.5;
}

function checkThresholdField(check, view, { kind, value, locale, platform, compact, label }) {
  const expected = localizedThreshold(value, locale);
  const minimum = platform === "android" ? 16 : 15;
  check(view.value === expected, `${label}: shows ${expected}`, view.value);
  check(
    view.type === "text" && view.role === "spinbutton" && view.inputMode === "decimal" && view.autocomplete === "off",
    `${label}: a spin button with a decimal keypad`,
    [view.type, view.role, view.inputMode, view.autocomplete]
  );
  check(view.valueNow === String(value) && view.valueText === expected, `${label}: exposes the value and its text`, [view.valueNow, view.valueText]);
  check(view.fontSize >= minimum, `${label}: text stays at least ${minimum} px`, view.fontSize);
  check(!view.buttons.some((button) => overlaps(view.field, button) || overlaps(view.unit, button)), `${label}: nothing overlaps − or +`);
  check(view.unit.left >= view.display.left - 0.5 && view.unit.right <= view.display.right + 0.5, `${label}: the unit stays in the control`, view.unitText);
  check(!view.documentOverflow, `${label}: no horizontal overflow`);
  if (view.fit === "overflow") {
    check(kind === "extreme", `${label}: only an exceptional value shows just its start`, view.fit);
    check(view.textOverflow === "ellipsis", `${label}: the shortened value ends in an ellipsis`, view.textOverflow);
    check(view.fullValue?.text === `${expected} ${view.unitText}`, `${label}: the whole value is written below`, view.fullValue);
    check(view.fullValue?.hidden === "true" && !view.fullValue.clipped && view.fullValue.inside, `${label}: the written value wraps inside the card and is not read twice`, view.fullValue);
  } else {
    check(view.textWidth <= view.room + 0.75, `${label}: the field has room for the whole text`, [view.textWidth, view.room]);
    if (view.fieldInk !== undefined) {
      check(view.fieldInk + 2 >= view.probeInk, `${label}: every glyph is drawn`, [view.fieldInk, view.probeInk]);
    }
    check(view.fullValue === null, `${label}: no written-out value while the field shows it all`);
  }
  if (kind === "ordinary" || kind === "fractional") {
    check(view.fit === "inline" && view.stepperHeight === compact.stepperHeight, `${label}: keeps the compact layout`, [view.fit, view.stepperHeight, compact.stepperHeight]);
  }
  check(
    view.buttons.every((button, index) => Math.round(button.width) === Math.round(compact.buttons[index].width) && button.height >= compact.buttons[index].height - 0.5),
    `${label}: − and + keep their size`,
    view.buttons.map((button) => `${Math.round(button.width)}x${Math.round(button.height)}`)
  );
}

async function thresholdInputLayout(browser, origin, layout, check) {
  const name = `${layout.platform} ${layout.width} ${layout.locale} ${layout.forced ? "forced colors" : layout.colorScheme}`;
  const page = await openIsolatedPopup(browser, origin, {
    platform: layout.platform,
    width: layout.width,
    height: layout.height,
    colorScheme: layout.colorScheme,
    params: { locale: layout.locale, tab: `https://${THRESHOLD_INPUT_HOST}/t/1`, siteOverrides: `${THRESHOLD_INPUT_HOST}:7` },
    pageOptions: layout.forced ? { forcedColors: "active" } : {},
  });
  try {
    await page.waitForFunction(() => document.getElementById("root").shadowRoot.querySelector(".storage-state").hidden);
    let compact = null;
    for (const [kind, value] of THRESHOLD_INPUT_VALUES) {
      await showThresholdValue(page, value, layout.locale);
      for (const id of ["globalThresholdValue", "siteThresholdValue"]) {
        // The site's field has the same room and value; its pixels add little.
        const view = await thresholdFieldRendering(page, id, { ink: id === "globalThresholdValue" });
        compact ??= view;
        checkThresholdField(check, view, { kind, value, locale: layout.locale, platform: layout.platform, compact, label: `${name} ${id} ${value}` });
      }
      if (layout.platform === "desktop" && (value === 7 || value === 5.5)) {
        const { pause } = await popupLayout(page);
        check(pause !== null && pause <= layout.height, `${name} ${value}: Pause stays in view`, pause);
      }

      // Focused, as while editing: a long value stays whole, or scrolls to the
      // caret at its end and shows its start again once the field is left.
      if (kind === "long" || kind === "extreme") {
        const input = page.locator("#root").locator("#globalThresholdValue");
        await input.focus();
        await page.keyboard.press("End");
        await settlePopupPaint(page);
        const focused = await thresholdFieldRendering(page, "globalThresholdValue", { ink: kind === "long" });
        const caret = await input.evaluate((element) => [element.selectionStart, element.selectionEnd, element.value.length, element.scrollLeft]);
        const label = `${name} focused ${value}`;
        check(caret[0] === caret[2] && caret[1] === caret[2], `${label}: the caret is at the end`, caret);
        if (focused.fit === "overflow") {
          check(
            caret[3] + focused.room + 1 >= focused.textWidth && focused.textOverflow !== "ellipsis",
            `${label}: the field scrolls to the caret at the end`,
            [caret[3], focused.room, focused.textWidth, focused.textOverflow]
          );
        } else {
          check(focused.fieldInk === undefined || focused.fieldInk + 2 >= focused.probeInk, `${label}: every glyph is drawn`, [focused.fieldInk, focused.probeInk]);
        }
        await blurPopup(page);
        await settlePopupPaint(page);
        const left = await input.evaluate((element) => element.scrollLeft);
        check(left === 0, `${label}: leaving the field shows its start again`, left);
      }
    }

    // The saved-site manager: the longest values in a row's summary beside its
    // Edit button, then the extreme value in the open editor.
    await manageSitesButton(page).click();
    for (const value of [0.0000012345678901234567, Number.MAX_VALUE]) {
      await showThresholdValue(page, value, layout.locale);
      const summary = await page.evaluate(() => {
        const row = document.getElementById("root").shadowRoot.querySelector("[data-hostname='news.example']");
        const line = row.querySelector(".site-manager__threshold");
        const range = document.createRange();
        range.selectNodeContents(line);
        const right = Math.max(...[...range.getClientRects()].map((rect) => rect.right));
        return {
          text: line.textContent,
          whole: line.scrollWidth <= line.clientWidth + 1 && right <= line.getBoundingClientRect().right + 0.5,
        };
      });
      check(
        summary.text.includes(localizedThreshold(value, layout.locale)) && summary.whole,
        `${name} manager: the summary beside Edit shows ${value} whole`,
        summary
      );
    }
    await managerControl(page, "news.example", "edit-threshold").click();
    const editor = managerControl(page, "news.example", "override-input");
    await editor.waitFor();
    await blurPopup(page);
    const manager = await page.evaluate(() => {
      const root = document.getElementById("root").shadowRoot;
      const row = root.querySelector("[data-hostname='news.example']");
      const summary = row.querySelector(".site-manager__threshold");
      const input = row.querySelector("[data-manager-action='override-input']");
      const style = getComputedStyle(input);
      const probe = document.createElement("span");
      probe.style.cssText = `position:fixed;white-space:pre;font-family:${style.fontFamily};font-size:${style.fontSize};font-weight:${style.fontWeight};font-variant-numeric:${style.fontVariantNumeric}`;
      probe.textContent = input.value;
      root.appendChild(probe);
      const textWidth = probe.getBoundingClientRect().width;
      probe.remove();
      const room = input.getBoundingClientRect().width - ["paddingLeft", "paddingRight", "borderLeftWidth", "borderRightWidth"]
        .reduce((total, property) => total + parseFloat(style[property]), 0);
      const range = document.createRange();
      range.selectNodeContents(summary);
      const summaryRight = Math.max(...[...range.getClientRects()].map((rect) => rect.right));
      return {
        summary: summary.textContent,
        summaryInside: summaryRight <= row.getBoundingClientRect().right + 0.5 && summary.scrollWidth <= summary.clientWidth + 1,
        value: input.value,
        role: input.getAttribute("role"),
        fontSize: parseFloat(style.fontSize),
        fits: textWidth <= room + 0.75,
        shortened: input.dataset.fit === "overflow",
        textOverflow: style.textOverflow,
      };
    });
    const expected = localizedThreshold(Number.MAX_VALUE, layout.locale);
    check(manager.summary.includes(expected) && manager.summaryInside, `${name} manager: the summary shows the whole value`, manager);
    check(manager.value === expected && manager.role === "spinbutton", `${name} manager: the editor holds the whole value`, manager);
    check(manager.fontSize >= 13, `${name} manager: the editor text stays readable`, manager.fontSize);
    if (manager.shortened) {
      // Only on a narrow phone, with the whole value in the summary above it.
      check(layout.width <= 360 && manager.textOverflow === "ellipsis", `${name} manager: a shortened editor ends in an ellipsis`, manager);
    } else {
      check(manager.fits, `${name} manager: the editor shows the whole value`, manager);
    }
    if (layout.platform === "desktop") {
      check(!manager.shortened, `${name} manager: the desktop editor shows the whole value`, manager);
    }
    await page.keyboard.press("Escape");
  } finally {
    await page.close();
  }
}

// Every valid value, in every popup layout, light, dark and forced colors.
// Each layout has its own page and waits only on conditions, so the layouts
// run side by side.
async function testThresholdInputRendering(browser, origin) {
  const { failures, check } = createCheckList("threshold inputs");
  await Promise.all(THRESHOLD_INPUT_LAYOUTS.map(async (layout) => {
    try {
      await thresholdInputLayout(browser, origin, layout, check);
    } catch (error) {
      failures.push(`${layout.platform} ${layout.width} ${layout.locale} stopped: ${String(error.message).split("\n")[0]}`);
    }
  }));
  return failures;
}

async function pasteThreshold(page, input, text) {
  await page.evaluate((value) => {
    const source = document.createElement("textarea");
    source.id = "thresholdPasteSource";
    source.value = value;
    document.body.appendChild(source);
    source.focus();
    source.select();
  }, text);
  await page.keyboard.press("ControlOrMeta+C");
  await page.evaluate(() => document.getElementById("thresholdPasteSource").remove());
  await input.focus();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("ControlOrMeta+V");
}

// Both separators where they are unambiguous, typed or pasted; anything else
// writes nothing and the field shows the saved value again.
async function thresholdInputLocalization(browser, origin, platform, locale, check) {
  const page = await openThresholdPopup(browser, origin, platform, { locale });
  const name = `${platform} ${locale}`;
  try {
    const input = page.locator("#root").locator("#globalThresholdValue");
    let writes = 0;
    const commit = async (label, entry, expected, { how = "Enter", paste = false } = {}) => {
      if (paste) {
        await pasteThreshold(page, input, entry);
      } else {
        await typeThreshold(page, input, entry);
      }
      const typed = await thresholdSnapshot(page);
      check(typed.writes === writes, `${name} ${label}: ${JSON.stringify(entry)} is only a draft`, typed.writes);
      await page.keyboard.press(how);
      await settleThresholdWrites(page);
      const state = await thresholdSnapshot(page);
      if (expected === null) {
        check(state.writes === writes && state.global === localizedThreshold(state.storedThreshold, locale), `${name} ${label}: ${JSON.stringify(entry)} writes nothing and shows the saved value`, [state.writes, state.global, state.storedThreshold]);
      } else {
        writes += 1;
        check(
          state.writes === writes && Object.is(state.storedThreshold, expected) && state.global === localizedThreshold(expected, locale),
          `${name} ${label}: ${JSON.stringify(entry)} is written once as ${expected} and shown in the popup's language`,
          [state.writes, state.storedThreshold, state.global]
        );
      }
      await page.keyboard.press("Escape");
    };

    check((await thresholdSnapshot(page)).global === "7", `${name}: shows the saved 7`);
    await commit("comma", "5,5", 5.5);
    await commit("point", "6.25", 6.25, { how: "Tab" });
    await commit("pasted comma", "7,75", 7.75, { paste: true });
    await commit("pasted point", "8.5", 8.5, { paste: true });
    await commit("leading separator", ",5", 0.5);
    await commit("exponent", "1,5e3", 1500);
    await commit("whitespace around", " 9,5 ", 9.5, { paste: true });
    if (locale.startsWith("en")) {
      await commit("a group of thousands", "1,234", null);
      await commit("pasted group of thousands", "12,000", null, { paste: true });
      await commit("not a group", "1,2345", 1.2345);
      await commit("three decimals after a point", "1.234", 1.234);
    } else {
      await commit("three decimals after a comma", "1,234", 1.234);
      await commit("three decimals after a point", "2.345", 2.345);
      await commit("space grouping", "1 234,5", null, { paste: true });
    }
    for (const invalid of ["1,234.5", "1.234,5", "5,5,5", "0", "0,0", "-2", "abc", "1e400", "1e-400", "0x10", "Infinity", "", "-", "e"]) {
      await commit("invalid", invalid, null);
    }

    const schedule = await scheduleState(page);
    const decimal = locale.startsWith("en") ? "." : ",";
    await typeThreshold(page, input, `7${decimal}25`);
    const levels = (await scheduleState(page)).global.values;
    check(JSON.stringify(levels) === JSON.stringify([`7${decimal}25`, `14${decimal}5`, `21${decimal}75`]), `${name}: the levels follow a typed draft in the same notation`, levels);
    check(schedule.global.values.length === 3, `${name}: the saved levels are shown`, schedule.global.values);
    await page.keyboard.press("Escape");
  } finally {
    await page.close();
  }
}

// Showing, focusing, or leaving a field never changes the stored number, and
// typing back what it shows writes nothing; typing a value writes exactly it.
async function thresholdInputPrecision(browser, origin, platform, locale, check) {
  const page = await openThresholdPopup(browser, origin, platform, {
    locale,
    tab: `https://${THRESHOLD_INPUT_HOST}/t/1`,
    siteOverrides: `${THRESHOLD_INPUT_HOST}:7`,
  });
  const name = `${platform} ${locale}`;
  try {
    const root = page.locator("#root");
    for (const [, value] of THRESHOLD_INPUT_VALUES) {
      await importInHarness(page, thresholdInputSettings(value));
      await settleThresholdWrites(page);
      const before = (await thresholdSnapshot(page)).writes;
      const expected = localizedThreshold(value, locale);
      for (const id of ["globalThresholdValue", "siteThresholdValue"]) {
        const input = root.locator(`#${id}`);
        await input.focus();
        await page.keyboard.press("Tab");
        await input.focus();
        await page.keyboard.press("Enter");
        await typeThreshold(page, input, expected, { delay: 0 });
        await page.keyboard.press("Enter");
        await page.keyboard.press("Shift+Tab");
      }
      await settleThresholdWrites(page);
      const stored = await storedSettings(page);
      const state = await thresholdSnapshot(page);
      check(
        state.writes === before && Object.is(stored.scrollNotifierThreshold, value) && Object.is(stored.scrollNotifierSiteOverrides[THRESHOLD_INPUT_HOST], value),
        `${name} ${value}: focusing, leaving, Enter, and retyping the shown text write nothing`,
        [state.writes - before, stored.scrollNotifierThreshold, stored.scrollNotifierSiteOverrides[THRESHOLD_INPUT_HOST]]
      );
      check(
        (await siteControlsSnapshot(page)).global === expected && (await siteControlsSnapshot(page)).site === expected,
        `${name} ${value}: both fields still show ${expected}`
      );
    }

    // Typed over a different saved value, each is written exactly.
    await importInHarness(page, thresholdInputSettings(3));
    await settleThresholdWrites(page);
    const input = root.locator("#globalThresholdValue");
    for (const [, value] of THRESHOLD_INPUT_VALUES) {
      const before = (await thresholdSnapshot(page)).writes;
      await typeThreshold(page, input, localizedThreshold(value, locale), { delay: 0 });
      await page.keyboard.press("Enter");
      await settleThresholdWrites(page);
      const stored = (await storedSettings(page)).scrollNotifierThreshold;
      const written = (await thresholdSnapshot(page)).writes - before;
      check(Object.is(stored, value) && written === (value === 3 ? 0 : 1), `${name}: ${localizedThreshold(value, locale)} is written once, exactly`, [stored, written]);
    }
  } finally {
    await page.close();
  }
}

async function caretState(input) {
  return input.evaluate((element) => ({
    value: element.value,
    start: element.selectionStart,
    end: element.selectionEnd,
    same: element === document.getElementById("root").shadowRoot.getElementById(element.id) && element === window.__thresholdField,
  }));
}

// Typing, the caret, the keys, the steppers, closing, imports, the site
// manager and the first click on a saved site's row after typing its
// threshold, with values in the popup's language.
async function thresholdInputInteraction(browser, origin, platform, check) {
  const name = `${platform} pl-PL`;
  const page = await openThresholdPopup(browser, origin, platform, { locale: "pl-PL" });
  try {
    const root = page.locator("#root");
    const input = root.locator("#globalThresholdValue");
    await input.evaluate((element) => { window.__thresholdField = element; });

    // Slow typing of a long fractional value: the caret stays at the end, the
    // same field keeps focus, and nothing is written until Enter.
    await typeThreshold(page, input, "");
    const typed = "0,333333333333";
    for (const character of typed) {
      await page.keyboard.type(character);
      await page.waitForTimeout(15);
      const caret = await caretState(input);
      const length = caret.value.length;
      if (caret.start !== length || caret.end !== length || !caret.same) {
        check(false, `${name}: typing keeps the caret at the end of the same field`, caret);
        break;
      }
    }
    let state = await thresholdSnapshot(page);
    check(state.global === typed && state.writes === 0, `${name}: a typed long value is only a draft`, [state.global, state.writes]);
    const view = await thresholdFieldRendering(page, "globalThresholdValue");
    check(view.fit !== "overflow" && view.fieldInk + 2 >= view.probeInk, `${name}: the whole draft is visible while typing`, [view.fit, view.fieldInk, view.probeInk]);

    // Editing in the middle keeps the caret and a selection where they are.
    await typeThreshold(page, input, "12");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.type("3");
    let caret = await caretState(input);
    check(caret.value === "132" && caret.start === 2 && caret.end === 2 && caret.same, `${name}: a digit typed in the middle stays there`, caret);
    await page.keyboard.press("Shift+End");
    caret = await caretState(input);
    check(caret.start === 2 && caret.end === 3, `${name}: a selection survives the refit`, caret);
    await page.keyboard.type("4,5");
    caret = await caretState(input);
    check(caret.value === "134,5" && caret.start === 5, `${name}: typing over a selection replaces it`, caret);
    await page.keyboard.press("Escape");
    state = await thresholdSnapshot(page);
    check(state.global === "7" && state.writes === 0 && state.focus === "globalThresholdValue", `${name}: Escape discards the draft and keeps focus`, state);

    // Slow multi-digit and fractional typing, then Enter.
    await typeThreshold(page, input, "1");
    await page.waitForTimeout(200);
    await page.keyboard.type("2");
    await page.waitForTimeout(200);
    await page.keyboard.type(",");
    check((await scheduleState(page)).global.values.join(" ") === "12 24 36", `${name}: "12," is read as 12 so far`);
    await page.keyboard.type("5");
    check((await thresholdSnapshot(page)).writes === 0, `${name}: slow typing writes nothing`);
    await page.keyboard.press("Enter");
    await settleThresholdWrites(page);
    state = await thresholdSnapshot(page);
    check(state.storedThreshold === 12.5 && state.writes === 1 && state.global === "12,5", `${name}: Enter writes 12,5 once`, state);

    // The arrow keys step by the steppers' half screen and commit at once,
    // from a draft if there is one.
    await input.focus();
    await page.keyboard.press("ArrowUp");
    await settleThresholdWrites(page);
    state = await thresholdSnapshot(page);
    check(state.writtenThresholds.at(-1) === 13 && state.writes === 2 && state.global === "13" && state.focus === "globalThresholdValue", `${name}: ArrowUp steps and commits`, state);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await settleThresholdWrites(page);
    state = await thresholdSnapshot(page);
    check(JSON.stringify(state.writtenThresholds.slice(2)) === "[12.5,12]" && state.global === "12", `${name}: each ArrowDown commits once, in order`, state.writtenThresholds);
    await typeThreshold(page, input, "9,25");
    await page.keyboard.press("ArrowUp");
    await settleThresholdWrites(page);
    state = await thresholdSnapshot(page);
    check(state.writtenThresholds.at(-1) === 9.75 && state.writes === 5 && state.global === "9,75", `${name}: ArrowUp steps from the draft`, state);
    await typeThreshold(page, input, "8,5");
    await thresholdStepper(page, "globalThresholdValue", "increment").click();
    await settleThresholdWrites(page);
    state = await thresholdSnapshot(page);
    check(state.writtenThresholds.at(-1) === 9 && state.writes === 6 && state.focus === "globalThresholdValue", `${name}: + steps from the draft`, state);

    // Leaving the field commits; an untouched field does not.
    await typeThreshold(page, input, "4,5");
    await root.locator(".icon-button[aria-controls='thresholdHelper']").click();
    await settleThresholdWrites(page);
    state = await thresholdSnapshot(page);
    check(state.storedThreshold === 4.5 && state.writes === 7, `${name}: leaving the field commits 4,5`, state);
    await input.focus();
    await page.keyboard.press("Tab");
    await settleThresholdWrites(page);
    check((await thresholdSnapshot(page)).writes === 7, `${name}: tabbing through writes nothing`);

    // The site's own value.
    await page.evaluate(() => document.getElementById("root").shadowRoot.getElementById("siteOverrideEnabled").click());
    await settleThresholdWrites(page);
    const siteInput = root.locator("#siteThresholdValue");
    await typeThreshold(page, siteInput, "3,5");
    await page.keyboard.press("Enter");
    await settleThresholdWrites(page);
    state = await thresholdSnapshot(page);
    check(state.storedOverride === 3.5 && state.site === "3,5", `${name}: the site's field commits 3,5`, state);

    // An import replaces a draft; the draft is not written afterwards.
    await typeThreshold(page, input, "9,5");
    const beforeImport = (await thresholdSnapshot(page)).writes;
    await importInHarness(page, thresholdInputSettings(11.5, { scrollNotifierSiteOverrides: { "current.example": 2.25 } }));
    await settleThresholdWrites(page);
    await blurPopup(page);
    await settleThresholdWrites(page);
    state = await thresholdSnapshot(page);
    check(
      state.global === "11,5" && state.site === "2,25" && state.storedThreshold === 11.5 && state.writes === beforeImport + 1 && state.pendingDrafts === 0,
      `${name}: an import replaces the draft, which is never written`,
      state
    );

    // Closing the popup with a valid draft keeps it.
    await typeThreshold(page, input, "8,25");
    await closeHarnessPopup(page);
    check((await thresholdSnapshot(page)).storedThreshold === 8.25, `${name}: closing the popup keeps the draft 8,25`);
  } finally {
    await page.close();
  }

  // The saved-site manager keeps its explicit Save; its arrow keys edit the draft.
  const managerPage = await openThresholdPopup(browser, origin, platform, { locale: "pl-PL" });
  try {
    await manageSitesButton(managerPage).click();
    await managerControl(managerPage, "tiny.example", "edit-threshold").click();
    const editor = managerControl(managerPage, "tiny.example", "override-input");
    check(await editor.inputValue() === "0,004" && await editor.getAttribute("role") === "spinbutton", `${name} manager: the editor shows 0,004`);
    await editor.focus();
    await managerPage.keyboard.press("ControlOrMeta+A");
    await managerPage.keyboard.type("2,5");
    await managerPage.keyboard.press("ArrowUp");
    check(await editor.inputValue() === "3" && (await thresholdSnapshot(managerPage)).writes === 0, `${name} manager: ArrowUp edits the draft without saving`);
    await managerControl(managerPage, "tiny.example", "save-override").click();
    await settleThresholdWrites(managerPage);
    let state = await thresholdSnapshot(managerPage);
    check(state.overrides["tiny.example"] === 3 && state.writes === 1, `${name} manager: Save writes 3 once`, state);
    await managerControl(managerPage, "precise.example", "edit-threshold").click();
    const precise = managerControl(managerPage, "precise.example", "override-input");
    check(await precise.inputValue() === "7,999", `${name} manager: the editor shows 7,999`);
    await precise.fill("1,234.5");
    await managerControl(managerPage, "precise.example", "save-override").click();
    await settleThresholdWrites(managerPage);
    state = await thresholdSnapshot(managerPage);
    check(await precise.getAttribute("aria-invalid") === "true" && state.writes === 1 && state.overrides["precise.example"] === 7.999, `${name} manager: an ambiguous value is refused`, state);
    await precise.fill("1.25");
    await managerControl(managerPage, "precise.example", "save-override").click();
    await settleThresholdWrites(managerPage);
    state = await thresholdSnapshot(managerPage);
    check(state.overrides["precise.example"] === 1.25 && state.writes === 2, `${name} manager: a point is read in Polish too`, state);
  } finally {
    await managerPage.close();
  }

  // A localized draft in the current site's field, then the first click on
  // its own row's Edit both commits the draft and opens the editor.
  const firstClick = await openThresholdPopup(browser, origin, platform, { ...CURRENT_SITE_MANAGER, locale: "pl-PL" }, { probe: true });
  try {
    await manageSitesButton(firstClick).click();
    await typeThreshold(firstClick, firstClick.locator("#root").locator("#siteThresholdValue"), "9,5");
    await takeManagerRows(firstClick);
    await managerControl(firstClick, "m.example", "edit-threshold").click();
    await settleThresholdWrites(firstClick);
    const stored = await storedSettings(firstClick);
    check(stored.scrollNotifierSiteOverrides["m.example"] === 9.5 && (await thresholdSnapshot(firstClick)).writes === 1, `${name}: the first click commits 9,5 once`, stored.scrollNotifierSiteOverrides);
    check(JSON.stringify(await managerFocus(firstClick)) === JSON.stringify({ hostname: "m.example", action: "override-input" }), `${name}: the same click opens the editor`);
    check(await managerControl(firstClick, "m.example", "override-input").inputValue() === "9,5", `${name}: the editor starts from 9,5`);
  } finally {
    await firstClick.close();
  }
}

async function testThresholdInputs(browser, origin) {
  const failures = await testThresholdInputRendering(browser, origin);
  const { failures: behavior, check } = createCheckList("threshold inputs");
  for (const [label, run] of [
    ["desktop en-US localization", () => thresholdInputLocalization(browser, origin, "desktop", "en-US", check)],
    ["desktop pl-PL localization", () => thresholdInputLocalization(browser, origin, "desktop", "pl-PL", check)],
    ["android fr-FR localization", () => thresholdInputLocalization(browser, origin, "android", "fr-FR", check)],
    ["desktop pl-PL precision", () => thresholdInputPrecision(browser, origin, "desktop", "pl-PL", check)],
    ["android en-US precision", () => thresholdInputPrecision(browser, origin, "android", "en-US", check)],
    ["desktop interaction", () => thresholdInputInteraction(browser, origin, "desktop", check)],
    ["android interaction", () => thresholdInputInteraction(browser, origin, "android", check)],
  ]) {
    try {
      await run();
    } catch (error) {
      behavior.push(`${label} stopped: ${String(error.message).split("\n")[0]}`);
    }
  }
  failures.push(...behavior);
  if (failures.length > 0) {
    throw new Error(`${failures.length} threshold input checks failed:\n- ${failures.join("\n- ")}`);
  }
}

// ── Threshold field fixes ───────────────────────────────────────────────────
// The current site m.example has its own 8 beside z.example's 11, in Polish.
const FIELD_FIX_POPUP = Object.freeze({
  locale: "pl-PL",
  tab: "https://m.example/",
  threshold: "7",
  siteOverrides: "m.example:8;z.example:11",
});

// Drafts and what leaving the field makes of them: an ordinary value, long
// ones whose shortest exact form is much shorter, so the field refits as it
// commits, and a long invalid one that gives way to the saved 8.
const ORDINARY_DRAFT = Object.freeze({ text: "9,5", stored: 9.5, shown: "9,5" });
const LONG_DECIMAL_DRAFT = Object.freeze({ text: "12,345678901234567890123456789", stored: 12.345678901234567, shown: "12,345678901234567" });
const LONG_ZEROS_DRAFT = Object.freeze({ text: `1,${"0".repeat(58)}`, stored: 1, shown: "1" });
const LONG_INVALID_DRAFT = Object.freeze({ text: "1,2,3,4,5,6,7,8,9,0,1,2,3,4,5,6,7,8,9,0", stored: 8, shown: "8", writes: 0 });
const SIXTY_DIGITS = "1234567890".repeat(6);

function fieldFixViewport(platform) {
  return platform === "desktop" ? { width: 360, height: 600 } : { width: 320, height: 740 };
}

function draftLabel(text) {
  return text.length > 14 ? `${text.slice(0, 8)}…(${text.length} characters)` : text;
}

async function openFieldFixPopup(browser, origin, platform, { touch = false, viewport = fieldFixViewport(platform), before = null } = {}) {
  const page = await openIsolatedPopup(browser, origin, {
    platform,
    ...viewport,
    params: FIELD_FIX_POPUP,
    probe: true,
    pageOptions: touch ? { hasTouch: true } : {},
    before,
  });
  // Counts persistent writes, records where presses, releases and clicks land
  // in the popup, and whether each key's default action was kept.
  await page.evaluate(() => {
    const area = window.__SURFACED_CAPTURE__.storageArea;
    const set = area.set.bind(area);
    window.__fieldFixWrites = [];
    area.set = (values) => {
      window.__fieldFixWrites.push(structuredClone(values));
      return set(values);
    };
    window.__fieldFixEvents = [];
    const root = document.getElementById("root").shadowRoot;
    for (const type of ["mousedown", "mouseup", "click"]) {
      root.addEventListener(type, (event) => window.__fieldFixEvents.push({ type, target: event.target }), true);
    }
    window.__fieldFixKeys = [];
    window.addEventListener("keydown", (event) => window.__fieldFixKeys.push({
      key: event.key,
      prevented: event.defaultPrevented,
    }));
  });
  // A missing control fails its check quickly instead of waiting 30 s.
  page.setDefaultTimeout(5000);
  await animationFrames(page);
  return page;
}

// The layout a field has when the popup opens with the value already saved:
// the compact layout a committed draft must end in.
const savedLayouts = new Map();

async function savedValueLayout(browser, origin, platform, field, value, viewport = fieldFixViewport(platform)) {
  const key = [platform, field, value, viewport.width].join("|");
  if (!savedLayouts.has(key)) {
    const page = await openIsolatedPopup(browser, origin, {
      platform,
      ...viewport,
      params: {
        ...FIELD_FIX_POPUP,
        ...(field === "siteThresholdValue" ? { siteOverrides: `m.example:${value};z.example:11` } : { threshold: String(value) }),
      },
    });
    try {
      // The harness applies the platform stylesheet last; the fields refit on
      // the next frames.
      await animationFrames(page);
      savedLayouts.set(key, await thresholdFieldLayout(page, field));
    } finally {
      await page.close();
    }
  }
  return savedLayouts.get(key);
}

function sameLayout(layout, saved) {
  return layout.value === saved.value
    && layout.fit === saved.fit
    && layout.fullValue === saved.fullValue
    && Math.abs(layout.height - saved.height) < 0.5;
}

async function fieldFixWrites(page) {
  return page.evaluate(() => window.__fieldFixWrites.length);
}

async function thresholdFieldLayout(page, id) {
  return page.evaluate((fieldId) => {
    const root = document.getElementById("root").shadowRoot;
    const input = root.getElementById(fieldId);
    const control = input.closest(".threshold-control");
    const full = control.querySelector(".threshold-full-value");
    return {
      value: input.value,
      fit: input.closest(".stepper-display").dataset.fit || "",
      fullValue: full && !full.hidden ? full.textContent : null,
      height: control.getBoundingClientRect().height,
      focused: root.activeElement === input,
    };
  }, id);
}

// A real press and release at the middle of a control, measuring it while the
// pointer is down. With `away`, the pointer leaves before the release. Returns
// the control as it was pressed: a click may rebuild its row.
async function pressControl(page, locator, { touch = false, away = null } = {}) {
  const control = await locator.elementHandle();
  await control.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await page.evaluate(() => { window.__fieldFixEvents.length = 0; });
  const before = await control.boundingBox();
  const x = before.x + before.width / 2;
  const y = before.y + before.height / 2;
  if (touch) {
    await page.touchscreen.tap(x, y);
    return { control, moved: 0 };
  }
  await page.mouse.move(x, y);
  await page.mouse.down();
  const pressed = await control.boundingBox();
  if (away) {
    await page.mouse.move(away.x, away.y, { steps: 4 });
  }
  await page.mouse.up();
  return { control, moved: Math.max(Math.abs(pressed.x - before.x), Math.abs(pressed.y - before.y)) };
}

// Where the last press, release and click landed, relative to the pressed
// control.
async function pressEvents(control) {
  return control.evaluate((element) => window.__fieldFixEvents.map(({ type, target }) => ({
    type,
    inside: element.contains(target),
    interactive: Boolean(target.closest?.("button, input, label")),
    target: target.dataset?.managerAction || target.id || target.className || target.localName,
  })));
}

const PRESS_TARGETS = Object.freeze({
  manage: (page) => manageSitesButton(page),
  "own Edit": (page) => managerControl(page, "m.example", "edit-threshold"),
  "other Edit": (page) => managerControl(page, "z.example", "edit-threshold"),
  "other switch": (page) => managerControl(page, "z.example", "toggle-enabled").locator(".."),
});

// Leaving a threshold field by a real click elsewhere commits the draft, and
// the same click does what it was aimed at, even when the field refits.
async function firstClickAfterDraft(browser, origin, platform, check, { field = "siteThresholdValue", draft, target, touch = false }) {
  const site = field === "siteThresholdValue";
  const name = `${platform}${touch ? " touch" : ""} ${site ? "site" : "global"} ${draftLabel(draft.text)}, then ${target}`;
  const saved = await savedValueLayout(browser, origin, platform, field, draft.stored);
  const page = await openFieldFixPopup(browser, origin, platform, { touch });
  try {
    const open = target !== "manage";
    if (open) {
      await manageSitesButton(page).click();
      await settlePopupWrites(page);
    }
    await page.locator("#root").locator(`#${field}`).fill(draft.text);
    await settlePopupWrites(page);
    const typed = await thresholdFieldLayout(page, field);
    if (draft.text.length > 20) {
      check(typed.height > saved.height, `${name}: the long draft needs more room than the value it commits`, [typed, saved]);
    }
    await takeManagerRows(page);

    const { control, moved } = await pressControl(page, PRESS_TARGETS[target](page), { touch });
    await settlePopupWrites(page);
    check(moved < 0.5, `${name}: the pressed control stays under the pointer until the release`, moved);
    const events = await pressEvents(control);
    check(
      events.some((event) => event.type === "click") && events.every((event) => event.inside),
      `${name}: the press, release and click all reach the pressed control`,
      events
    );

    const stored = await storedSettings(page);
    const expectedWrites = (draft.writes ?? 1) + (target === "other switch" ? 1 : 0);
    check(
      (site ? stored.scrollNotifierSiteOverrides["m.example"] : stored.scrollNotifierThreshold) === draft.stored
        && (site ? stored.scrollNotifierThreshold === 7 : stored.scrollNotifierSiteOverrides["m.example"] === 8),
      `${name}: the exact value ${draft.stored} is kept`,
      [stored.scrollNotifierThreshold, stored.scrollNotifierSiteOverrides]
    );
    check(await fieldFixWrites(page) === expectedWrites, `${name}: ${expectedWrites} write(s)`, await fieldFixWrites(page));
    const final = await thresholdFieldLayout(page, field);
    check(
      final.value === draft.shown && sameLayout(final, saved),
      `${name}: the field shows ${draft.shown} in the layout of a saved ${draft.shown}`,
      [final, saved]
    );

    const expanded = await manageSitesButton(page).getAttribute("aria-expanded");
    const focus = await managerFocus(page);
    if (target === "manage") {
      const rows = await takeManagerRows(page);
      check(expanded === "true", `${name}: the first click opens the manager`, expanded);
      check(rows.createdRows === 2 && rows.insertedRows === 2 && rows.rows === 2, `${name}: opening builds the two rows once`, rows);
    } else if (target === "own Edit") {
      check(
        focus?.hostname === "m.example" && focus.action === "override-input"
          && await managerControl(page, "m.example", "override-input").inputValue() === draft.shown,
        `${name}: the first click opens the site's editor at ${draft.shown}`,
        focus
      );
    } else if (target === "other Edit") {
      check(
        focus?.hostname === "z.example" && focus.action === "override-input"
          && await managerControl(page, "z.example", "override-input").inputValue() === "11",
        `${name}: the first click opens z.example's editor`,
        focus
      );
    } else {
      check(
        stored.scrollNotifierDisabledDomains.join() === "z.example"
          && !(await managerControl(page, "z.example", "toggle-enabled").isChecked()),
        `${name}: the first click turns z.example off`,
        stored.scrollNotifierDisabledDomains
      );
    }
    if (target !== "manage") {
      check(expanded === "true", `${name}: the manager stays open`, expanded);
    }
    if (target !== "other switch") {
      check(stored.scrollNotifierDisabledDomains.length === 0, `${name}: no site is turned off`, stored.scrollNotifierDisabledDomains);
    }
    const editors = await page.locator("#root").locator(".site-manager__editor-input").count();
    check(editors === (target.endsWith("Edit") ? 1 : 0), `${name}: no other editor opens`, editors);
  } finally {
    await page.close();
  }
}

// A press on Manage that leaves it before the release still commits the
// draft, at the release, and clicks nothing.
async function pressCancelledAfterDraft(browser, origin, platform, check) {
  const name = `${platform} press on Manage released elsewhere`;
  const saved = await savedValueLayout(browser, origin, platform, "siteThresholdValue", 1);
  const page = await openFieldFixPopup(browser, origin, platform);
  try {
    await page.locator("#root").locator("#siteThresholdValue").fill(LONG_ZEROS_DRAFT.text);
    const button = manageSitesButton(page);
    await button.evaluate((element) => element.scrollIntoView({ block: "center" }));
    const box = await button.boundingBox();
    const { control } = await pressControl(page, button, { away: { x: box.x + box.width / 2, y: box.y - 40 } });
    await settlePopupWrites(page);
    const events = await pressEvents(control);
    check(!events.some((event) => event.type === "click" && event.interactive), `${name}: no control is clicked`, events);
    check(await button.getAttribute("aria-expanded") === "false", `${name}: the manager stays closed`);
    const stored = await storedSettings(page);
    check(stored.scrollNotifierSiteOverrides["m.example"] === 1 && await fieldFixWrites(page) === 1, `${name}: the draft is committed once`, stored.scrollNotifierSiteOverrides);
    const final = await thresholdFieldLayout(page, "siteThresholdValue");
    check(sameLayout(final, saved), `${name}: the compact layout follows the release`, [final, saved]);
  } finally {
    await page.close();
  }
}

// From the keyboard, leaving a long draft commits and refits at once, and
// Escape discards it. An earlier click leaves nothing waiting.
async function keyboardLeavesLongDraft(browser, origin, platform, check) {
  const name = `${platform} keyboard`;
  const saved = await savedValueLayout(browser, origin, platform, "siteThresholdValue", LONG_DECIMAL_DRAFT.stored);
  const page = await openFieldFixPopup(browser, origin, platform);
  try {
    const root = page.locator("#root");
    const field = root.locator("#siteThresholdValue");
    await pressControl(page, root.locator(".section__description:visible").last());
    await field.fill(LONG_DECIMAL_DRAFT.text);
    await page.keyboard.press("Tab");
    let layout = await thresholdFieldLayout(page, "siteThresholdValue");
    check(
      sameLayout(layout, saved) && !layout.focused && await fieldFixWrites(page) === 1,
      `${name}: Tab commits and refits at once`,
      [layout, saved]
    );
    await tabUntil(page, (focus) => focus?.controls === "siteSettingsManager");
    await page.keyboard.press("Enter");
    check(await manageSitesButton(page).getAttribute("aria-expanded") === "true", `${name}: Enter on Manage opens the manager`);

    await field.fill(LONG_ZEROS_DRAFT.text);
    await page.keyboard.press("Escape");
    await settlePopupWrites(page);
    layout = await thresholdFieldLayout(page, "siteThresholdValue");
    check(
      sameLayout(layout, saved) && layout.focused && await fieldFixWrites(page) === 1,
      `${name}: Escape discards the long draft, keeps focus and the compact layout`,
      [layout, saved]
    );
    const stored = await storedSettings(page);
    check(stored.scrollNotifierSiteOverrides["m.example"] === LONG_DECIMAL_DRAFT.stored, `${name}: the committed value stays`, stored.scrollNotifierSiteOverrides);
  } finally {
    await page.close();
  }
}

// Only ArrowUp and ArrowDown without modifiers step a threshold; with Shift,
// Ctrl or Alt they keep their text meaning and write nothing.
async function modifiedArrowKeys(browser, origin, platform, check) {
  const page = await openFieldFixPopup(browser, origin, platform, {
    viewport: platform === "desktop" ? { width: 360, height: 600 } : { width: 386, height: 720 },
  });
  const root = page.locator("#root");
  const lastKey = () => page.evaluate(() => window.__fieldFixKeys.at(-1));
  const tryModified = async (name, input, draft, writes) => {
    for (const combo of ["Shift+ArrowUp", "Shift+ArrowDown", "Control+ArrowUp", "Alt+ArrowDown"]) {
      await page.keyboard.press("End");
      await page.keyboard.press(combo);
      await settlePopupWrites(page);
      const key = await lastKey();
      check(
        await input.inputValue() === draft && await fieldFixWrites(page) === writes && key?.prevented === false,
        `${name}: ${combo} keeps ${draft}, writes nothing and keeps its default action`,
        [await input.inputValue(), await fieldFixWrites(page), key]
      );
    }
    // Selecting text writes nothing either.
    await page.keyboard.press("End");
    await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("Shift+Home");
    await settlePopupWrites(page);
    const selection = await input.evaluate((element) => [element.selectionStart, element.selectionEnd]);
    check(
      selection.join() === `0,${draft.length}` && await fieldFixWrites(page) === writes && await input.inputValue() === draft,
      `${name}: selecting with Shift keeps the draft and writes nothing`,
      selection
    );
    await page.keyboard.press("End");
  };
  try {
    const global = root.locator("#globalThresholdValue");
    await global.fill("12,75");
    await tryModified(`${platform} global`, global, "12,75", 0);
    await page.keyboard.press("ArrowUp");
    await settlePopupWrites(page);
    let stored = await storedSettings(page);
    check(
      await global.inputValue() === "13,25" && stored.scrollNotifierThreshold === 13.25 && await fieldFixWrites(page) === 1 && (await lastKey())?.prevented === true,
      `${platform} global: ArrowUp alone steps to 13,25 and commits once`,
      [await global.inputValue(), stored.scrollNotifierThreshold]
    );

    const site = root.locator("#siteThresholdValue");
    await site.fill("8,75");
    await tryModified(`${platform} site`, site, "8,75", 1);
    await page.keyboard.press("ArrowDown");
    await settlePopupWrites(page);
    stored = await storedSettings(page);
    check(
      await site.inputValue() === "8,25" && stored.scrollNotifierSiteOverrides["m.example"] === 8.25 && await fieldFixWrites(page) === 2,
      `${platform} site: ArrowDown alone steps to 8,25 and commits once`,
      [await site.inputValue(), stored.scrollNotifierSiteOverrides]
    );

    await manageSitesButton(page).click();
    await managerControl(page, "z.example", "edit-threshold").click();
    const editor = managerControl(page, "z.example", "override-input");
    await editor.fill("12,75");
    await tryModified(`${platform} manager editor`, editor, "12,75", 2);
    await page.keyboard.press("ArrowUp");
    await settlePopupWrites(page);
    check(
      await editor.inputValue() === "13,25" && await fieldFixWrites(page) === 2,
      `${platform} manager editor: ArrowUp alone steps the draft to 13,25 without saving`,
      await editor.inputValue()
    );
    await page.keyboard.press("Enter");
    await settlePopupWrites(page);
    stored = await storedSettings(page);
    check(
      stored.scrollNotifierSiteOverrides["z.example"] === 13.25 && await fieldFixWrites(page) === 3,
      `${platform} manager editor: Save writes 13,25 once`,
      stored.scrollNotifierSiteOverrides
    );
  } finally {
    await page.close();
  }
}

// An editor's fit, its text width in its own font, and what surrounds it.
async function managerEditorState(page, hostname) {
  return page.evaluate((host) => {
    const root = document.getElementById("root").shadowRoot;
    const input = root.querySelector(`[data-hostname='${host}'] [data-manager-action='override-input']`);
    if (!input) {
      return null;
    }
    const style = getComputedStyle(input);
    const box = input.getBoundingClientRect();
    const room = box.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth);
    const probe = document.createElement("span");
    Object.assign(probe.style, {
      position: "absolute",
      visibility: "hidden",
      whiteSpace: "pre",
      fontFamily: style.fontFamily,
      fontSize: style.fontSize,
      fontWeight: style.fontWeight,
      fontVariantNumeric: style.fontVariantNumeric,
      letterSpacing: style.letterSpacing,
    });
    probe.textContent = input.value;
    root.appendChild(probe);
    const text = probe.getBoundingClientRect().width;
    probe.remove();
    const list = input.closest(".site-manager__list");
    const listBox = list.getBoundingClientRect();
    const content = root.querySelector(".content");
    const full = input.form.querySelector(".site-manager__full-value");
    return {
      value: input.value,
      fontSize: parseFloat(style.fontSize),
      fit: input.dataset.fit || "",
      room,
      text,
      fits: text <= room + 0.5,
      focused: root.activeElement === input,
      start: input.selectionStart,
      end: input.selectionEnd,
      insideList: box.left >= listBox.left - 0.5 && box.right <= listBox.right + 0.5,
      listClient: list.clientWidth,
      listScroll: list.scrollWidth,
      contentOverflow: content.scrollWidth - content.clientWidth,
      pageOverflow: document.scrollingElement.scrollWidth - window.innerWidth,
      fullValue: full && !full.hidden ? full.textContent : null,
      fullValueHidden: full?.getAttribute("aria-hidden") ?? null,
      fullValueOverflow: full && !full.hidden ? full.scrollWidth - full.clientWidth : 0,
      invalid: input.getAttribute("aria-invalid"),
      valuenow: input.getAttribute("aria-valuenow"),
      valuetext: input.getAttribute("aria-valuetext"),
      summary: input.closest(".site-manager__item").querySelector(".site-manager__threshold").textContent,
    };
  }, hostname);
}

async function animationFrames(page, count = 3) {
  await page.evaluate((frames) => new Promise((resolve) => {
    const next = (left) => (left === 0 ? resolve() : requestAnimationFrame(() => next(left - 1)));
    next(frames);
  }), count);
}

// Every element any ResizeObserver watches, to find detached ones.
async function trackResizeObservers(page) {
  await page.addInitScript(() => {
    const watched = new Map();
    const { observe, unobserve, disconnect } = ResizeObserver.prototype;
    ResizeObserver.prototype.observe = function observeWithProbe(target, options) {
      if (!watched.has(this)) watched.set(this, new Set());
      watched.get(this).add(target);
      return observe.call(this, target, options);
    };
    ResizeObserver.prototype.unobserve = function unobserveWithProbe(target) {
      watched.get(this)?.delete(target);
      return unobserve.call(this, target);
    };
    ResizeObserver.prototype.disconnect = function disconnectWithProbe() {
      watched.get(this)?.clear();
      return disconnect.call(this);
    };
    window.__resizeTargets = () => {
      const targets = [...watched.values()].flatMap((set) => [...set]);
      return {
        detached: targets.filter((target) => !target.isConnected).length,
        editors: targets.filter((target) => target.classList?.contains("site-manager__editor-input")).length,
      };
    };
  });
}

// An open editor refits when the phone's width changes, keeping its draft,
// caret, selection, focus and row; its observer lets go of closed editors.
async function managerEditorAcrossResize(browser, origin, check) {
  const name = "android editor 386 → 320 → 386";
  const value = "1,7976931348623157e+308";
  const page = await openFieldFixPopup(browser, origin, "android", {
    viewport: { width: 386, height: 720 },
    before: trackResizeObservers,
  });
  const targets = () => page.evaluate(() => window.__resizeTargets());
  try {
    await manageSitesButton(page).click();
    await managerControl(page, "m.example", "edit-threshold").click();
    const editor = managerControl(page, "m.example", "override-input");
    await editor.fill(value);
    await editor.evaluate((element) => {
      element.setSelectionRange(2, 6);
      element.closest(".site-manager__item").__fieldFixRow = true;
    });
    await animationFrames(page);
    const wide = await managerEditorState(page, "m.example");
    check(wide.fits && wide.fit === "" && wide.fullValue === null, `${name}: the value fits at 386`, wide);
    check((await targets()).editors === 1, `${name}: the open editor is watched`, await targets());
    await takeManagerRows(page);

    const kept = async (state, label) => {
      const sameRow = await editor.evaluate((element) => element.closest(".site-manager__item").__fieldFixRow === true);
      const rows = await takeManagerRows(page);
      check(
        state.value === value && state.focused && state.start === 2 && state.end === 6 && sameRow
          && rows.createdRows === 0 && rows.insertedRows === 0 && await fieldFixWrites(page) === 0,
        `${name}: ${label} keeps the draft, focus, selection and row, and saves nothing`,
        { state, sameRow, rows }
      );
    };

    await page.setViewportSize({ width: 320, height: 720 });
    await animationFrames(page);
    const narrow = await managerEditorState(page, "m.example");
    check(
      narrow.fontSize < wide.fontSize
        && ((narrow.fits && narrow.fit === "")
          || (narrow.fit === "overflow" && narrow.fontSize === 13 && narrow.fullValue?.startsWith(value))),
      `${name}: the editor refits at 320`,
      narrow
    );
    check(narrow.listScroll <= narrow.listClient, `${name}: the list does not scroll sideways at 320`, narrow);
    await kept(narrow, "narrowing");

    await page.setViewportSize({ width: 386, height: 720 });
    await animationFrames(page);
    const restored = await managerEditorState(page, "m.example");
    check(
      restored.fontSize === wide.fontSize && restored.fits && restored.fit === "" && restored.fullValue === null,
      `${name}: the editor grows back at 386`,
      restored
    );
    await kept(restored, "widening");

    await managerControl(page, "m.example", "cancel-edit").click();
    await animationFrames(page);
    check(JSON.stringify(await targets()) === JSON.stringify({ detached: 0, editors: 0 }), `${name}: a cancelled editor is no longer watched`, await targets());
    await managerControl(page, "z.example", "edit-threshold").click();
    check((await targets()).editors === 1, `${name}: the next editor is watched`, await targets());
    await managerCloseButton(page).click();
    await animationFrames(page);
    check(JSON.stringify(await targets()) === JSON.stringify({ detached: 0, editors: 0 }), `${name}: closing the manager lets go of its editor`, await targets());
  } finally {
    await page.close();
  }
}

// A long draft never widens the list or the popup; the field stays whole and
// editable, and its complete text is written out below it, apart from the
// saved value in the row's summary.
async function managerEditorLongDraft(browser, origin, platform, check) {
  const name = `${platform} editor with 60 digits`;
  const page = await openFieldFixPopup(browser, origin, platform);
  try {
    await manageSitesButton(page).click();
    await managerControl(page, "m.example", "edit-threshold").click();
    const editor = managerControl(page, "m.example", "override-input");
    await editor.fill(SIXTY_DIGITS);
    await animationFrames(page);
    let state = await managerEditorState(page, "m.example");
    check(state.listScroll <= state.listClient, `${name}: the list does not scroll sideways`, [state.listClient, state.listScroll]);
    check(state.contentOverflow <= 0 && state.pageOverflow <= 0, `${name}: the popup does not scroll sideways`, [state.contentOverflow, state.pageOverflow]);
    check(state.insideList && state.focused, `${name}: the field stays whole inside the list, with focus`, state);
    check(
      state.fit === "overflow" && state.fullValue?.startsWith(`${SIXTY_DIGITS} `) && state.fullValueHidden === "true" && state.fullValueOverflow <= 0,
      `${name}: the complete draft is written out below the field`,
      [state.fit, state.fullValue, state.fullValueOverflow]
    );
    check(state.summary === "Własny próg · 8 ekranów", `${name}: the summary keeps the saved value`, state.summary);

    // Still editable from end to end.
    await page.keyboard.press("End");
    await page.keyboard.type("5");
    await page.keyboard.press("Home");
    await page.keyboard.type("9");
    state = await managerEditorState(page, "m.example");
    check(
      state.value === `9${SIXTY_DIGITS}5` && state.start === 1 && state.fullValue?.startsWith(`9${SIXTY_DIGITS}5 `),
      `${name}: both ends of the draft can be edited`,
      [state.value, state.start, state.fullValue]
    );
    await editor.fill("1,2,3,4,5,6,7,8,9,0,1,2,3,4,5,6,7,8,9,0,1,2,3,4,5,6,7,8,9,0");
    state = await managerEditorState(page, "m.example");
    check(state.fullValue === "1,2,3,4,5,6,7,8,9,0,1,2,3,4,5,6,7,8,9,0,1,2,3,4,5,6,7,8,9,0" && state.listScroll <= state.listClient, `${name}: an invalid long draft is written out as typed`, state.fullValue);
    await editor.fill("9,5");
    state = await managerEditorState(page, "m.example");
    check(state.fit === "" && state.fullValue === null, `${name}: a short draft needs no second line`, state);
    await managerControl(page, "m.example", "cancel-edit").click();
    await settlePopupWrites(page);
    check(await fieldFixWrites(page) === 0, `${name}: nothing is saved`);

    // The popup's own fields stay inside the popup too.
    await page.locator("#root").locator("#globalThresholdValue").fill(SIXTY_DIGITS);
    await animationFrames(page);
    const overflow = await page.evaluate(() => {
      const content = document.getElementById("root").shadowRoot.querySelector(".content");
      return [content.scrollWidth - content.clientWidth, document.scrollingElement.scrollWidth - window.innerWidth];
    });
    check(overflow[0] <= 0 && overflow[1] <= 0, `${platform} global field with 60 digits: the popup does not scroll sideways`, overflow);
  } finally {
    await page.close();
  }
}

// A refused save marks the editor invalid only until its text is corrected;
// the corrected draft still waits for Save.
async function managerEditorValidation(browser, origin, platform, check) {
  const name = `${platform} editor validation`;
  const page = await openFieldFixPopup(browser, origin, platform);
  try {
    await manageSitesButton(page).click();
    await managerControl(page, "m.example", "edit-threshold").click();
    const editor = managerControl(page, "m.example", "override-input");
    await editor.fill("0");
    await page.keyboard.press("Enter");
    await settlePopupWrites(page);
    let state = await managerEditorState(page, "m.example");
    check(
      state.invalid === "true" && state.valuenow === null && state.valuetext === "0" && state.focused && await fieldFixWrites(page) === 0,
      `${name}: saving 0 is refused, marked invalid, and keeps focus`,
      state
    );
    await editor.fill("4,5");
    state = await managerEditorState(page, "m.example");
    check(
      state.invalid === null && state.valuenow === "4.5" && state.valuetext === "4,5" && state.focused,
      `${name}: correcting it to 4,5 clears the invalid state`,
      state
    );
    await settlePopupWrites(page);
    check(
      await fieldFixWrites(page) === 0 && state.summary === "Własny próg · 8 ekranów",
      `${name}: the corrected draft is not saved on its own`,
      state.summary
    );
    await editor.fill("");
    await page.keyboard.press("Enter");
    state = await managerEditorState(page, "m.example");
    check(state.invalid === "true" && state.valuenow === null && state.focused, `${name}: saving an empty draft is refused too`, state);
    await page.keyboard.press("ArrowUp");
    state = await managerEditorState(page, "m.example");
    check(state.invalid === null && state.value === "8,5" && state.valuenow === "8.5", `${name}: stepping to a valid draft clears the invalid state`, state);
    await editor.fill("4,5");
    await page.keyboard.press("Enter");
    await settlePopupWrites(page);
    const stored = await storedSettings(page);
    check(
      stored.scrollNotifierSiteOverrides["m.example"] === 4.5 && await fieldFixWrites(page) === 1 && await managerActionCount(page, "m.example", "override-input") === 0,
      `${name}: Save writes the corrected 4,5 once`,
      stored.scrollNotifierSiteOverrides
    );
  } finally {
    await page.close();
  }
}

async function testThresholdInputFixes(browser, origin) {
  const { failures, check } = createCheckList("threshold input fixes");
  const runs = [];
  for (const platform of ["desktop", "android"]) {
    for (const draft of [ORDINARY_DRAFT, LONG_DECIMAL_DRAFT, LONG_ZEROS_DRAFT, LONG_INVALID_DRAFT]) {
      runs.push([`${platform} ${draftLabel(draft.text)} then Manage`, () => firstClickAfterDraft(browser, origin, platform, check, { draft, target: "manage" })]);
    }
    runs.push([`${platform} global draft then Manage`, () => firstClickAfterDraft(browser, origin, platform, check, { field: "globalThresholdValue", draft: LONG_DECIMAL_DRAFT, target: "manage" })]);
    for (const target of ["own Edit", "other Edit", "other switch"]) {
      for (const draft of [LONG_DECIMAL_DRAFT, LONG_ZEROS_DRAFT]) {
        runs.push([`${platform} ${draftLabel(draft.text)} then ${target}`, () => firstClickAfterDraft(browser, origin, platform, check, { draft, target })]);
      }
    }
    runs.push([`${platform} cancelled press`, () => pressCancelledAfterDraft(browser, origin, platform, check)]);
    runs.push([`${platform} keyboard`, () => keyboardLeavesLongDraft(browser, origin, platform, check)]);
    runs.push([`${platform} modified arrows`, () => modifiedArrowKeys(browser, origin, platform, check)]);
    runs.push([`${platform} editor long draft`, () => managerEditorLongDraft(browser, origin, platform, check)]);
    runs.push([`${platform} editor validation`, () => managerEditorValidation(browser, origin, platform, check)]);
  }
  for (const target of ["manage", "own Edit"]) {
    runs.push([`android touch then ${target}`, () => firstClickAfterDraft(browser, origin, "android", check, { draft: LONG_ZEROS_DRAFT, target, touch: true })]);
  }
  runs.push(["android editor resize", () => managerEditorAcrossResize(browser, origin, check)]);

  for (const [label, run] of runs) {
    try {
      await run();
    } catch (error) {
      failures.push(`${label} stopped: ${String(error.message).split("\n")[0]}`);
    }
  }
  if (failures.length > 0) {
    throw new Error(`${failures.length} threshold input fix checks failed:\n- ${failures.join("\n- ")}`);
  }
}

async function testReminderEditorPreview(browser, origin) {
  const acrossWidths = "Zażółć gęślą jaźń. Respirez et levez les yeux, puis souriez.";
  const page = await openIsolatedPopup(browser, origin, {
    platform: "android", width: 320, colorScheme: "dark",
    params: { locale: "pl-PL", text: acrossWidths },
  });
  const input = page.locator("#notificationText");
  const hint = page.locator("#notificationPreviewTruncation");
  const preview = page.locator(".preview-block .notification__title");
  const waitForHint = (visible) => hint.waitFor({ state: visible ? "visible" : "hidden", timeout: 5000 });
  const storedText = () => page.evaluate(async () => (await browser.storage.local.get(null)).scrollNotifierText);
  const defaultText = await input.getAttribute("placeholder");

  assert.equal(await preview.textContent(), acrossWidths, "loaded text supplies the preview");
  assert.deepEqual(await page.locator(".preview-block .notification__water svg").evaluateAll(
    (layers) => layers.map((svg) => getComputedStyle(svg).animationName)
  ), ["none", "none"], "the editor shows the resting wave");
  await waitForHint(true);
  assert.equal(await hint.textContent(), "Długi tekst może zostać skrócony do trzech wierszy.");
  assert.match(await input.getAttribute("aria-describedby"), /notificationPreviewTruncation/);
  assert.equal(await page.locator(".preview-block [aria-live], .preview-block [role=status]").count(), 0);

  await page.setViewportSize({ width: 386, height: 640 });
  await waitForHint(false);
  assert.equal(await input.getAttribute("aria-describedby"), "notificationTextHint");
  assert.equal(await preview.evaluate((element) => Math.round(
    element.clientHeight / parseFloat(getComputedStyle(element).lineHeight)
  )), 3, "three lines with a fractional line height fit without a hint");
  await page.setViewportSize({ width: 320, height: 640 });
  await waitForHint(true);

  for (const empty of ["", " \t \n "]) {
    await input.fill(empty);
    assert.equal(await input.inputValue(), empty, "the preview fallback leaves the active edit alone");
    assert.equal(await preview.textContent(), defaultText);
    await page.waitForFunction(async (value) => (
      (await browser.storage.local.get(null)).scrollNotifierText === value
    ), defaultText);
  }

  await input.fill("Początek i koniec");
  const pasted = " 👩🏽‍🚀 Café e\u0301 Żółć ";
  const edited = await input.evaluate((field, paste) => {
    field.setSelectionRange(8, 9);
    field.setRangeText(paste, 8, 9, "end");
    field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertFromPaste", data: paste }));
    return field.value;
  }, pasted);
  assert.equal(await preview.textContent(), edited, "the preview updates in the input event");
  await page.waitForFunction(async (text) => (await browser.storage.local.get(null)).scrollNotifierText === text, edited);
  assert.deepEqual(await input.evaluate((field) => [
    field.matches(":focus"), field.selectionStart, field.selectionEnd,
  ]), [true, 8 + pasted.length, 8 + pasted.length], "the paste and save preserve editing focus and caret");

  for (const longText of [
    "Odetchnij przez chwilę i wróć do lektury, kiedy zechcesz. ".repeat(5).trim(),
    "ŻółtyŚwietlik".repeat(40),
    "👩🏽‍🚀🧑‍🧑‍🧒🇵🇱e\u0301".repeat(35),
  ]) {
    await input.fill(longText);
    await waitForHint(true);
    assert.equal(await preview.textContent(), longText);
    await page.waitForFunction(async (text) => (await browser.storage.local.get(null)).scrollNotifierText === text, longText);
  }

  await page.locator(".reminder-editor__reset").focus();
  await page.keyboard.press("Enter");
  assert.equal(await input.inputValue(), defaultText);
  assert.equal(await preview.textContent(), defaultText);
  // Verify the reset also removes the hint where the default text fits.
  await page.setViewportSize({ width: 386, height: 640 });
  await waitForHint(false);
  assert.equal((await popupFocus(page)).id, "notificationText");
  assert.equal(await storedText(), defaultText);

  const imported = "Écoutez votre respiration.\n".repeat(25).trim();
  assert.equal(await importInHarness(page, importedSnapshot({ scrollNotifierText: imported })), true);
  await waitForHint(true);
  assert.equal(await input.inputValue(), imported, "import preserves the full multiline text");
  assert.equal(await preview.textContent(), imported);
  assert.equal(await storedText(), imported);
  assert.equal((await popupFocus(page)).id, "notificationText", "import keeps editing focus");
  assert.deepEqual(await page.evaluate(() => {
    const root = document.querySelector("#root").shadowRoot;
    return [document.documentElement.clientWidth, root.querySelector(".shell").scrollWidth];
  }), [386, 386], "the editor stays inside the popup");
  await page.close();
}

async function testEditedReminderLifecycle(browser, origin) {
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
  await installClosedShadowProbe(page);
  await page.goto(`${origin}${DISMISSAL_FIXTURE}`);
  await waitForReady(page);
  assert.deepEqual(await visibleReminder(page), { depth: 1, text: "ABC" });

  await page.evaluate(async () => {
    const popupRoot = document.createElement("div");
    popupRoot.id = "root";
    popupRoot.style.cssText = "position: fixed; top: 0; left: 0; width: 360px; height: 480px";
    document.body.appendChild(popupRoot);
    const { mountPopup } = await import("/shared/popup/popup-core.mjs");
    mountPopup();
  });
  const editor = page.locator("#notificationText");
  await editor.waitFor({ state: "visible", timeout: 5000 });
  const newText = "Wdech i wydech 🌊";
  await page.evaluate(() => {
    const area = browser.storage.local;
    const read = area.get;
    window.reminderSettingsReload = new Promise((resolve) => {
      area.get = function (...args) {
        const result = read.apply(this, args);
        area.get = read;
        // The content script's reaction to this read applies the settings.
        result.then(() => setTimeout(resolve, 0));
        return result;
      };
    });
  });
  await editor.fill(newText);
  assert.equal(await page.locator(".preview-block .notification__title").textContent(), newText);
  assert.deepEqual(await visibleReminder(page), { depth: 1, text: "ABC" });
  await page.evaluate(() => window.reminderSettingsReload);
  assert.deepEqual(await visibleReminder(page), { depth: 1, text: "ABC" }, "the open card keeps the original text after storage reload");
  await scrollToScreens(page, 0, 0);
  await scrollToScreens(page, 1.3, 1);
  assert.deepEqual(await visibleReminder(page), { depth: 1, text: newText });
  for (const depth of [2, 3]) {
    await scrollToScreens(page, depth + 0.3, depth);
    const reminder = await visibleReminder(page);
    assert.equal(reminder.depth, depth);
    assert.notEqual(reminder.text, newText, "deeper reminders keep their own messages");
  }
  await page.close();
}

async function testReminderEditorFeedback(browser, origin) {
  const page = await openIsolatedPopup(browser, origin, { platform: "desktop", width: 360 });
  const editor = page.locator("#notificationText");
  const live = page.locator(".footer [aria-live=polite]");
  const saved = await page.evaluate(() => browser.i18n.getMessage("statusAutoSaved"));
  await page.clock.install();
  await live.evaluate((region) => {
    window.reminderAnnouncements = [];
    new MutationObserver(() => {
      if (region.textContent) window.reminderAnnouncements.push(region.textContent);
    }).observe(region, { childList: true });
  });

  const burst = ["T", "Take", "Take a breath."];
  for (const text of burst) {
    await editor.fill(text);
    assert.equal(await page.locator(".preview-block .notification__title").textContent(), text);
    await page.clock.fastForward(140);
    assert.equal(await live.textContent(), "", "continuous edits have not had time to announce a save");
  }
  assert.deepEqual(await page.evaluate(() => window.__SURFACED_CAPTURE__.runtimeMessages
    .filter((message) => message.type === "SURFACED_SETTINGS_UPDATE" && "scrollNotifierText" in message.patch)
    .map((message) => message.patch.scrollNotifierText)), burst, "every edit sends its write immediately");
  assert.equal(await page.evaluate(async () => (await browser.storage.local.get(null)).scrollNotifierText), burst.at(-1));
  await page.clock.fastForward(700);
  assert.deepEqual(await page.evaluate(() => window.reminderAnnouncements), [saved], "one polite update for the burst");

  await page.evaluate(() => {
    const area = browser.storage.local;
    const write = area.set;
    area.set = (...args) => new Promise((resolve, reject) => {
      window.failReminderWrite = () => {
        area.set = write;
        window.__SURFACED_CAPTURE__.failureState.set = 1;
        write(...args).then(resolve, reject);
      };
    });
  });
  const failedText = "À bientôt 👋";
  await editor.fill(failedText);
  await page.clock.fastForward(800);
  assert.equal(await live.textContent(), "", "an outstanding write is never announced as saved");
  await page.evaluate(() => window.failReminderWrite());
  const retryButton = page.locator(".storage-state__retry");
  await retryButton.waitFor({ state: "visible", timeout: 5000 });
  assert.match(await page.locator(".storage-state[role=alert]").textContent(), /couldn't save/);
  assert.match((await popupFocus(page)).className, /storage-state__retry/);
  assert.deepEqual(await page.evaluate(() => window.reminderAnnouncements), [saved]);
  await page.keyboard.press("Enter");
  await waitForStatus(page, saved);
  assert.equal(await editor.inputValue(), failedText);
  assert.equal(await page.evaluate(async () => (await browser.storage.local.get(null)).scrollNotifierText), failedText);
  await page.close();
}

const REMINDER_EDITOR_VIEWPORTS = [["desktop", 360], ["android", 320]];

async function assertFooterFeedback(page, expected, message) {
  const feedback = await page.locator(".footer").evaluate((footer) => {
    const status = footer.querySelector(".status");
    return [
      status.classList.contains("visible") ? status.textContent : "",
      footer.querySelector(".status-announcement").textContent,
    ];
  });
  assert.deepEqual(feedback, [expected, expected], message);
}

async function testReminderEditorFeedbackOwnership(browser, origin) {
  for (const [platform, width] of REMINDER_EDITOR_VIEWPORTS) {
    const page = await openIsolatedPopup(browser, origin, {
      platform, width, params: { threshold: 7, locale: "pl-PL", tab: "https://forum.example/", siteOverrides: "forum.example:11" },
    });
    const editor = page.locator("#notificationText");
    const exportButton = page.locator("#settingsExport");
    const [saved, exportSuccess, exportError] = await page.evaluate(() => (
      ["statusAutoSaved", "settingsExportSuccess", "settingsExportError"].map((key) => browser.i18n.getMessage(key))
    ));
    await page.clock.install();

    for (const responseHeld of [false, true]) {
      for (const failExport of [true, false]) {
        const label = `${platform} export ${failExport ? "failure" : "success"}, ${responseHeld ? "late reply" : "scheduled save"}`;
        if (responseHeld) {
          await holdNextResponse(page, "SURFACED_SETTINGS_UPDATE");
        }
        await editor.fill(label);
        await settlePopupWrites(page);
        assert.equal((await importStoredSettings(page)).scrollNotifierText, label, "the text is persisted before feedback");
        if (responseHeld) {
          assert.equal(await page.evaluate(() => window.__heldResponse?.ok), true);
        }
        if (failExport) {
          await page.evaluate(() => {
            const send = browser.runtime.sendMessage;
            browser.runtime.sendMessage = (message) => {
              if (message.type !== "SURFACED_SETTINGS_GET") return send(message);
              browser.runtime.sendMessage = send;
              return Promise.reject(new Error("Controlled export read failure"));
            };
          });
        }
        const download = failExport ? null : page.waitForEvent("download");
        await exportButton.click();
        await download;
        const expected = failExport ? exportError : exportSuccess;
        await waitForStatus(page, expected);
        if (responseHeld) {
          await releaseHeldResponse(page);
        }
        await page.clock.fastForward(800);
        await assertFooterFeedback(page, expected, label);
        await page.clock.fastForward(800);
        await assertFooterFeedback(page, expected, `${label}: feedback keeps its display time`);
        await page.clock.fastForward(800);
        await assertFooterFeedback(page, "", `${label}: export feedback dismisses normally`);
        console.log(`    feedback ${label}: visible and live status agree until dismissal`);
      }
    }

    for (const [id, storedValue, readThreshold] of [
      ["globalThresholdValue", 7, (stored) => stored.scrollNotifierThreshold],
      ["siteThresholdValue", 11, (stored) => stored.scrollNotifierSiteOverrides["forum.example"]],
    ]) {
      const input = page.locator(`#${id}`);
      for (const responseHeld of [false, true]) {
        const label = `${platform} ${id}, ${responseHeld ? "late reply" : "scheduled save"}`;
        if (responseHeld) {
          await holdNextResponse(page, "SURFACED_SETTINGS_UPDATE");
        }
        await editor.fill(label);
        await settlePopupWrites(page);
        await input.fill("13,5");
        if (responseHeld) {
          await releaseHeldResponse(page);
        }
        await page.clock.fastForward(800);
        await assertFooterFeedback(page, "", label);
        assert.equal((await popupFocus(page)).id, id);
        assert.equal(await input.inputValue(), "13,5", "the delayed write reply keeps the edited value");
        assert.equal(readThreshold(await importStoredSettings(page)), storedValue, "the focused draft has no stored value yet");

        if (responseHeld) {
          await input.press("Enter");
          await waitForStatus(page, saved);
          await assertFooterFeedback(page, saved, "the threshold commit owns its save feedback");
          assert.equal(readThreshold(await importStoredSettings(page)), 13.5);
          await page.clock.fastForward(2300);
        } else {
          await input.press("Escape");
          assert.equal(await input.inputValue(), String(storedValue));
          assert.equal(readThreshold(await importStoredSettings(page)), storedValue, "Escape discards the draft");
          await page.clock.fastForward(800);
          await assertFooterFeedback(page, "", "Escape does not revive the obsolete text save");
        }
        console.log(`    feedback ${label}: draft leaves storage at ${storedValue}, ${responseHeld ? "Enter saves 13.5" : "Escape discards"}`);
      }
    }

    // A real click must still commit a long draft on release before Export acts.
    const global = page.locator("#globalThresholdValue");
    await global.fill(`12,5${"0".repeat(36)}`);
    const download = page.waitForEvent("download");
    await exportButton.click();
    const backup = JSON.parse(await fs.readFile(await (await download).path(), "utf8"));
    assert.equal(backup.settings.scrollNotifierThreshold, 12.5);
    assert.equal((await importStoredSettings(page)).scrollNotifierThreshold, 12.5);
    console.log(`    feedback ${platform}: first Export click commits and exports the long threshold draft`);
    await page.close();
  }
}

async function testReminderEditorReset(browser, origin) {
  for (const [platform, width] of REMINDER_EDITOR_VIEWPORTS) {
    const page = await openIsolatedPopup(browser, origin, { platform, width, params: { locale: "pl-PL" } });
    const editor = page.locator("#notificationText");
    const preview = page.locator(".preview-block .notification__title");
    const reset = page.locator(".reminder-editor__reset");
    const defaultText = await editor.inputValue();

    for (const text of ["", "    ", defaultText, `  ${defaultText}  `]) {
      await editor.fill("Treść do zastąpienia");
      await editor.fill(text);
      assert.equal(await editor.inputValue(), text, "fallback keeps the text being edited");
      assert.equal(await preview.textContent(), defaultText, "fallback is immediate");
      assert.equal(await reset.isDisabled(), true, "Reset is disabled for the effective default");
      await reset.evaluate((button) => button.focus());
      assert.equal((await popupFocus(page)).id, "notificationText", "the disabled Reset cannot take focus");
      await settlePopupWrites(page);
      assert.equal((await importStoredSettings(page)).scrollNotifierText, defaultText);
    }

    for (const keyboard of [false, true]) {
      await editor.fill("Własne przypomnienie");
      assert.equal(await reset.isEnabled(), true);
      if (keyboard) {
        await reset.focus();
        await page.keyboard.press("Enter");
      } else {
        await reset.click();
      }
      assert.equal((await popupFocus(page)).id, "notificationText", "Reset restores focus to the editor");
      assert.equal(await editor.inputValue(), defaultText);
      assert.equal(await preview.textContent(), defaultText);
      await settlePopupWrites(page);
      assert.equal((await importStoredSettings(page)).scrollNotifierText, defaultText);
    }
    console.log(`    reset ${platform}: effective defaults disable Reset, mouse and Enter restore editor focus`);
    await page.close();
  }
}

async function testReminderEditorFooter(browser, origin) {
  for (const [platform, width] of REMINDER_EDITOR_VIEWPORTS) {
    for (const reducedMotion of ["no-preference", "reduce"]) {
      const hostname = LAYOUT_HOSTNAMES.nearLimit;
      const page = await openIsolatedPopup(browser, origin, {
        platform, width, height: 600, params: { locale: "pl-PL", tab: `https://${hostname}/feed` },
        pageOptions: { reducedMotion },
      });
      const root = page.locator("#root");
      if (platform === "desktop") {
        await root.evaluate((element) => { element.style.height = "600px"; });
      }
      await page.clock.install();
      const footer = root.locator(".footer");
      const restingHeight = (await footer.boundingBox()).height;
      const status = footer.locator(".status");
      const siteSwitch = root.locator(".section-row:has(#siteEnabled) .switch");
      const editor = root.locator("#notificationText");
      const exportButton = root.locator("#settingsExport");
      const saved = await page.evaluate(() => browser.i18n.getMessage("statusAutoSaved"));
      if (reducedMotion === "reduce") {
        assert.equal(await status.evaluate((element) => getComputedStyle(element).transitionProperty), "none");
      }

      const waitForRest = () => page.waitForFunction((height) => {
        const footer = document.querySelector("#root").shadowRoot.querySelector(".footer");
        return !footer.querySelector(".status").classList.contains("visible")
          && footer.getBoundingClientRect().height === height;
      }, restingHeight, { timeout: 5000 });

      const showLongStatus = async () => {
        await siteSwitch.click();
        const message = await waitForStatus(page, hostname);
        await page.waitForFunction((height) => {
          const footer = document.querySelector("#root").shadowRoot.querySelector(".footer");
          return footer.getBoundingClientRect().height > height + 35
            && getComputedStyle(footer.querySelector(".status")).opacity === "1";
        }, restingHeight, { timeout: 5000 });
        return message;
      };

      // Scroll to the very bottom, measure the button
      // and footer during a real press, and count the button's native clicks.
      await exportButton.evaluate((button) => {
        button.dataset.clicks = "0";
        button.addEventListener("click", (event) => {
          event.stopImmediatePropagation();
          button.dataset.clicks = String(Number(button.dataset.clicks) + 1);
        }, { capture: true });
      });
      const measure = () => exportButton.evaluate((button) => {
        const { x, y, width, height } = button.getBoundingClientRect();
        const footer = button.getRootNode().querySelector(".footer");
        return { x, y, width, height, footer: footer.getBoundingClientRect().height, clicks: Number(button.dataset.clicks) };
      });
      const hold = async (label, during, expected, { cancel = false, animating = false } = {}) => {
        await exportButton.evaluate((button) => {
          const content = button.closest(".content");
          content.scrollTop = content.scrollHeight;
          window.scrollTo(0, document.documentElement.scrollHeight);
        });
        const target = await measure();
        await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2);
        await page.mouse.down();
        const before = await measure();
        if (animating) {
          assert.equal(await status.evaluate((element) => element.getAnimations()
            .some((animation) => animation.transitionProperty === "grid-template-rows" && animation.playState === "paused")), true);
        }
        await during();
        await assertFooterFeedback(page, expected, `${label}: feedback agrees while pressed`);
        const held = await measure();
        const moved = Math.max(Math.abs(held.x - before.x), Math.abs(held.y - before.y));
        assert.ok(moved < 0.5, `${label}: pressed export moved ${moved}px`);
        assert.ok(Math.abs(held.footer - before.footer) < 0.5, `${label}: footer height changed while pressed`);
        if (cancel) await page.mouse.move(2, 2);
        await page.mouse.up();
        const clicks = (await measure()).clicks - before.clicks;
        assert.equal(clicks, cancel ? 0 : 1, `${label}: native click count`);
        console.log(`    footer ${platform} ${reducedMotion} ${label}: height ${before.footer.toFixed(2)} → ${held.footer.toFixed(2)} px, export y ${before.y.toFixed(2)} → ${held.y.toFixed(2)} px, clicks ${clicks}`);
      };

      const original = await showLongStatus();
      await hold("automatic dismissal", () => page.clock.fastForward(2300), original);
      await waitForRest();
      await assertFooterFeedback(page, "", "dismissal clears the visible and live status");

      const long = await showLongStatus();
      await page.clock.fastForward(1200);
      await editor.fill("Nowsza wiadomość");
      await settlePopupWrites(page);
      await hold("long to short", () => page.clock.fastForward(1200), long);
      await waitForStatus(page, saved, long);
      await assertFooterFeedback(page, saved, "pending dismissal cannot clear the new save");
      assert.ok(Math.abs((await footer.boundingBox()).height - restingHeight) < 1);

      await holdNextResponse(page, "SURFACED_SETTINGS_UPDATE_SITE");
      await siteSwitch.click();
      await page.waitForFunction(() => window.__heldResponse?.ok === true);
      await hold("short to long, release away", () => releaseHeldResponse(page), saved, { cancel: true });
      const replacement = await waitForStatus(page, hostname, saved);
      await assertFooterFeedback(page, replacement, "cancelled activation still releases the queued status");
      await page.waitForFunction((height) => {
        const footer = document.querySelector("#root").shadowRoot.querySelector(".footer");
        return footer.getBoundingClientRect().height > height + 35;
      }, restingHeight);

      if (reducedMotion === "no-preference") {
        // Stretch the collapse so the test can reliably press mid-transition.
        await status.evaluate((element) => { element.style.transitionDuration = "140ms, 3s"; });
        await page.clock.fastForward(2300);
        await page.waitForFunction(() => document.getElementById("root").shadowRoot.querySelector(".status")
          .getAnimations().some((animation) => animation.transitionProperty === "grid-template-rows"
            && animation.currentTime > 200 && animation.currentTime < 1000));
        await editor.fill("Zmiana podczas zwijania stopki");
        await settlePopupWrites(page);
        await hold("replacement during collapse", () => page.clock.fastForward(800), "", { animating: true });
        await waitForStatus(page, saved);
        await assertFooterFeedback(page, saved, "update during the transition appears after release");
        await status.evaluate((element) => { element.style.transitionDuration = ""; });
        await page.clock.fastForward(2300);
        await waitForRest();
      } else {
        await page.clock.fastForward(2300);
        await waitForRest();
      }
      await page.close();
    }
  }
}

async function testReminderEditor(browser, origin) {
  for (const [label, test] of [
    ["preview, wrapping, paste, reset and import", testReminderEditorPreview],
    ["existing and subsequent reminders", testEditedReminderLifecycle],
    ["save announcements, storage failure and retry", testReminderEditorFeedback],
    ["export and threshold feedback ownership", testReminderEditorFeedbackOwnership],
    ["Reset availability and focus", testReminderEditorReset],
    ["footer collapse, replacement and held clicks", testReminderEditorFooter],
  ]) {
    const started = performance.now();
    await test(browser, origin);
    console.log(`  reminder editor: ${label} (${Math.round(performance.now() - started)} ms)`);
  }
}

const playwright = await loadPlaywright();
const server = await startServer();
const browserName = process.env.SURFACED_BROWSER === "firefox" ? "firefox" : "chromium";
const browser = await playwright[browserName].launch({
  headless: true,
  ...(browserName === "chromium" ? { executablePath: "/usr/bin/chromium" } : {}),
});

try {
  const smokeScope = process.env.SURFACED_SMOKE_SCOPE || "full";
  if (smokeScope === "viewport-depth") {
    console.log(`${browserName} ${browser.version()} viewport-depth`);
    await testViewportDepth(browser, server.origin, browserName);
  } else if (smokeScope === "permission-health") {
    await testPermissionHealthUi(browser, server.origin);
  } else if (smokeScope === "import-export") {
    await testPopupSettingsImportExport(browser, server.origin);
    await testSettingsImportWriteLock(browser, server.origin);
    await testSettingsImportAppearance(browser, server.origin);
    await testSettingsImportComparison(browser, server.origin);
    await testSettingsBackupSizeLimit(browser, server.origin);
  } else if (smokeScope === "store-scenes") {
    await testStoreScenes(browser, server.origin);
  } else if (smokeScope === "reminder-dismissal") {
    await testDismissedReminderAcrossSettingsChanges(browser, server.origin);
  } else if (smokeScope === "reminder-view") {
    await testReminderResponsiveness(browser, server.origin);
    await testLocalizedReminderFitsNarrowViewport(browser, server.origin);
    await testReducedMotion(browser, server.origin);
    await testReminderEditorPreview(browser, server.origin);
    await testReminderHiddenWhenPrinting(browser, server.origin);
  } else if (smokeScope === "reminder-editor") {
    await testReminderEditor(browser, server.origin);
  } else if (smokeScope === "popup-hostnames") {
    await testPopupHostnameLayout(browser, server.origin);
  } else if (smokeScope === "site-manager-performance") {
    await testSiteManagerRendering(browser, server.origin);
    await testPopupKeyboardAndSiteManager(browser, server.origin);
    await testSiteManagerEditorAcrossRebuilds(browser, server.origin);
    await testSiteManagerEditorAcrossImport(browser, server.origin);
    await testStaleSiteRemoval(browser, server.origin);
  } else if (smokeScope === "session-recovery") {
    await testSessionStateRecovery(browser, server.origin);
    await testRestoredPageSessionRefreshFailure(browser, server.origin);
    await testReminderCycleAndSessionPause(browser, server.origin);
  } else if (smokeScope === "threshold-schedule") {
    await testThresholdSchedule(browser, server.origin);
  } else if (smokeScope === "popup-accessibility") {
    await testForcedColorsSwitches(browser, server.origin);
  } else if (smokeScope === "threshold-inputs") {
    await testThresholdInputs(browser, server.origin);
  } else if (smokeScope === "threshold-input-fixes") {
    await testThresholdInputFixes(browser, server.origin);
  } else if (smokeScope === "threshold-drafts") {
    await testThresholdDraftEditing(browser, server.origin);
    await testThresholdDraftLifecycle(browser, server.origin);
    await testSiteThresholdDrafts(browser, server.origin);
    await testThresholdImportReconciliation(browser, server.origin);
    await testSiteManagerEditorAcrossImport(browser, server.origin);
    await testThresholdGenerationOrdering(browser, server.origin);
    await testLateSettingsResponses(browser, server.origin);
    await testStaleSiteRemoval(browser, server.origin);
    await testThresholdCommitAcknowledgement(browser, server.origin);
    await testThresholdGenerationReadFailures(browser, server.origin);
  } else {
    await testReminderResponsiveness(browser, server.origin);
    await testLocalizedReminderFitsNarrowViewport(browser, server.origin);
    await testReminderCycleAndSessionPause(browser, server.origin);
    await testDismissedReminderAcrossSettingsChanges(browser, server.origin);
    await testReminderEditor(browser, server.origin);
    await testRestoredPageSessionRefreshFailure(browser, server.origin);
    await testSessionStateRecovery(browser, server.origin);
    await testCanonicalRuntimeHostname(browser, server.origin);
    await testReducedMotion(browser, server.origin);
    await testReminderHiddenWhenPrinting(browser, server.origin);
    await testViewportDepth(browser, server.origin, browserName);
    await testPopupSessionUi(browser, server.origin);
    await testPermissionHealthUi(browser, server.origin);
    await testPopupKeyboardAndSiteManager(browser, server.origin);
    await testSiteManagerEditorAcrossRebuilds(browser, server.origin);
    await testSiteManagerRendering(browser, server.origin);
    await testPopupHostnameLayout(browser, server.origin);
    await testThresholdDraftEditing(browser, server.origin);
    await testThresholdDraftLifecycle(browser, server.origin);
    await testSiteThresholdDrafts(browser, server.origin);
    await testThresholdImportReconciliation(browser, server.origin);
    await testSiteManagerEditorAcrossImport(browser, server.origin);
    await testThresholdGenerationOrdering(browser, server.origin);
    await testLateSettingsResponses(browser, server.origin);
    await testStaleSiteRemoval(browser, server.origin);
    await testThresholdCommitAcknowledgement(browser, server.origin);
    await testThresholdGenerationReadFailures(browser, server.origin);
    await testThresholdSchedule(browser, server.origin);
    await testThresholdInputs(browser, server.origin);
    await testThresholdInputFixes(browser, server.origin);
    await testForcedColorsSwitches(browser, server.origin);
    await testPopupSettingsImportExport(browser, server.origin);
    await testSettingsImportWriteLock(browser, server.origin);
    await testSettingsImportAppearance(browser, server.origin);
    await testSettingsImportComparison(browser, server.origin);
    await testSettingsBackupSizeLimit(browser, server.origin);
    await testStoreScenes(browser, server.origin);
    await testFrenchLocalization(browser, server.origin);
  }
  console.log(`${browserName === "firefox" ? "Firefox" : "Chromium"} harness smoke: pass`);
} finally {
  await browser.close();
  await server.close();
}
