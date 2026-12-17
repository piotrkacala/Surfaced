(() => {
  // ── Configuration defaults ────────────────────────────────────────────────
  const {
    KEYS,
    STORAGE_KEYS,
    createDefaults,
    normalizeHostname,
    normalizeSettings,
  } = SurfacedSettings;
  const DEFAULT_TEXT = browser.i18n.getMessage("defaultNotificationText");
  const DEFAULT_SETTINGS = createDefaults(DEFAULT_TEXT);
  const DEFAULT_THRESHOLD_SCREENS = DEFAULT_SETTINGS[KEYS.threshold];
  const {
    MESSAGE_TYPES: SESSION_MESSAGE_TYPES,
    createSessionStateReader,
    parseSessionState,
  } = SurfacedSessionPause;
  const { createTrailingThrottle } = SurfacedScrollTracker;
  const THROTTLE_MS = 100;
  const SETTINGS_SETTLE_MS = 500;
  const NOTIFICATION_ID = "surfaced-notification-host";

  // ── State ─────────────────────────────────────────────────────────────────
  let globalThreshold = DEFAULT_THRESHOLD_SCREENS;
  let threshold = DEFAULT_THRESHOLD_SCREENS;
  let notificationText = DEFAULT_TEXT;
  let notificationVisible = false;
  let shadowHost = null;
  let lastSentBadgeValue = null;
  // Do not track with defaults until the persisted five-key snapshot is known.
  // The revision prevents a late startup read from replacing a newer change.
  let settingsStateKnown = false;
  let settingsStateRevision = 0;
  let settingsSettleTimer = null;
  // Set while a page that is not tracking waits for a settings read: the one a
  // restore starts, or the one after a storage change. Tracking resumes only
  // with the newest settings (ADR-008). A tracking page applies a change after
  // the settle window as before.
  let settingsRefreshPending = false;
  // Only a background reply or broadcast verifies the session state. While it
  // is unverified (at startup, while a restored page revalidates it, or after
  // failed reads), reminders and positive badges stay off. That is not a pause:
  // nothing is stored, and the next verified state decides (ADR-008).
  let sessionStateKnown = false;
  // The last verified state, kept while a restored page revalidates it.
  let sessionPaused = false;
  // Background resume count of the last verified state, or null if unknown.
  let sessionResumeCount = null;
  // How tracking takes up the scroll position when it next resumes:
  // "fresh" starts a new cycle there (at startup, and after a pause, a missed
  // pause and resume, or a failed read); "resync" keeps the cycle of a restored
  // page and charges nothing for movement in the wait; null while it tracks.
  // Either way the baseline is the position at the moment tracking resumes.
  let pendingBaseline = "fresh";
  let lastScrollTarget = document.documentElement;
  let throttledScroll = null;
  // A restored reminder stays in place, hidden, until tracking may resume.
  let notificationSuppressed = false;
  let notificationParts = null;

  // Depth Zones
  const ZONES = [
    { multiplier: 1, messageKey: "defaultNotificationText" },
    { multiplier: 2, messageKey: "notificationMid" },
    { multiplier: 3, messageKey: "notificationDeep" }
  ];
  const scrollTracker = SurfacedScrollTracker.createTracker({
    threshold: DEFAULT_THRESHOLD_SCREENS,
    viewportHeight: window.innerHeight,
    zoneMultipliers: ZONES.map((zone) => zone.multiplier),
  });

  // New global state flags
  let isGlobalEnabled = true;
  let disabledDomains = [];
  let siteOverrides = {};

  // Virtual scrolling & SPA state
  let lastUrl = window.location.href;
  let storedSettings = DEFAULT_SETTINGS;

  function getSiteThresholdOverride(hostname) {
    return siteOverrides[hostname] ?? null;
  }

  function applyStoredSettings(result, { replace = false } = {}) {
    storedSettings = normalizeSettings(
      replace ? result : { ...storedSettings, ...result },
      { defaultText: DEFAULT_TEXT }
    );
    globalThreshold = storedSettings[KEYS.threshold];
    notificationText = storedSettings[KEYS.text];
    isGlobalEnabled = storedSettings[KEYS.enabled];
    disabledDomains = storedSettings[KEYS.disabledDomains];
    siteOverrides = storedSettings[KEYS.siteOverrides];
  }

  // Tracking needs the persisted settings, the settings refresh of a restored
  // page, and a verified active session. Site enablement is checked apart.
  function trackingAllowed() {
    return settingsStateKnown && !settingsRefreshPending && sessionStateKnown && !sessionPaused;
  }

  function sendBadgeValue(value) {
    const normalizedValue = trackingAllowed() && value >= 1 ? Math.floor(value) : 0;
    if (normalizedValue === lastSentBadgeValue) {
      return;
    }

    lastSentBadgeValue = normalizedValue;
    browser.runtime.sendMessage({ type: "SCROLL_DEPTH", value: normalizedValue }).catch(() => { });
  }

  setInterval(() => {
    if (window.location.href !== lastUrl) {
      const oldUrl = lastUrl;
      lastUrl = window.location.href;

      try {
        const oldObj = new URL(oldUrl);
        const newObj = new URL(lastUrl);

        // Heuristic to distinguish between SPA navigation and infinite scroll URL updates.
        // We reset tracking if:
        // 1. The pathname changed (likely a new view/page).
        // 2. OR we are near the top of the scrollable area (likely a new page load
        //    even if the pathname is the same, e.g. YouTube video changes).
        // This prevents the notification from disappearing on sites like Pepper.pl
        // where scrolling deep triggers a URL query update (?page=2) but is still the same list.
        const pathChanged = oldObj.pathname !== newObj.pathname;
        const scrollTop = window.scrollY
          || document.documentElement.scrollTop
          || scrollTracker.snapshot().scrollTop;
        const nearTop = scrollTop < window.innerHeight * 0.5;

        if (pathChanged || nearTop) {
          resetScrollTracking();
        }
      } catch (e) {
        // Fallback for invalid URLs: reset to be safe
        resetScrollTracking();
      }
    }
  }, 500);

  function resetScrollTracking({ cancelPending = true } = {}) {
    if (cancelPending) {
      throttledScroll?.cancel();
    }
    scrollTracker.reset("runtime-reset");
    removeNotification();
    sendBadgeValue(0);
  }

  // ── Load settings from storage ────────────────────────────────────────────
  function loadStoredSettings() {
    const requestRevision = settingsStateRevision;

    browser.storage.local.get(STORAGE_KEYS).then((result) => {
      if (requestRevision !== settingsStateRevision) {
        return;
      }

      applyStoredSettings(result, { replace: true });
      settingsStateKnown = true;
      settingsRefreshPending = false;
      evaluateActiveState();
    }).catch((error) => {
      if (requestRevision !== settingsStateRevision) {
        return;
      }

      console.error("Failed to load Surfaced settings", error);
      // A failed refresh keeps the last known snapshot; only an unknown
      // startup state must fail closed.
      if (!settingsStateKnown) {
        resetScrollTracking();
        return;
      }
      // A restored page then resumes with that snapshot once its session is
      // verified, as a page that was never cached would; the next storage
      // change reloads it.
      if (settingsRefreshPending) {
        settingsRefreshPending = false;
        evaluateActiveState();
      }
    });
  }

  loadStoredSettings();

  browser.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local" || !STORAGE_KEYS.some((key) => changes[key])) {
      return;
    }

    settingsStateRevision += 1;
    if (!settingsStateKnown) {
      // A change can race the startup read. Reload the complete snapshot so
      // unchanged persisted fields are not replaced with defaults.
      loadStoredSettings();
      return;
    }

    // A page that is not tracking, such as a restored page still waiting for
    // its session, must not resume with the settings this change replaces.
    if (!trackingAllowed()) {
      settingsRefreshPending = true;
    }

    // Threshold drafts never reach storage (ADR-007), so every change here is
    // committed. Reloading once a burst settles, such as rapid stepper clicks
    // or leaving a field and then toggling a switch, keeps a page from briefly
    // applying an in-between combination of committed changes.
    clearTimeout(settingsSettleTimer);
    settingsSettleTimer = setTimeout(() => {
      settingsSettleTimer = null;
      loadStoredSettings();
    }, SETTINGS_SETTLE_MS);
  });

  // ── Listen for updates from popup ─────────────────────────────────────────
  browser.runtime.onMessage.addListener((message) => {
    if (message.type === SESSION_MESSAGE_TYPES.changed) {
      const state = parseSessionState(message);
      if (state) {
        // A broadcast is authoritative: it ends any pending read or retry.
        sessionReader.cancel();
        applySessionPaused(state.paused, state.resumeCount);
      }
      return;
    }

    if (message.type === "SET_THRESHOLD") {
      settingsStateRevision += 1;
      const nextSettings = {
        [KEYS.threshold]: message.value,
      };
      if (message.text !== undefined) {
        nextSettings[KEYS.text] = message.text;
      }
      if (message.enabled !== undefined) {
        nextSettings[KEYS.enabled] = message.enabled;
      }
      if (message.disabledDomains !== undefined) {
        nextSettings[KEYS.disabledDomains] = message.disabledDomains;
      }
      if (message.siteOverrides !== undefined) {
        nextSettings[KEYS.siteOverrides] = message.siteOverrides;
      }

      applyStoredSettings(nextSettings);
      // The revision change drops a pending read, so a restore needs a new one.
      if (!settingsStateKnown || settingsRefreshPending) {
        loadStoredSettings();
        return;
      }
      evaluateActiveState();
    }
  });

  // Reads are retried a few times, never on scroll and never as polling; an
  // attempt with no answer within its timeout counts as failed. After the last
  // retry the page stays quiet until a broadcast, a restore from the
  // back/forward cache, or the page becoming visible again.
  const sessionReader = createSessionStateReader({
    request: () => browser.runtime.sendMessage({ type: SESSION_MESSAGE_TYPES.get }),
    onState: (state) => applySessionPaused(state.paused, state.resumeCount),
    onFailure: (error, { attempt, final }) => {
      suspendUnverifiedSession();
      if (final) {
        console.warn(`Surfaced could not read the session pause state after ${attempt} attempts`, error);
      }
    },
  });

  // A failed read leaves the page without a verified state. A reminder kept
  // from before, such as a restored page's, may belong to a session that has
  // since been paused, so it goes, and the next active state starts afresh.
  function suspendUnverifiedSession() {
    sessionStateKnown = false;
    endCycle();
  }

  // Ends the current cycle now. Its reminder and badge go at once; the fresh
  // cycle starts when tracking resumes, wherever the page is then.
  function endCycle() {
    pendingBaseline = "fresh";
    throttledScroll?.cancel();
    removeNotification();
    sendBadgeValue(0);
  }

  let isEnabledOnSite = true;

  function evaluateActiveState() {
    const myHostname = normalizeHostname(window.location.hostname);
    isEnabledOnSite = isGlobalEnabled && (!myHostname || !disabledDomains.includes(myHostname));

    const siteThreshold = myHostname ? getSiteThresholdOverride(myHostname) : null;
    threshold = isEnabledOnSite && siteThreshold !== null ? siteThreshold : globalThreshold;

    if (!settingsStateKnown) {
      resetScrollTracking();
      return;
    }

    if (!sessionStateKnown) {
      // Tracking is already off. The verified session state evaluates again,
      // so a restored page that turns out unchanged keeps its cycle.
      return;
    }

    if (sessionPaused) {
      resetScrollTracking();
      return;
    }

    if (settingsRefreshPending) {
      // A restored page waits for its refreshed settings before it applies
      // the enabled state, threshold or reminder it had before.
      return;
    }

    if (!isEnabledOnSite) {
      resetScrollTracking();
      return;
    }

    if (pendingBaseline !== null) {
      resumeTracking();
      return;
    }

    applyTrackerResult(scrollTracker.setThreshold(threshold));
    handleScroll(null);
  }

  // The one point where tracking resumes after it stopped, reached once the
  // session is verified and active, the newest settings are read, and the
  // page is enabled. The tracker takes the final threshold and then the
  // current position, and only the resulting state is published, so nothing
  // computed from an old threshold or position reaches the badge or the page.
  function resumeTracking() {
    const mode = pendingBaseline;
    pendingBaseline = null;
    throttledScroll?.cancel();
    const context = currentScrollContext();

    if (mode === "fresh") {
      if (context) {
        scrollTracker.rebase(context, "tracking-resumed");
      } else {
        scrollTracker.reset("tracking-resumed");
      }
    }

    // A restored cycle meets the final threshold where it stood before the
    // page was cached, then the movement made since (tracker.resync()).
    let state = scrollTracker.setThreshold(threshold);
    if (mode === "resync" && context) {
      state = scrollTracker.resync(context);
    }

    sendBadgeValue(state.badgeValue);
    if (!state.notificationVisible) {
      removeNotification();
    } else if (notificationParts?.zoneIndex === state.currentZoneIndex) {
      revealNotification();
    } else {
      removeNotification();
      createNotification(state.currentZoneIndex);
    }
  }

  // ── Build notification ────────────────────────────────────────────────────
  function createNotification(zoneIdx) {
    const zone = ZONES[zoneIdx];
    // Use user-customized text only for the shallow zone (index 0)
    const text = zoneIdx === 0 ? notificationText : browser.i18n.getMessage(zone.messageKey);

    shadowHost = document.createElement("div");
    shadowHost.id = NOTIFICATION_ID;

    shadowHost.style.cssText = `
      all: initial;
      box-sizing: border-box;
      display: block;
      position: fixed;
      top: auto;
      right: 0;
      bottom: 0;
      left: 0;
      width: 100%;
      min-width: 0;
      max-width: none;
      height: auto;
      margin: 0;
      padding: 0 0 env(safe-area-inset-bottom, 0px) 0;
      visibility: visible;
      opacity: 1;
      transform: none;
      filter: none;
      z-index: 2147483647;
      pointer-events: none;
      isolation: isolate;
      direction: ltr;
    `;

    const shadow = shadowHost.attachShadow({ mode: "closed" });

    // ── Styles ──────────────────────────────────────────────────────────────
    const style = document.createElement("style");
    style.textContent = SurfacedReminderView.createReminderStyles() + `
      .notification {
        margin: 0 auto 20px auto;
        width: calc(100% - 24px);
        max-width: 520px;
        pointer-events: all;
      }

      @media (max-width: 386px) {
        .notification {
          margin-bottom: 12px;
        }
      }

      /* A fixed host would repeat on every printed page. The shadow tree's
         !important outranks the host's inline display and any page rule. */
      @media print {
        :host {
          display: none !important;
        }
      }
    `;

    // ── Structure ────────────────────────────────────────────────────────────
    const { card } = SurfacedReminderView.createReminderCard({
      depth: zoneIdx + 1,
      text,
      dismissLabel: browser.i18n.getMessage("ariaNotificationDismiss"),
      onDismiss: () => dismissNotification(zoneIdx),
    });

    // Empty unless the reminder is suppressed. Like the print rule, an
    // !important rule in the closed shadow tree outranks the host's inline
    // style and any page rule.
    const suppression = document.createElement("style");

    shadow.appendChild(style);
    shadow.appendChild(suppression);
    shadow.appendChild(card);
    document.body.appendChild(shadowHost);

    notificationVisible = true;
    notificationSuppressed = false;
    notificationParts = {
      card,
      suppression,
      liveRegion: card.querySelector("[aria-live]"),
      zoneIndex: zoneIdx,
    };
  }

  // ── Remove notification ───────────────────────────────────────────────────
  function removeNotification() {
    if (shadowHost) {
      shadowHost.remove();
      shadowHost = null;
    }
    notificationVisible = false;
    notificationSuppressed = false;
    notificationParts = null;
  }

  // Hides a reminder kept from before a restore while the page verifies its
  // state: not rendered, not reachable by pointer or focus, and silent. The
  // element stays, so an unchanged state shows it again without replaying its
  // entrance animation.
  function suppressNotification() {
    if (!notificationParts || notificationSuppressed) {
      return;
    }

    const { card, suppression, liveRegion } = notificationParts;
    notificationSuppressed = true;
    notificationParts.liveValue = liveRegion?.getAttribute("aria-live");
    suppression.textContent = ":host { visibility: hidden !important; }";
    card.inert = true;
    liveRegion?.setAttribute("aria-live", "off");
  }

  function revealNotification() {
    if (!notificationParts || !notificationSuppressed) {
      return;
    }

    const { card, suppression, liveRegion, liveValue } = notificationParts;
    notificationSuppressed = false;
    suppression.textContent = "";
    card.inert = false;
    // The live region comes back only after the browser has exposed the
    // reminder again, two frames later, so it is not announced a second time.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (notificationParts?.liveRegion === liveRegion && !notificationSuppressed) {
        liveRegion?.setAttribute("aria-live", liveValue);
      }
    }));
  }

  function dismissNotification(zoneIdx) {
    scrollTracker.dismiss(zoneIdx);
    removeNotification();
  }

  // ── Scroll logic ──────────────────────────────────────────────────────────
  function applyTrackerResult(result) {
    if (!trackingAllowed()) {
      removeNotification();
      sendBadgeValue(0);
      return;
    }

    sendBadgeValue(result.badgeValue);

    if (result.notificationAction === "hide") {
      removeNotification();
      return;
    }

    if (result.notificationAction === "replace") {
      removeNotification();
      createNotification(result.currentZoneIndex);
      return;
    }

    if (result.notificationAction === "show") {
      createNotification(result.currentZoneIndex);
    }
  }

  function resolveScrollContext(event = null, fallbackTarget = null) {
    const rawTarget = event?.target ?? fallbackTarget ?? document;
    const scrollingElement = document.scrollingElement || document.documentElement;

    if (
      rawTarget === document
      || rawTarget === window
      || rawTarget === document.documentElement
      || rawTarget === document.body
    ) {
      return {
        target: scrollingElement,
        scrollTop: window.scrollY || scrollingElement.scrollTop || 0,
      };
    }

    if (rawTarget && rawTarget.nodeType === Node.ELEMENT_NODE) {
      // Ignore tiny scrolling areas (like small code blocks or dropdowns).
      if (!rawTarget.clientHeight || rawTarget.clientHeight < window.innerHeight * 0.5) {
        return null;
      }

      return {
        target: rawTarget,
        scrollTop: rawTarget.scrollTop,
      };
    }

    return null;
  }

  // The current position of the last active target, or of the document. A
  // later switch to another target establishes its own baseline as usual.
  function currentScrollContext() {
    const context = resolveScrollContext(null, lastScrollTarget)
      || resolveScrollContext();

    if (!context) {
      return null;
    }

    lastScrollTarget = context.target;
    return { ...context, viewportHeight: window.innerHeight };
  }

  // Applies a verified state from a read or a broadcast. The resume count has
  // already been parsed: a safe non-negative integer, or null if unknown.
  function applySessionPaused(nextPaused, resumeCount = null) {
    // Each real resume increments the count. A change this page did not see as
    // a paused-to-active transition means a complete pause and resume happened
    // while messages could not reach it, e.g. in the back/forward cache.
    const missedResume = resumeCount !== null
      && sessionResumeCount !== null
      && resumeCount !== sessionResumeCount;
    sessionStateKnown = true;
    sessionPaused = nextPaused === true;
    if (resumeCount !== null) {
      sessionResumeCount = resumeCount;
    }
    throttledScroll?.cancel();

    // A pause, or a pause and resume this page missed, ends the cycle. The
    // fresh one starts when tracking resumes, which may still wait for
    // settings. A restored page whose last verified state was active and
    // unchanged keeps its cycle.
    if (sessionPaused || missedResume) {
      endCycle();
    }

    if (sessionPaused) {
      return;
    }

    evaluateActiveState();
  }

  function handleScroll(event) {
    if (!trackingAllowed() || !isEnabledOnSite) {
      return;
    }

    const context = resolveScrollContext(event, lastScrollTarget);
    if (!context) return;

    lastScrollTarget = context.target;

    applyTrackerResult(scrollTracker.observe({
      ...context,
      viewportHeight: window.innerHeight,
    }));
  }

  function onScroll(event) {
    const context = resolveScrollContext(event);
    if (!context) return;

    // Remember the live target even while paused, so manual resume can rebase
    // at its current position without counting movement from the pause window.
    lastScrollTarget = context.target;

    if (!trackingAllowed()) {
      throttledScroll.cancel();
      return;
    }

    throttledScroll(event);
  }

  // ── Init ──────────────────────────────────────────────────────────────────
  throttledScroll = createTrailingThrottle(handleScroll, THROTTLE_MS);

  // Use capture: true so we intercept scrolling on ANY element, not just the window.
  window.addEventListener("scroll", onScroll, { passive: true, capture: true });

  // Tab messages sent while a page sits in the back/forward cache are dropped,
  // and browsers clear tab-specific badges on navigation. A restored page must
  // resynchronize settings and session pause, then republish its badge.
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted) {
      return;
    }

    lastSentBadgeValue = null;
    clearTimeout(settingsSettleTimer);
    settingsSettleTimer = null;
    settingsStateRevision += 1;
    // Session and settings from before the page was cached may both be
    // stale. Tracking resumes only once the session is verified and the
    // settings are read again; that also republishes the badge. Until then the
    // cycle is kept, scrolling adds nothing, and a reminder stays hidden.
    sessionStateKnown = false;
    settingsRefreshPending = true;
    if (pendingBaseline === null) {
      pendingBaseline = "resync";
    }
    throttledScroll.cancel();
    suppressNotification();
    sessionReader.start("session-restore");
    loadStoredSettings();
  });

  // Once the retries are used up, a page that becomes visible again, such as
  // a tab switched back to, starts another bounded series of reads instead of
  // waiting for a broadcast. A page with a verified state sends nothing.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && !sessionStateKnown && !sessionReader.pending) {
      sessionReader.start("session-visible");
    }
  });

  sessionReader.start("session-startup");
})();
