(function initializeSurfacedSettingsImport(root, factory) {
  const api = factory(root.SurfacedSettings);

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }

  root.SurfacedSettingsImport = api;

  if (typeof document !== "undefined") {
    const mount = () => api.mountSettingsImportPage();
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", mount, { once: true });
    } else {
      mount();
    }
  }
})(typeof globalThis !== "undefined" ? globalThis : this, (settingsApi) => {
  "use strict";

  const KEYS = settingsApi.KEYS;

  const VALUE_ERROR_CODES = new Set([
    "IMPORT_THRESHOLD_INVALID",
    "IMPORT_TEXT_INVALID",
    "IMPORT_ENABLED_INVALID",
    "IMPORT_DISABLED_DOMAINS_INVALID",
    "IMPORT_OVERRIDES_INVALID",
    "IMPORT_OVERRIDE_INVALID",
  ]);

  // Site details render nothing while collapsed, then grow in batches, so a
  // backup with thousands of sites never builds thousands of rows at once.
  const SITE_DETAILS_FIRST_BATCH = 50;
  const SITE_DETAILS_BATCH = 200;
  // Longer reminder text is cut at a grapheme boundary in the comparison.
  const TEXT_PREVIEW_MAX_GRAPHEMES = 280;

  // Removed rules come first: they are the change a backup can hide best.
  const SITE_CHANGE_KINDS = Object.freeze(["removed", "changed", "added"]);

  function createError(code, cause) {
    const error = new Error(code, cause ? { cause } : undefined);
    error.code = code;
    return error;
  }

  function importErrorMessageKey(error) {
    const code = String(error?.code || error?.message || "IMPORT_UNKNOWN");

    if (code === "IMPORT_FILE_TOO_LARGE") return "settingsImportErrorTooLarge";
    if (code === "IMPORT_JSON_INVALID") return "settingsImportErrorJson";
    if (code === "IMPORT_VERSION_UNSUPPORTED") return "settingsImportErrorVersion";
    if (code === "IMPORT_HOSTNAME_INVALID") return "settingsImportErrorHostname";
    if (code === "IMPORT_HOSTNAME_DUPLICATE") return "settingsImportErrorDuplicateHost";
    if (VALUE_ERROR_CODES.has(code)) return "settingsImportErrorValues";
    if (code === "IMPORT_FILE_READ_FAILED") return "settingsImportErrorRead";
    if (code.startsWith("IMPORT_")) return "settingsImportErrorStructure";
    // Any other code is an answer from the background that refused or failed
    // the write, such as STORAGE_WRITE_FAILED or SETTINGS_REPLACE_PENDING. The
    // store rolls back a failed import, so nothing was applied.
    return "settingsImportErrorWrite";
  }

  // What a reply to a confirmed import says happened. Only a well-formed
  // answer settles it: a rejected or empty reply leaves the result unknown.
  function confirmationOutcome(response) {
    if (!response || typeof response !== "object" || typeof response.ok !== "boolean") {
      return { kind: "unknown" };
    }
    if (response.ok) {
      return { kind: "applied" };
    }
    if (response.error === "SETTINGS_CHANGED") {
      return { kind: "changed" };
    }
    return { kind: "refused", messageKey: importErrorMessageKey({ code: response.error }) };
  }

  async function readSettingsFile(file) {
    if (file.size > settingsApi.SETTINGS_IMPORT_MAX_BYTES) {
      throw createError("IMPORT_FILE_TOO_LARGE");
    }

    let text;
    try {
      text = await file.text();
    } catch (error) {
      throw createError("IMPORT_FILE_READ_FAILED", error);
    }

    return settingsApi.parseSettingsImport(text, { byteLength: file.size });
  }

  // Whether Surfaced could export these settings again once imported. The
  // exporter decides, compact fallback included, with a new export date: the
  // backup's own exportedAt may be written at another length. Only the size
  // limit counts; any other failure is not a reason to warn about size.
  function exceedsExportLimit(settings, serialize = settingsApi.serializeSettingsExport) {
    try {
      serialize(settings);
      return false;
    } catch (error) {
      return error?.code === "EXPORT_FILE_TOO_LARGE";
    }
  }

  // Every hostname with a saved rule: reminders off, a custom threshold, or
  // both. One hostname is one entry, however many rules it has.
  function siteRules(settings) {
    const rules = new Map();
    settings[KEYS.disabledDomains].forEach((hostname) => {
      rules.set(hostname, { disabled: true, threshold: null });
    });
    Object.entries(settings[KEYS.siteOverrides]).forEach(([hostname, threshold]) => {
      const rule = rules.get(hostname) || { disabled: false, threshold: null };
      rule.threshold = threshold;
      rules.set(hostname, rule);
    });
    return rules;
  }

  const NO_RULE = Object.freeze({ disabled: false, threshold: null });

  // Compares two validated snapshots. Each hostname lands in at most one of
  // removed (it has rules now and none after), added (the reverse) or changed
  // (rules on both sides that differ in any part), so the counts add up to the
  // number of affected sites.
  function compareSettings(current, imported) {
    const before = siteRules(current);
    const after = siteRules(imported);
    const hostnames = Array.from(new Set([...before.keys(), ...after.keys()]))
      .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
    const sites = { removed: [], changed: [], added: [] };

    hostnames.forEach((hostname) => {
      const was = before.get(hostname);
      const will = after.get(hostname);
      if (!was) {
        sites.added.push({ hostname, before: NO_RULE, after: will });
      } else if (!will) {
        sites.removed.push({ hostname, before: was, after: NO_RULE });
      } else if (was.disabled !== will.disabled || was.threshold !== will.threshold) {
        sites.changed.push({ hostname, before: was, after: will });
      }
    });

    const field = (key) => ({
      before: current[key],
      after: imported[key],
      changed: current[key] !== imported[key],
    });
    const affected = sites.removed.length + sites.changed.length + sites.added.length;
    const comparison = {
      threshold: field(KEYS.threshold),
      text: field(KEYS.text),
      enabled: field(KEYS.enabled),
      sites: {
        ...sites,
        affected,
        beforeCount: before.size,
        afterCount: after.size,
        hasChanges: affected > 0,
      },
    };
    comparison.identical = !comparison.threshold.changed
      && !comparison.text.changed
      && !comparison.enabled.changed
      && affected === 0;
    return comparison;
  }

  function formatExportDate(value, locale) {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) {
      return String(value);
    }
    try {
      return new Intl.DateTimeFormat(locale || undefined, { dateStyle: "long", timeStyle: "short" }).format(date);
    } catch (error) {
      return date.toISOString();
    }
  }

  // The start of a long text, cut between graphemes so an emoji or an accent
  // is never split.
  function shortenText(value, maxGraphemes = TEXT_PREVIEW_MAX_GRAPHEMES) {
    if (value.length <= maxGraphemes) {
      return value;
    }
    const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(value);
    let remaining = maxGraphemes;
    for (const { index } of segments) {
      if (remaining === 0) return `${value.slice(0, index)}…`;
      remaining -= 1;
    }
    return value;
  }

  function mountSettingsImportPage({
    browserApi = globalThis.browser,
    documentApi = globalThis.document,
  } = {}) {
    const root = documentApi?.getElementById("settingsImportRoot");
    if (!root || root.dataset.mounted === "true") {
      return null;
    }

    root.dataset.mounted = "true";
    const msg = (key, ...substitutions) => browserApi.i18n.getMessage(key, substitutions);
    const uiLanguage = browserApi.i18n.getUILanguage();
    if (uiLanguage) documentApi.documentElement.lang = uiLanguage;
    documentApi.title = `${msg("settingsImportPageTitle")} · ${msg("extensionName")}`;

    root.innerHTML = `
      <main class="import-page">
        <article class="import-card">
          <header class="brand">
            <span class="brand__mark" aria-hidden="true">
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="3,3 8,7 13,3" />
                <polyline points="3,7 8,11 13,7" opacity="0.55" />
                <polyline points="3,11 8,15 13,11" opacity="0.2" />
              </svg>
            </span>
            <span id="extensionName" class="brand__name"></span>
          </header>
          <input id="settingsImportFile" class="visually-hidden" type="file" accept=".json,application/json" tabindex="-1" />

          <section id="importStart" class="state-panel">
            <p id="importEyebrow" class="eyebrow"></p>
            <h1 id="importTitle" tabindex="-1"></h1>
            <p id="importDescription" class="lead"></p>
            <div class="notice-list">
              <p id="replaceNotice" class="notice"></p>
              <p id="pauseNotice" class="notice notice--quiet"></p>
            </div>
            <div class="file-control">
              <label id="chooseFileLabel" class="button button--primary" for="settingsImportFile" role="button" tabindex="0"></label>
              <p id="acceptedFormat" class="file-control__hint"></p>
            </div>
          </section>

          <p id="importError" class="message message--error" role="alert" aria-live="assertive" tabindex="-1" hidden></p>

          <section id="importPreview" class="state-panel preview" aria-labelledby="previewTitle" hidden>
            <p id="previewEyebrow" class="eyebrow"></p>
            <h2 id="previewTitle" tabindex="-1"></h2>
            <div class="backup-file">
              <p id="backupFile" class="backup-file__name"><span id="backupFileLabel" class="visually-hidden"></span><span id="backupFileName" dir="auto"></span></p>
              <p id="backupExportedAt" class="backup-file__date"></p>
            </div>
            <div id="comparison" class="comparison" hidden>
              <p id="comparisonSummary" class="comparison__summary"></p>
              <div class="change-list">
                <div id="changeThreshold" class="change" data-state="same">
                  <div class="change__head">
                    <h3 id="changeThresholdLabel" class="change__label"></h3>
                    <p id="changeThresholdStatus" class="change__status"></p>
                  </div>
                  <p id="changeThresholdSame" class="change__same" dir="auto"></p>
                  <dl id="changeThresholdValues" class="change__values" hidden>
                    <div><dt id="changeThresholdBeforeLabel"></dt><dd id="changeThresholdBefore" dir="auto"></dd></div>
                    <div><dt id="changeThresholdAfterLabel"></dt><dd id="changeThresholdAfter" class="change__after" dir="auto"></dd></div>
                  </dl>
                </div>
                <div id="changeText" class="change" data-state="same">
                  <div class="change__head">
                    <h3 id="changeTextLabel" class="change__label"></h3>
                    <p id="changeTextStatus" class="change__status"></p>
                  </div>
                  <button id="textDetailsToggle" class="disclosure" type="button" aria-expanded="false" aria-controls="changeTextSame changeTextValues" hidden></button>
                  <p id="changeTextSame" class="change__same" dir="auto"></p>
                  <dl id="changeTextValues" class="change__values" hidden>
                    <div><dt id="changeTextBeforeLabel"></dt><dd id="changeTextBefore" dir="auto"></dd></div>
                    <div><dt id="changeTextAfterLabel"></dt><dd id="changeTextAfter" class="change__after" dir="auto"></dd></div>
                  </dl>
                </div>
                <div id="changeEnabled" class="change" data-state="same">
                  <div class="change__head">
                    <h3 id="changeEnabledLabel" class="change__label"></h3>
                    <p id="changeEnabledStatus" class="change__status"></p>
                  </div>
                  <p id="changeEnabledSame" class="change__same" dir="auto"></p>
                  <dl id="changeEnabledValues" class="change__values" hidden>
                    <div><dt id="changeEnabledBeforeLabel"></dt><dd id="changeEnabledBefore" dir="auto"></dd></div>
                    <div><dt id="changeEnabledAfterLabel"></dt><dd id="changeEnabledAfter" class="change__after" dir="auto"></dd></div>
                  </dl>
                </div>
                <div id="changeSites" class="change" data-state="same">
                  <div class="change__head">
                    <h3 id="changeSitesLabel" class="change__label"></h3>
                    <p id="changeSitesStatus" class="change__status"></p>
                  </div>
                  <p id="changeSitesSame" class="change__same" dir="auto"></p>
                  <dl id="changeSitesValues" class="change__values" hidden>
                    <div><dt id="changeSitesBeforeLabel"></dt><dd id="changeSitesBefore" dir="auto"></dd></div>
                    <div><dt id="changeSitesAfterLabel"></dt><dd id="changeSitesAfter" class="change__after" dir="auto"></dd></div>
                  </dl>
                  <ul id="siteBreakdown" class="site-breakdown" hidden>
                    <li id="siteBreakdownRemoved"></li>
                    <li id="siteBreakdownChanged"></li>
                    <li id="siteBreakdownAdded"></li>
                  </ul>
                  <button id="siteDetailsToggle" class="disclosure" type="button" aria-expanded="false" aria-controls="siteDetails" hidden></button>
                  <div id="siteDetails" class="site-details" hidden></div>
                </div>
              </div>
            </div>
            <p id="previewPauseNote" class="preview__note"></p>
            <div id="exportLimitWarning" class="caution" hidden>
              <svg class="caution__icon" aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                <path d="M8 1.75 15 14.25H1z" />
                <path d="M8 6.25v3.5" />
                <path d="M8 11.9v.1" stroke-width="2" />
              </svg>
              <p id="exportLimitWarningText" class="caution__text"></p>
            </div>
            <div class="actions">
              <button id="replaceSettings" class="button button--primary" type="button"></button>
              <button id="reviewComparison" class="button button--primary" type="button" aria-describedby="importError" hidden></button>
              <button id="retryCheck" class="button button--primary" type="button" hidden></button>
              <button id="cancelImport" class="button" type="button"></button>
              <label id="chooseOtherFileLabel" class="button" for="settingsImportFile" role="button" tabindex="0"></label>
            </div>
          </section>

          <p id="importProgress" class="progress-message" role="status" aria-live="polite"></p>

          <section id="importSuccess" class="state-panel" hidden>
            <div class="success__message" role="status" aria-live="polite">
              <p id="successEyebrow" class="eyebrow"></p>
              <h2 id="successTitle" tabindex="-1"></h2>
              <p id="successDescription" class="lead"></p>
            </div>
            <div class="actions">
              <button id="closeTab" class="button button--primary" type="button"></button>
              <button id="importAnother" class="button" type="button"></button>
            </div>
          </section>
        </article>
      </main>`;

    const byId = (id) => documentApi.getElementById(id);
    const copy = {
      extensionName: "extensionShortName",
      importEyebrow: "settingsBackupTitle",
      importTitle: "settingsImportPageTitle",
      importDescription: "settingsImportPageDescription",
      replaceNotice: "settingsImportReplaceNotice",
      pauseNotice: "settingsImportPauseNotice",
      chooseFileLabel: "settingsImportChooseFileAction",
      acceptedFormat: "settingsImportAcceptedFormat",
      previewEyebrow: "settingsImportPreviewEyebrow",
      previewTitle: "settingsImportPreviewTitle",
      backupFileLabel: "settingsImportBackupFileLabel",
      changeThresholdLabel: "settingsImportPreviewThreshold",
      changeTextLabel: "settingsImportPreviewText",
      changeEnabledLabel: "settingsImportPreviewEnabled",
      changeSitesLabel: "settingsImportPreviewSites",
      previewPauseNote: "settingsImportPauseNotice",
      exportLimitWarningText: "settingsImportExportLimitWarning",
      replaceSettings: "settingsImportReplaceAction",
      reviewComparison: "settingsImportReviewAction",
      cancelImport: "settingsImportCancelAction",
      chooseOtherFileLabel: "settingsImportChooseOtherAction",
      successEyebrow: "settingsImportSuccessEyebrow",
      successTitle: "settingsImportSuccess",
      successDescription: "settingsImportSuccessDescription",
      closeTab: "settingsImportCloseTabAction",
      importAnother: "settingsImportAnotherAction",
    };
    const ROW_IDS = ["changeThreshold", "changeText", "changeEnabled", "changeSites"];
    ROW_IDS.forEach((id) => {
      copy[`${id}BeforeLabel`] = "settingsImportValueNow";
      copy[`${id}AfterLabel`] = "settingsImportValueAfter";
    });
    Object.entries(copy).forEach(([id, key]) => {
      byId(id).textContent = msg(key);
    });

    const fileInput = byId("settingsImportFile");
    const start = byId("importStart");
    const preview = byId("importPreview");
    const success = byId("importSuccess");
    const errorMessage = byId("importError");
    const replaceButton = byId("replaceSettings");
    const reviewButton = byId("reviewComparison");
    const retryButton = byId("retryCheck");
    const cancelButton = byId("cancelImport");
    const closeTabButton = byId("closeTab");
    const importAnotherButton = byId("importAnother");
    const chooseFileLabel = byId("chooseFileLabel");
    const chooseOtherFileLabel = byId("chooseOtherFileLabel");
    const previewEyebrow = byId("previewEyebrow");
    const previewTitle = byId("previewTitle");
    const successTitle = byId("successTitle");
    const progressMessage = byId("importProgress");
    const comparisonView = byId("comparison");
    const textDetailsToggle = byId("textDetailsToggle");
    const siteDetailsToggle = byId("siteDetailsToggle");
    const siteDetails = byId("siteDetails");
    const exportLimitWarning = byId("exportLimitWarning");

    fileInput.setAttribute("aria-label", msg("ariaImportSettingsFile"));
    replaceButton.setAttribute("aria-label", msg("ariaReplaceSettings"));
    cancelButton.setAttribute("aria-label", msg("ariaCancelSettingsImport"));
    closeTabButton.setAttribute("aria-label", msg("ariaCloseSettingsImportTab"));
    importAnotherButton.setAttribute("aria-label", msg("ariaImportAnotherSettingsFile"));

    // Same plural rules as the popup, so 1e-7 is not rounded to 0 first.
    const pluralRules = new Intl.PluralRules(uiLanguage || undefined, { maximumFractionDigits: 20 });
    const countRules = new Intl.PluralRules(uiLanguage || undefined);
    const countFormat = new Intl.NumberFormat(uiLanguage || undefined);

    // The backup in the preview: { fileName, exportedAt, settings,
    // exportLimitExceeded }. The last is worked out once per file.
    let selection = null;
    // The comparison on screen: { current, diff }. `current` is the snapshot
    // the background returned, and a confirmation names it as expected.
    let comparison = null;
    let reviewRequired = false;
    let outcomeUnconfirmed = false;
    // Advances with every new file, cancel and restart; async work that started
    // under an older value is dropped.
    let viewRevision = 0;
    let comparisonReading = false;
    let writePending = false;
    let detailsExpanded = false;
    let textExpanded = false;

    function unitFor(value) {
      const form = pluralRules.select(value);
      const suffix = form.charAt(0).toUpperCase() + form.slice(1);
      return msg(`unitScreens${suffix}`) || msg("unitScreensOther");
    }

    function formatThreshold(value) {
      return `${settingsApi.formatThresholdForDisplay(value, uiLanguage)} ${unitFor(value)}`;
    }

    function formatCount(value) {
      return countFormat.format(value);
    }

    function siteCount(count) {
      const form = countRules.select(count);
      const suffix = form.charAt(0).toUpperCase() + form.slice(1);
      return msg(`settingsImportSiteCount${suffix}`, formatCount(count))
        || msg("settingsImportSiteCountOther", formatCount(count));
    }

    function clearError() {
      errorMessage.hidden = true;
      errorMessage.textContent = "";
    }

    function showErrorKey(key, { focus = true } = {}) {
      errorMessage.textContent = msg(key);
      errorMessage.hidden = false;
      if (focus) errorMessage.focus();
    }

    function showError(error, options) {
      showErrorKey(importErrorMessageKey(error), options);
    }

    function setProgress(key) {
      progressMessage.textContent = key ? msg(key) : "";
    }

    // Confirmed settings go to the background, which finishes the write even if
    // this tab closes. Keep the controls focusable but inert until the write
    // answers or the first check after an unanswered write finishes.
    function setWriteLocked(locked, progressKey = "settingsImportSaving") {
      writePending = locked;
      fileInput.disabled = locked;
      [cancelButton, chooseOtherFileLabel].forEach((control) => {
        if (locked) control.setAttribute("aria-disabled", "true");
        else control.removeAttribute("aria-disabled");
      });
      if (locked) {
        replaceButton.setAttribute("aria-busy", "true");
        preview.setAttribute("aria-busy", "true");
      } else {
        replaceButton.removeAttribute("aria-busy");
        preview.removeAttribute("aria-busy");
      }
      // "Not applied yet" is not true while a write may be landing.
      syncPreviewActions();
      setProgress(locked ? progressKey : null);
    }

    function syncPreviewActions() {
      replaceButton.hidden = !comparison || reviewRequired || outcomeUnconfirmed;
      reviewButton.hidden = !comparison || !reviewRequired || outcomeUnconfirmed;
      retryButton.hidden = Boolean(comparison) && !outcomeUnconfirmed;
      retryButton.textContent = msg(outcomeUnconfirmed ? "settingsImportCheckAgainAction" : "settingsImportRetryAction");
      previewEyebrow.hidden = writePending || outcomeUnconfirmed;
      [replaceButton, reviewButton, retryButton].forEach((control) => {
        if (writePending || comparisonReading) control.setAttribute("aria-disabled", "true");
        else control.removeAttribute("aria-disabled");
      });
    }

    function isStale(revision) {
      return revision !== viewRevision || !selection;
    }

    async function readCurrentSettings() {
      try {
        const response = await browserApi.runtime.sendMessage({ type: settingsApi.MESSAGE_TYPES.get, forImport: true });
        if (response?.ok === true) return { current: settingsApi.validateSettingsSnapshot(response.settings) };
        if (response?.error === "SETTINGS_WRITE_UNSAVED") return { errorKey: "settingsImportErrorPendingEdit" };
      } catch (error) {
        // A missing or malformed response provides no usable comparison.
      }
      return { errorKey: "settingsImportErrorCompare" };
    }

    function resetSiteDetails() {
      detailsExpanded = false;
      siteDetailsToggle.setAttribute("aria-expanded", "false");
      siteDetailsToggle.textContent = msg("settingsImportShowSiteChanges");
      siteDetails.hidden = true;
      siteDetails.replaceChildren();
    }

    // The warning belongs to the backup on screen, so it follows `selection`
    // alone: comparison reads never change it, and a cleared selection hides it.
    // It describes Replace settings to assistive technology while it shows.
    function syncExportLimitWarning() {
      const shown = selection?.exportLimitExceeded === true;
      exportLimitWarning.hidden = !shown;
      if (shown) replaceButton.setAttribute("aria-describedby", "exportLimitWarningText");
      else replaceButton.removeAttribute("aria-describedby");
    }

    function renderBackupIdentity() {
      syncExportLimitWarning();
      const fileName = selection.fileName || "";
      byId("backupFile").hidden = !fileName;
      byId("backupFileName").textContent = fileName;
      byId("backupExportedAt").textContent = msg(
        "settingsImportExportedAt",
        formatExportDate(selection.exportedAt, uiLanguage)
      );
    }

    function setRow(id, { changed, before, after }) {
      byId(id).dataset.state = changed ? "changed" : "same";
      byId(`${id}Status`).textContent = msg(changed ? "settingsImportRowChanged" : "settingsImportRowUnchanged");
      byId(`${id}Same`).hidden = changed;
      byId(`${id}Same`).textContent = changed ? "" : after;
      byId(`${id}Values`).hidden = !changed;
      byId(`${id}Before`).textContent = changed ? before : "";
      byId(`${id}After`).textContent = changed ? after : "";
    }

    function renderReminderText(text) {
      const before = shortenText(text.before);
      const after = text.changed ? shortenText(text.after) : before;
      textDetailsToggle.hidden = before === text.before && after === text.after;
      if (textDetailsToggle.hidden) textExpanded = false;
      textDetailsToggle.setAttribute("aria-expanded", String(textExpanded));
      textDetailsToggle.textContent = msg(textExpanded ? "settingsImportHideFullText" : "settingsImportShowFullText");
      setRow("changeText", {
        changed: text.changed,
        before: textExpanded ? text.before : before,
        after: textExpanded ? text.after : after,
      });
    }

    textDetailsToggle.addEventListener("click", () => {
      if (!comparison) return;
      textExpanded = !textExpanded;
      renderReminderText(comparison.diff.text);
    });

    function renderComparison(diff) {
      comparisonView.dataset.identical = String(diff.identical);
      byId("comparisonSummary").textContent = msg(
        diff.identical ? "settingsImportSummaryIdentical" : "settingsImportSummaryChanged"
      );
      setRow("changeThreshold", {
        changed: diff.threshold.changed,
        before: formatThreshold(diff.threshold.before),
        after: formatThreshold(diff.threshold.after),
      });
      renderReminderText(diff.text);
      const enabledValue = (enabled) => msg(enabled ? "settingsImportStateEnabled" : "settingsImportStateDisabled");
      setRow("changeEnabled", {
        changed: diff.enabled.changed,
        before: enabledValue(diff.enabled.before),
        after: enabledValue(diff.enabled.after),
      });
      const { sites } = diff;
      setRow("changeSites", {
        changed: sites.hasChanges,
        before: siteCount(sites.beforeCount),
        after: siteCount(sites.afterCount),
      });

      const breakdown = {
        removed: ["siteBreakdownRemoved", "settingsImportSitesRemovedCount"],
        changed: ["siteBreakdownChanged", "settingsImportSitesChangedCount"],
        added: ["siteBreakdownAdded", "settingsImportSitesAddedCount"],
      };
      SITE_CHANGE_KINDS.forEach((kind) => {
        const [id, key] = breakdown[kind];
        const count = sites[kind].length;
        byId(id).hidden = count === 0;
        byId(id).textContent = count === 0 ? "" : msg(key, formatCount(count));
      });
      byId("siteBreakdown").hidden = !sites.hasChanges;
      siteDetailsToggle.hidden = !sites.hasChanges;

      if (!sites.hasChanges) {
        resetSiteDetails();
      } else if (detailsExpanded) {
        // An open list follows a refreshed comparison; it starts again from the
        // first batch of each group.
        const focusInside = siteDetails.contains?.(documentApi.activeElement);
        renderSiteDetails();
        if (focusInside) siteDetailsToggle.focus();
      }
    }

    function siteFacts({ before, after }) {
      const facts = [];
      if (before.disabled !== after.disabled) {
        facts.push(msg(after.disabled ? "settingsImportSiteTurnsOff" : "settingsImportSiteTurnsOn"));
      } else if (after.disabled) {
        facts.push(msg("settingsImportSiteStaysOff"));
      }
      if (before.threshold === after.threshold) {
        if (after.threshold !== null) {
          facts.push(msg("settingsImportSiteThresholdKept", formatThreshold(after.threshold)));
        }
      } else if (before.threshold === null) {
        facts.push(msg("settingsImportSiteThresholdAdded", formatThreshold(after.threshold)));
      } else if (after.threshold === null) {
        facts.push(msg("settingsImportSiteThresholdRemoved", formatThreshold(before.threshold)));
      } else {
        facts.push(msg(
          "settingsImportSiteThresholdChanged",
          formatThreshold(before.threshold),
          formatThreshold(after.threshold)
        ));
      }
      return facts;
    }

    function createSiteItem(entry) {
      const item = documentApi.createElement("li");
      item.className = "site-change";
      const host = documentApi.createElement("span");
      host.className = "site-change__host";
      host.textContent = entry.hostname;
      item.append(host);
      siteFacts(entry).forEach((fact) => {
        const line = documentApi.createElement("span");
        line.className = "site-change__fact";
        line.textContent = fact;
        item.append(line);
      });
      return item;
    }

    const GROUP_TITLE_KEYS = {
      removed: "settingsImportGroupRemoved",
      changed: "settingsImportGroupChanged",
      added: "settingsImportGroupAdded",
    };

    function createSiteGroup(kind, entries) {
      const group = documentApi.createElement("div");
      group.className = "site-group";
      group.dataset.kind = kind;
      const title = documentApi.createElement("h4");
      title.className = "site-group__title";
      title.textContent = `${msg(GROUP_TITLE_KEYS[kind])} (${formatCount(entries.length)})`;
      const list = documentApi.createElement("ul");
      list.className = "site-group__list";
      group.append(title, list);

      let shown = 0;
      let moreButton = null;
      function showBatch(size, { focusFirst = false } = {}) {
        const batch = entries.slice(shown, shown + size).map(createSiteItem);
        shown += batch.length;
        list.append(...batch);
        if (focusFirst && batch[0]) {
          // Reading continues at the first new site.
          batch[0].setAttribute("tabindex", "-1");
          batch[0].focus();
        }
        const remaining = entries.length - shown;
        if (remaining > 0) {
          if (!moreButton) {
            moreButton = documentApi.createElement("button");
            moreButton.type = "button";
            moreButton.className = "button button--small site-group__more";
            moreButton.addEventListener("click", () => showBatch(SITE_DETAILS_BATCH, { focusFirst: true }));
            group.append(moreButton);
          }
          moreButton.textContent = msg("settingsImportShowMore", formatCount(remaining));
        } else if (moreButton) {
          moreButton.remove();
          moreButton = null;
        }
      }
      showBatch(SITE_DETAILS_FIRST_BATCH);
      return group;
    }

    function renderSiteDetails() {
      const { sites } = comparison.diff;
      siteDetails.replaceChildren(...SITE_CHANGE_KINDS
        .filter((kind) => sites[kind].length > 0)
        .map((kind) => createSiteGroup(kind, sites[kind])));
    }

    siteDetailsToggle.addEventListener("click", () => {
      if (!comparison) return;
      detailsExpanded = !detailsExpanded;
      siteDetailsToggle.setAttribute("aria-expanded", String(detailsExpanded));
      siteDetailsToggle.textContent = msg(detailsExpanded ? "settingsImportHideSiteChanges" : "settingsImportShowSiteChanges");
      siteDetails.hidden = !detailsExpanded;
      if (detailsExpanded) renderSiteDetails();
      else siteDetails.replaceChildren();
    });

    function applyComparison(current) {
      comparison = { current, diff: compareSettings(current, selection.settings) };
      comparisonView.hidden = false;
      renderComparison(comparison.diff);
      syncPreviewActions();
    }

    function resetComparisonDetails() {
      resetSiteDetails();
      textExpanded = false;
      ["changeTextSame", "changeTextBefore", "changeTextAfter"].forEach((id) => {
        byId(id).textContent = "";
      });
    }

    function withdrawComparison() {
      comparison = null;
      comparisonView.hidden = true;
      resetComparisonDetails();
      syncPreviewActions();
    }

    function showStart({ focus = true } = {}) {
      if (writePending) return;
      viewRevision += 1;
      selection = null;
      comparison = null;
      reviewRequired = false;
      outcomeUnconfirmed = false;
      comparisonReading = false;
      fileInput.value = "";
      preview.hidden = true;
      success.hidden = true;
      start.hidden = false;
      resetComparisonDetails();
      syncExportLimitWarning();
      setProgress(null);
      clearError();
      if (focus) chooseFileLabel.focus();
    }

    function showSuccess() {
      selection = null;
      comparison = null;
      resetComparisonDetails();
      syncExportLimitWarning();
      preview.hidden = true;
      start.hidden = true;
      success.hidden = false;
      clearError();
    }

    function activateFileLabelWithKeyboard(event) {
      if (!["Enter", " "].includes(event.key)) return;
      event.preventDefault();
      if (writePending) return;
      fileInput.value = "";
      fileInput.click();
    }

    // A label cannot be disabled. Cancelling its click stops it from forwarding
    // a mouse or touch activation to the file input.
    function blockFileLabelWhileWriting(event) {
      if (writePending) event.preventDefault();
    }

    [chooseFileLabel, chooseOtherFileLabel].forEach((label) => {
      label.addEventListener("keydown", activateFileLabelWithKeyboard);
      label.addEventListener("click", blockFileLabelWhileWriting);
    });

    fileInput.addEventListener("click", () => {
      fileInput.value = "";
    });

    fileInput.addEventListener("change", async () => {
      if (writePending) {
        fileInput.value = "";
        return;
      }
      const file = fileInput.files?.[0];
      if (!file) return;

      // Whatever an earlier file was still doing no longer counts.
      const revision = ++viewRevision;
      selection = null;
      comparison = null;
      reviewRequired = false;
      outcomeUnconfirmed = false;
      comparisonReading = false;
      preview.hidden = true;
      start.hidden = false;
      resetComparisonDetails();
      syncExportLimitWarning();
      clearError();
      setProgress("settingsImportChecking");

      try {
        const parsed = await readSettingsFile(file);
        if (revision !== viewRevision) return;
        selection = {
          fileName: typeof file.name === "string" ? file.name : "",
          exportedAt: parsed.exportedAt,
          settings: parsed.settings,
          exportLimitExceeded: exceedsExportLimit(parsed.settings),
        };
        // The comparison is taken once, now. It stays as shown until the user
        // acts; a confirmation names it, and the background refuses it if the
        // settings changed meanwhile (ADR-010).
        const { current, errorKey } = await readCurrentSettings();
        if (isStale(revision)) return;

        renderBackupIdentity();
        start.hidden = true;
        success.hidden = true;
        preview.hidden = false;
        if (current) {
          applyComparison(current);
          previewTitle.focus();
        } else {
          withdrawComparison();
          showErrorKey(errorKey);
        }
      } catch (error) {
        if (revision === viewRevision) {
          selection = null;
          showError(error);
        }
      } finally {
        if (revision === viewRevision) {
          fileInput.value = "";
          if (!writePending) setProgress(null);
        }
      }
    });

    // Try again after a failed read. No comparison is on screen, so nothing
    // can be confirmed until a read succeeds.
    async function retryComparison() {
      const revision = viewRevision;
      comparisonReading = true;
      syncPreviewActions();
      setProgress("settingsImportComparing");
      const { current, errorKey } = await readCurrentSettings();
      if (isStale(revision)) return;
      comparisonReading = false;
      setProgress(null);

      const actionHadFocus = documentApi.activeElement === retryButton;
      if (!current) {
        syncPreviewActions();
        showErrorKey(errorKey, { focus: false });
        if (actionHadFocus) retryButton.focus();
        return;
      }
      applyComparison(current);
      // A comparison lost after a refused confirmation still needs a review.
      if (reviewRequired) showErrorKey("settingsImportErrorChanged", { focus: false });
      if (actionHadFocus) (reviewRequired ? reviewButton : replaceButton).focus();
    }

    // A snapshot can describe the settings at the time of this check. Only
    // the original reply could confirm what that particular write did.
    async function settleUnansweredImport() {
      outcomeUnconfirmed = true;
      setWriteLocked(true, "settingsImportVerifying");
      const { current, errorKey } = await readCurrentSettings();

      if (current) applyComparison(current);
      else withdrawComparison();
      setWriteLocked(false);
      if (current) {
        showErrorKey(settingsApi.settingsEqual(current, selection.settings)
          ? "settingsImportUnconfirmedMatch" : "settingsImportUnconfirmedDifferent");
      } else {
        showErrorKey(errorKey === "settingsImportErrorPendingEdit"
          ? "settingsImportUnconfirmedPendingEdit" : "settingsImportErrorUnconfirmed");
      }
    }

    retryButton.addEventListener("click", async () => {
      if (writePending || comparisonReading || !selection || retryButton.hidden) return;
      clearError();
      if (outcomeUnconfirmed) {
        await settleUnansweredImport();
      } else {
        // Firefox does not always focus a button when it is clicked.
        retryButton.focus();
        await retryComparison();
      }
    });

    cancelButton.addEventListener("click", () => showStart());

    reviewButton.addEventListener("click", () => {
      if (!comparison || !reviewRequired || comparisonReading || writePending || outcomeUnconfirmed) return;
      reviewRequired = false;
      clearError();
      syncPreviewActions();
      previewTitle.focus();
    });

    replaceButton.addEventListener("click", async () => {
      if (!selection || replaceButton.hidden || comparisonReading || writePending) return;

      setWriteLocked(true);
      clearError();

      let outcome;
      try {
        outcome = confirmationOutcome(await browserApi.runtime.sendMessage({
          type: settingsApi.MESSAGE_TYPES.replace,
          settings: selection.settings,
          // The background refuses the import if the settings no longer match
          // the comparison the user confirmed.
          expected: comparison.current,
        }));
      } catch (error) {
        outcome = { kind: "unknown" };
      }

      if (outcome.kind === "applied") {
        setWriteLocked(false);
        showSuccess();
        successTitle.focus();
        return;
      }

      if (outcome.kind === "refused") {
        setWriteLocked(false);
        showErrorKey(outcome.messageKey, { focus: false });
        replaceButton.focus();
        return;
      }

      if (outcome.kind === "changed") {
        // Nothing was written. Show the settings as they are now; another
        // confirmation needs Review changes first, so a second press of the
        // same button cannot confirm a comparison nobody has seen.
        setWriteLocked(true, "settingsImportComparing");
        const { current, errorKey } = await readCurrentSettings();
        reviewRequired = true;
        if (current) {
          applyComparison(current);
          setWriteLocked(false);
          showErrorKey("settingsImportErrorChanged", { focus: false });
          reviewButton.focus();
        } else {
          withdrawComparison();
          setWriteLocked(false);
          showErrorKey(errorKey, { focus: false });
          retryButton.focus();
        }
        return;
      }

      await settleUnansweredImport();
    });

    importAnotherButton.addEventListener("click", () => showStart());

    closeTabButton.addEventListener("click", async () => {
      clearError();
      try {
        const tab = await browserApi.tabs.getCurrent();
        if (!Number.isInteger(tab?.id)) throw createError("IMPORT_TAB_UNAVAILABLE");
        await browserApi.tabs.remove(tab.id);
      } catch (error) {
        errorMessage.textContent = msg("settingsImportCloseTabError");
        errorMessage.hidden = false;
        closeTabButton.focus();
      }
    });

    return {
      showStart,
      getPendingSettings: () => selection?.settings ?? null,
      getComparison: () => comparison,
    };
  }

  return {
    SITE_DETAILS_BATCH,
    SITE_DETAILS_FIRST_BATCH,
    compareSettings,
    confirmationOutcome,
    exceedsExportLimit,
    formatExportDate,
    importErrorMessageKey,
    mountSettingsImportPage,
    readSettingsFile,
    shortenText,
  };
});
