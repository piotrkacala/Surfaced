import "../settings.js";
import "../session-pause.js";
import "../permission-health.js";
import "../reminder-view.js";

const DEFAULT_PLATFORM_CONFIG = {
  isTouch: false,
  importPageMode: "new-tab",
};

const THRESHOLD_STEP = 0.5;
const REMINDER_TEXT_STATUS_DELAY = 650;

export async function openSettingsImportPage({
  mode,
  browserApi = globalThis.browser,
  locationApi = globalThis.location,
} = {}) {
  const url = browserApi.runtime.getURL("settings-import/index.html");

  if (mode === "new-tab") {
    return browserApi.tabs.create({ url, active: true });
  }

  if (mode === "same-tab") {
    locationApi.assign(url);
    return undefined;
  }

  throw new Error(`Unsupported settings import page mode: ${mode}`);
}

export function mountPopup(platformConfig = {}) {
  const config = {
    ...DEFAULT_PLATFORM_CONFIG,
    ...platformConfig,
  };

  // The threshold value's type sizes, and the room around it, in CSS pixels.
  const THRESHOLD_FONT = config.isTouch ? 28 : 24;
  // Beside its unit, a long value may shrink this far before the unit moves
  // below it; above the unit, it starts no larger, so the control grows little.
  const THRESHOLD_FONT_SMALL = config.isTouch ? 20 : 18;
  // Above its unit, it may shrink this far before only its start is shown.
  // Still larger than the popup's body text.
  const THRESHOLD_FONT_MIN = config.isTouch ? 16 : 15;
  const THRESHOLD_PADDING_X = config.isTouch ? 12 : 10;
  const THRESHOLD_STACKED_PADDING_X = 4;
  const THRESHOLD_UNIT_GAP = 6;
  // The caret after the last digit, and rounding.
  const THRESHOLD_CARET_ROOM = 3;
  const MANAGER_INPUT_FONT = config.isTouch ? 17 : 15;
  const MANAGER_INPUT_FONT_MIN = 13;

  const interactionPseudoClass = config.isTouch ? "active" : "hover";
  const pointerStyles = config.isTouch ? "" : "cursor: pointer;";
  const toggleBaseStyles = config.isTouch
    ? "display: inline-flex; align-items: center; min-height: 44px;"
    : "display: inline-flex; align-items: center; cursor: pointer;";

  const {
    KEYS,
    MESSAGE_TYPES,
    SETTINGS_REPLACED_MESSAGE,
    THRESHOLD_DRAFT_MESSAGE_TYPES,
    THRESHOLD_DRAFT_PORT,
    applySiteSettingsIntent,
    createDefaults,
    createThresholdSchedule: calculateThresholdSchedule,
    formatThresholdDecimal,
    formatThresholdForDisplay,
    getManagedSiteEntries,
    getManagedSiteEntry,
    normalizeHostname,
    normalizeSettings,
    parseThresholdInput,
    serializeSettingsExport,
    thresholdDecimalParts,
  } = globalThis.SurfacedSettings;
  const {
    MESSAGE_TYPES: SESSION_MESSAGE_TYPES,
    parseSessionState,
  } = globalThis.SurfacedSessionPause;
  const {
    createDepthIcon,
    createDepthMarkStyles,
    createReminderCard,
    createReminderStyles,
  } = globalThis.SurfacedReminderView;
  const {
    ACCESS_STATES,
    REQUEST_OUTCOMES,
    checkHostAccess,
    getCurrentPageContext,
    requestHostAccess,
  } = globalThis.SurfacedPermissionHealth;

  const msg = (key, ...subs) => browser.i18n.getMessage(key, subs);
  const uiLanguage = browser.i18n.getUILanguage();
  if (uiLanguage) {
    document.documentElement.lang = uiLanguage;
  }

  // Every digit counts: by default the rules round to three decimals, so a
  // threshold of 0.0000003 would take the form for 0.
  const pluralRules = new Intl.PluralRules(uiLanguage, { maximumFractionDigits: 20 });
  function getUnitScreensMsg(value) {
    const form = pluralRules.select(value);
    const suffix = form.charAt(0).toUpperCase() + form.slice(1);
    const localized = msg("unitScreens" + suffix);
    return localized ? localized : msg("unitScreensOther");
  }

  function formatThresholdNumber(value) {
    return formatThresholdForDisplay(value, uiLanguage);
  }

  const schemaDefaults = createDefaults(msg("defaultNotificationText"));
  const DEFAULTS = {
    threshold: schemaDefaults[KEYS.threshold],
    enabled: schemaDefaults[KEYS.enabled],
    disabledDomains: schemaDefaults[KEYS.disabledDomains],
    text: schemaDefaults[KEYS.text],
    siteOverrides: schemaDefaults[KEYS.siteOverrides],
  };

  // Threshold fields are text fields that show and read numbers in the popup's
  // language. A native number field would follow the browser instead: Chromium
  // uses its own UI locale and ignores lang, Firefox uses the field's own lang,
  // and English Chromium reads "5,5" as 55.
  function parsePositiveThreshold(value) {
    return parseThresholdInput(value, uiLanguage);
  }

  const root = document.getElementById("root");
  const shadow = root.attachShadow({ mode: "open" });

  const style = document.createElement("style");
  style.textContent = `
    :host {
      box-sizing: border-box;
      color-scheme: light dark;
      /* Light by default, dark by the browser's preference, matching the in-page reminder. */
      --bg: #f3f6f8;
      --surface: #ffffff;
      --sunken: #f3f6f8;
      --ink: #13293a;
      --muted: #576c7b;
      --border: rgba(19, 41, 58, 0.11);
      --border-strong: rgba(19, 41, 58, 0.2);
      --hover: rgba(19, 41, 58, 0.05);
      --card-shadow: 0 1px 2px rgba(10, 32, 48, 0.05);
      --accent: #0b8aa3;
      --accent-ink: #0a7489;
      --accent-fill: #0a7489;
      --accent-fill-hover: #08677a;
      --on-accent: #ffffff;
      --accent-tint: rgba(11, 138, 163, 0.1);
      --accent-border: rgba(11, 138, 163, 0.34);
      --switch-off: #778a96;
      --warning-ink: #7a4a00;
      --warning-tint: #fff7e8;
      --warning-border: rgba(196, 128, 0, 0.36);
      --danger-ink: #b3261e;
      --danger-tint: #fdeeec;
      --danger-border: rgba(179, 38, 30, 0.3);
      --danger-quiet: #94524c;
      --focus: #0a7489;
      --font-ui: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      --control-height: ${config.isTouch ? "44px" : "32px"};
      --control-radius: ${config.isTouch ? "12px" : "8px"};
      --button-padding: ${config.isTouch ? "10px 16px" : "6px 12px"};
      --button-size: ${config.isTouch ? "14px" : "12.5px"};
      --title-size: ${config.isTouch ? "16px" : "14px"};
      --body-size: ${config.isTouch ? "15px" : "13px"};
      --small-size: ${config.isTouch ? "13.5px" : "12px"};

      display: block;
      width: 100%;
      min-height: ${config.isTouch ? "0" : "auto"};
      height: ${config.isTouch ? "auto" : "100%"};
      overflow: ${config.isTouch ? "visible" : "hidden"};
      ${config.isTouch ? "touch-action: pan-y;" : ""}
      color: var(--ink);
      font-family: var(--font-ui);
      font-size: var(--body-size);
      -webkit-font-smoothing: antialiased;
    }

    @media (prefers-color-scheme: dark) {
      :host {
        --bg: #0f1b23;
        --surface: #172530;
        --sunken: #13212b;
        --ink: #e6eff4;
        --muted: #9db0bc;
        --border: rgba(255, 255, 255, 0.09);
        --border-strong: rgba(255, 255, 255, 0.18);
        --hover: rgba(255, 255, 255, 0.06);
        --card-shadow: none;
        --accent: #5fcfe1;
        --accent-ink: #5fcfe1;
        --accent-fill: #5fcfe1;
        --accent-fill-hover: #82dcea;
        --on-accent: #06262e;
        --accent-tint: rgba(95, 207, 225, 0.12);
        --accent-border: rgba(95, 207, 225, 0.36);
        --switch-off: #6a7f8c;
        --warning-ink: #f3cf7f;
        --warning-tint: rgba(240, 180, 60, 0.1);
        --warning-border: rgba(240, 180, 60, 0.34);
        --danger-ink: #ff9c92;
        --danger-tint: rgba(255, 110, 100, 0.1);
        --danger-border: rgba(255, 110, 100, 0.32);
        --danger-quiet: #cf8f87;
        --focus: #5fcfe1;
      }
    }

    *,
    *::before,
    *::after {
      box-sizing: border-box;
    }

    [hidden] {
      display: none !important;
    }

    .shell {
      position: relative;
      width: 100%;
      min-height: ${config.isTouch ? "100dvh" : "auto"};
      height: ${config.isTouch ? "auto" : "100%"};
      display: flex;
      flex-direction: column;
      overflow: ${config.isTouch ? "visible" : "hidden"};
      ${config.isTouch ? "touch-action: pan-y;" : ""}
      background: var(--bg);
    }

    .header {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      align-items: center;
      column-gap: ${config.isTouch ? "16px" : "12px"};
      row-gap: ${config.isTouch ? "8px" : "6px"};
      padding: ${config.isTouch ? "18px 16px 16px" : "14px 14px 12px"};
      border-bottom: 1px solid var(--border);
    }

    .brand {
      display: flex;
      align-items: center;
      gap: ${config.isTouch ? "12px" : "10px"};
      min-width: 0;
    }

    .brand__icon {
      width: ${config.isTouch ? "36px" : "30px"};
      height: ${config.isTouch ? "36px" : "30px"};
      border-radius: ${config.isTouch ? "11px" : "9px"};
      flex-shrink: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      background: var(--accent-tint);
      color: var(--accent);
    }

    .brand__icon svg {
      width: ${config.isTouch ? "18px" : "16px"};
      height: ${config.isTouch ? "18px" : "16px"};
    }

    .brand__name {
      margin: 0;
      font-size: ${config.isTouch ? "18px" : "15px"};
      line-height: 1.2;
      font-weight: 650;
      letter-spacing: -0.01em;
      color: var(--ink);
    }

    .header-description {
      grid-column: 1 / -1;
      margin: 0;
      color: var(--muted);
      line-height: 1.45;
      font-size: var(--small-size);
    }

    .header-status__title {
      color: var(--ink);
      font-weight: 650;
    }

    .header__toggle {
      display: flex;
      align-items: center;
      gap: ${config.isTouch ? "10px" : "8px"};
      flex-shrink: 0;
    }

    .toggle-label {
      color: var(--muted);
      font-size: var(--small-size);
      font-weight: 600;
      white-space: nowrap;
    }

    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
      border: 0;
    }

    .switch {
      position: relative;
      ${toggleBaseStyles}
    }

    .switch input {
      position: absolute;
      inset: 0;
      z-index: 2;
      width: 100%;
      height: 100%;
      margin: 0;
      opacity: 0;
      ${pointerStyles}
    }

    .switch__track {
      width: ${config.isTouch ? "42px" : "36px"};
      height: ${config.isTouch ? "24px" : "20px"};
      position: relative;
      border-radius: 999px;
      background: var(--switch-off);
      transition: background-color 0.18s;
      pointer-events: none;
    }

    .switch__thumb {
      position: absolute;
      top: 2px;
      left: 2px;
      width: ${config.isTouch ? "20px" : "16px"};
      height: ${config.isTouch ? "20px" : "16px"};
      border-radius: 50%;
      background: #ffffff;
      box-shadow: 0 1px 2px rgba(0, 0, 0, 0.22);
      transition: transform 0.18s ease;
    }

    .switch input:checked + .switch__track {
      background: var(--accent-fill);
    }

    .switch input:checked + .switch__track .switch__thumb {
      transform: translateX(${config.isTouch ? "18px" : "16px"});
    }

    .switch input:disabled + .switch__track {
      opacity: 0.5;
    }

    .switch input:focus-visible + .switch__track {
      outline: 2px solid var(--focus);
      outline-offset: 2px;
    }

    /* Forced colors paint the track and the thumb with the same Canvas and
       drop the thumb's shadow, which left the switch blank. Colors given as
       system colors are kept, so the switch draws itself in the user's
       palette instead: an outlined track, a thumb that moves across it, and
       a filled track when on. The track keeps its size; the thumb shrinks to
       sit inside the border. */
    @media (forced-colors: active) {
      .switch__track {
        border: 2px solid CanvasText;
        background: Canvas;
      }

      .switch__thumb {
        width: ${config.isTouch ? "16px" : "12px"};
        height: ${config.isTouch ? "16px" : "12px"};
        background: CanvasText;
      }

      .switch input:checked + .switch__track {
        background: Highlight;
      }

      .switch input:checked + .switch__track .switch__thumb {
        background: HighlightText;
      }

      .switch input:disabled + .switch__track {
        opacity: 1;
        border-color: GrayText;
      }

      .switch input:disabled + .switch__track .switch__thumb {
        background: GrayText;
      }

      .switch input:checked:disabled + .switch__track {
        background: GrayText;
      }

      .switch input:checked:disabled + .switch__track .switch__thumb {
        background: Canvas;
      }

      .switch input:focus-visible + .switch__track {
        outline: 2px solid CanvasText;
        outline-offset: 2px;
      }
    }

    button:focus-visible,
    input:focus-visible {
      outline: 2px solid var(--focus);
      outline-offset: 2px;
    }

    .content {
      flex: ${config.isTouch ? "0 0 auto" : "1 1 auto"};
      overflow-y: ${config.isTouch ? "visible" : "auto"};
      ${config.isTouch ? "touch-action: pan-y;" : ""}
      padding: ${config.isTouch ? "16px" : "12px"};
      display: flex;
      flex-direction: column;
      gap: ${config.isTouch ? "12px" : "10px"};
      transition: opacity 0.25s, filter 0.25s;
    }

    .section {
      display: flex;
      flex-direction: column;
      gap: ${config.isTouch ? "14px" : "12px"};
      padding: ${config.isTouch ? "16px" : "14px"};
      border-radius: ${config.isTouch ? "16px" : "12px"};
      background: var(--surface);
      border: 1px solid var(--border);
      box-shadow: var(--card-shadow);
    }

    .persistent-settings {
      display: flex;
      flex-direction: column;
      gap: ${config.isTouch ? "12px" : "10px"};
    }

    .session-section,
    .permission-section {
      gap: 10px;
    }

    .permission-status:focus-visible {
      outline: 2px solid var(--focus);
      outline-offset: 3px;
    }

    .permission-section[data-state="missing"],
    .permission-section[data-state="partial"],
    .permission-section[data-state="unavailable"],
    .permission-section[data-state="denied"],
    .permission-section[data-state="exception"],
    .permission-section[data-state="unverified"] {
      border-color: var(--warning-border);
      background: var(--warning-tint);
    }

    .permission-section[data-state="restored"] {
      border-color: var(--accent-border);
      background: var(--accent-tint);
    }

    .permission-fallback,
    .permission-reload {
      margin: 0;
      color: var(--muted);
      font-size: var(--small-size);
      line-height: 1.45;
    }

    .session-section[data-state="paused"] {
      border-color: var(--accent-border);
      background: var(--accent-tint);
    }

    .session-section[data-state="error"] {
      border-color: var(--danger-border);
      background: var(--danger-tint);
    }

    /* Buttons: secondary by default, primary where a state calls for the next step. */
    .permission-action,
    .session-action,
    .ghost-button,
    .site-manager__action,
    .storage-state__retry {
      appearance: none;
      max-width: 100%;
      min-height: var(--control-height);
      padding: var(--button-padding);
      border-radius: var(--control-radius);
      border: 1px solid var(--border-strong);
      background: var(--surface);
      color: var(--ink);
      font: 600 var(--button-size)/1.25 var(--font-ui);
      text-align: center;
      white-space: normal;
      transition: background-color 0.15s, border-color 0.15s, color 0.15s, opacity 0.15s;
      ${pointerStyles}
    }

    .permission-action:${interactionPseudoClass}:not(:disabled),
    .session-action:${interactionPseudoClass}:not(:disabled),
    .ghost-button:${interactionPseudoClass}:not(:disabled),
    .site-manager__action:${interactionPseudoClass}:not(:disabled),
    .storage-state__retry:${interactionPseudoClass}:not(:disabled) {
      background: var(--hover);
    }

    .permission-action,
    .storage-state__retry,
    .session-section[data-state="paused"] .session-action {
      border-color: var(--accent-fill);
      background: var(--accent-fill);
      color: var(--on-accent);
    }

    .permission-action:${interactionPseudoClass}:not(:disabled),
    .storage-state__retry:${interactionPseudoClass}:not(:disabled),
    .session-section[data-state="paused"] .session-action:${interactionPseudoClass}:not(:disabled) {
      border-color: var(--accent-fill-hover);
      background: var(--accent-fill-hover);
    }

    .session-section[data-state="error"] .session-action {
      border-color: var(--danger-border);
      color: var(--danger-ink);
    }

    .permission-action,
    .session-action {
      align-self: flex-start;
    }

    .permission-action:disabled,
    .session-action:disabled,
    .quiet-button:disabled,
    .ghost-button:disabled {
      opacity: 0.5;
      ${config.isTouch ? "" : "cursor: default;"}
    }

    .section__header {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .section__header-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }

    .section__title {
      margin: 0;
      font-size: var(--title-size);
      line-height: 1.3;
      font-weight: 600;
      color: var(--ink);
    }

    .section__description {
      margin: 0;
      color: var(--muted);
      line-height: 1.45;
      font-size: var(--small-size);
    }

    /* A hostname or a long threshold has no spaces to wrap at: let it break
       where it would otherwise run past its box, instead of hiding the rest. */
    .section__title,
    .section-row__title,
    .site-manager__threshold,
    .site-manager__editor-label,
    .site-manager__confirmation-text,
    .status {
      overflow-wrap: anywhere;
    }

    .threshold-shell {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }

    .threshold-control {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .threshold-stepper {
      display: grid;
      grid-template-columns: ${config.isTouch ? "52px" : "44px"} minmax(0, 1fr) ${config.isTouch ? "52px" : "44px"};
      align-items: stretch;
      width: 100%;
      min-height: ${config.isTouch ? "56px" : "46px"};
      border-radius: calc(var(--control-radius) + 2px);
      overflow: hidden;
      background: var(--sunken);
      border: 1px solid var(--border);
    }

    .stepper-button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 100%;
      min-height: 100%;
      border: none;
      border-radius: 0;
      background: transparent;
      color: var(--ink);
      font: 500 ${config.isTouch ? "22px" : "19px"}/1 var(--font-ui);
      transition: background-color 0.15s;
      ${pointerStyles}
    }

    .stepper-button[data-direction="decrement"] {
      border-right: 1px solid var(--border);
    }

    .stepper-button[data-direction="increment"] {
      border-left: 1px solid var(--border);
    }

    .stepper-button:${interactionPseudoClass} {
      background: var(--hover);
    }

    .stepper-display {
      position: relative;
      display: flex;
      align-items: baseline;
      justify-content: center;
      gap: ${THRESHOLD_UNIT_GAP}px;
      min-width: 0;
      min-height: 100%;
      padding: ${config.isTouch ? "10px" : "8px"} ${THRESHOLD_PADDING_X}px;
      background: transparent;
      flex: 1 1 auto;
    }

    /* A value too long to sit beside its unit goes above it, with more room. */
    .stepper-display[data-fit="stacked"],
    .stepper-display[data-fit="overflow"] {
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 2px;
      padding-left: ${THRESHOLD_STACKED_PADDING_X}px;
      padding-right: ${THRESHOLD_STACKED_PADDING_X}px;
    }

    .stepper-display:focus-within {
      background: var(--surface);
      box-shadow: inset 0 0 0 2px var(--accent-border);
    }

    .threshold-input,
    .threshold-measure {
      font: 650 ${THRESHOLD_FONT}px/1 var(--font-ui);
      font-variant-numeric: tabular-nums;
      letter-spacing: -0.01em;
    }

    /* The field is as wide as before for ordinary values and grows to show
       longer ones whole; script sets its min-width and, for long values, a
       smaller font. */
    .threshold-input {
      width: ${config.isTouch ? "5ch" : "4.5ch"};
      min-width: 0;
      max-width: 100%;
      border: none;
      background: transparent;
      color: var(--accent-ink);
      text-align: center;
      outline: none;
    }

    /* Past the smallest size, the field shows the start of the value and an
       ellipsis; the complete value is written out below the control, and
       focusing the field scrolls through it. */
    .stepper-display[data-fit="overflow"] .threshold-input {
      width: 100%;
      text-align: left;
    }

    .stepper-display[data-fit="overflow"] .threshold-input:not(:focus) {
      text-overflow: ellipsis;
    }

    /* A measuring box is as wide as the text it measures. Its empty clip keeps
       it out of the layout and scrollable area of everything around it, so a
       long value never widens a list or the popup. */
    .measure-clip {
      position: absolute;
      top: 0;
      left: 0;
      width: 0;
      height: 0;
      overflow: clip;
      visibility: hidden;
      pointer-events: none;
    }

    .threshold-measure,
    .site-manager__measure {
      position: absolute;
      top: 0;
      left: 0;
      white-space: pre;
    }

    .text-input::-webkit-outer-spin-button,
    .text-input::-webkit-inner-spin-button {
      -webkit-appearance: none;
      margin: 0;
    }

    .threshold-unit {
      color: var(--muted);
      font-size: var(--small-size);
      font-weight: 500;
    }

    .threshold-full-value {
      margin: 0;
      color: var(--ink);
      font-size: var(--small-size);
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      line-height: 1.45;
      text-align: center;
      overflow-wrap: anywhere;
    }

    /* The value in effect on this page keeps the accent; the other one is ink.
       The schedule below it and the text around it say the same in words. */
    .threshold-control[data-effective="false"] .threshold-input {
      color: var(--ink);
    }

    /* The three reminder levels of the threshold in effect, in the reminder's
       zone icons. Configured values only: no track, no position, no controls. */
    .threshold-schedule {
      display: flex;
      flex-direction: column;
      align-items: center;
      min-width: 0;
    }

    .threshold-schedule__levels {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: center;
      gap: 4px ${config.isTouch ? "16px" : "14px"};
      color: var(--muted);
      font-size: var(--small-size);
      line-height: 1.3;
    }

    .threshold-schedule__level {
      display: inline-flex;
      align-items: center;
      gap: ${config.isTouch ? "6px" : "5px"};
      white-space: nowrap;
    }

    .threshold-schedule__value {
      color: var(--ink);
      font-size: var(--body-size);
      font-weight: 650;
      font-variant-numeric: tabular-nums;
    }

    .threshold-schedule__unit {
      font-weight: 500;
    }

    .threshold-schedule .depth-mark__icon {
      width: ${config.isTouch ? "22px" : "20px"};
      height: ${config.isTouch ? "22px" : "20px"};
      border-radius: ${config.isTouch ? "7px" : "6px"};
    }

    /* No reminder can appear now: the levels turn neutral, the numbers stay ink. */
    .threshold-schedule[data-active="false"] .depth-mark__icon {
      --depth-tint: var(--hover);
      --depth-chevron: var(--switch-off);
    }

    .threshold-schedule[data-active="false"] .depth-mark__icon[data-depth="3"] {
      --depth-tint: var(--switch-off);
      --depth-chevron: var(--surface);
    }

    .threshold-schedule__fallback,
    .threshold-role {
      margin: 0;
      color: var(--muted);
      font-size: var(--small-size);
      line-height: 1.45;
      text-align: center;
      overflow-wrap: anywhere;
    }

    .helper-copy {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .helper-copy p {
      margin: 0;
      color: var(--muted);
      line-height: 1.45;
      font-size: var(--small-size);
    }

    .ghost-button {
      min-height: ${config.isTouch ? "44px" : "28px"};
      padding: ${config.isTouch ? "8px 14px" : "4px 10px"};
    }

    .icon-button {
      width: ${config.isTouch ? "44px" : "28px"};
      height: ${config.isTouch ? "44px" : "28px"};
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
      border-radius: 999px;
      border: 1px solid var(--border-strong);
      background: var(--surface);
      color: var(--muted);
      font: 600 ${config.isTouch ? "15px" : "13px"}/1 var(--font-ui);
      transition: background-color 0.15s, color 0.15s;
      ${pointerStyles}
    }

    .icon-button:${interactionPseudoClass} {
      background: var(--hover);
      color: var(--ink);
    }

    .text-input {
      width: 100%;
      box-sizing: border-box;
      padding: ${config.isTouch ? "10px 12px" : "7px 10px"};
      border-radius: var(--control-radius);
      border: 1px solid var(--border-strong);
      background: var(--surface);
      color: var(--ink);
      font: 400 var(--body-size)/1.45 var(--font-ui);
      resize: none;
      outline: none;
      transition: border-color 0.15s, box-shadow 0.15s;
    }

    .text-input:focus {
      border-color: var(--accent-fill);
      box-shadow: 0 0 0 3px var(--accent-tint);
    }

    .preview-block {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    .preview-label {
      color: var(--muted);
      font-size: var(--small-size);
      font-weight: 600;
    }

    .reminder-editor__reset {
      flex-shrink: 0;
    }

    /* A page-like backdrop, so the floating card reads as it will over a page. */
    .preview-stage {
      padding: ${config.isTouch ? "14px 12px" : "12px 10px"};
      border-radius: var(--control-radius);
      background: var(--sunken);
    }

    /* The card itself comes from the shared reminder view; the popup does not replay its entrance. */
    .preview-block .notification {
      animation: none;
    }

    .section-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }

    .section-row__copy {
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .section-row__title {
      color: var(--ink);
      font-size: var(--body-size);
      line-height: 1.4;
      font-weight: 500;
    }

    .site-note {
      padding: 10px 12px;
      border-radius: var(--control-radius);
      background: var(--sunken);
      border: 1px dashed var(--border-strong);
      color: var(--muted);
      font-size: var(--small-size);
      line-height: 1.45;
    }

    .site-override-panel {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }


    .site-manager {
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding-top: 12px;
      border-top: 1px solid var(--border);
    }

    .site-manager__header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }

    .site-manager__title {
      margin: 0;
      color: var(--ink);
      font-size: var(--body-size);
      font-weight: 600;
      line-height: 1.35;
    }

    .site-manager__list {
      display: flex;
      flex-direction: column;
      gap: 8px;
      max-height: ${config.isTouch ? "420px" : "290px"};
      overflow-y: auto;
      /* Rows are rebuilt and removed in place, and focus keeps the changed row
         in view. Scroll anchoring would instead shift the list in Firefox. */
      overflow-anchor: none;
      scrollbar-gutter: stable;
    }

    .site-manager__item {
      display: flex;
      flex-direction: column;
      gap: ${config.isTouch ? "6px" : "4px"};
      padding: ${config.isTouch ? "12px" : "10px"};
      border-radius: var(--control-radius);
      background: var(--sunken);
      border: 1px solid var(--border);
    }

    .site-manager__row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      min-width: 0;
    }

    .site-manager__host {
      min-width: 0;
      color: var(--ink);
      font-weight: 600;
      line-height: 1.35;
      overflow-wrap: anywhere;
    }

    .site-manager__toggle {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;
    }

    .site-manager__state {
      color: var(--muted);
      font-size: var(--small-size);
    }

    .site-manager__threshold {
      min-width: 0;
      color: var(--ink);
      font-size: var(--small-size);
      font-variant-numeric: tabular-nums;
    }

    .site-manager__item .quiet-button {
      flex-shrink: 0;
    }

    .site-manager__row > .quiet-button {
      margin-right: ${config.isTouch ? "-10px" : "-8px"};
    }

    .site-manager__remove {
      align-self: flex-start;
    }

    /* Doubled class: the base quiet button rule comes later in this sheet. */
    .quiet-button.quiet-button--danger {
      color: var(--danger-quiet);
      font-weight: 500;
    }

    .site-manager__editor-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
    }

    .site-manager__editor-actions .quiet-button {
      margin: 0;
    }

    .site-manager__action {
      min-height: ${config.isTouch ? "44px" : "28px"};
      padding: ${config.isTouch ? "8px 12px" : "4px 10px"};
      font-size: ${config.isTouch ? "13px" : "12px"};
    }

    .site-manager__action--primary {
      border-color: var(--accent-fill);
      background: var(--accent-fill);
      color: var(--on-accent);
    }

    .site-manager__action--primary:${interactionPseudoClass}:not(:disabled) {
      border-color: var(--accent-fill-hover);
      background: var(--accent-fill-hover);
    }

    .site-manager__action--danger {
      border-color: var(--danger-border);
      color: var(--danger-ink);
    }

    .site-manager__editor,
    .site-manager__confirmation {
      padding: 10px;
      border-radius: var(--control-radius);
      background: var(--surface);
      border: 1px solid var(--border);
    }

    .site-manager__editor {
      position: relative;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .site-manager__editor-label,
    .site-manager__confirmation-text {
      color: var(--muted);
      font-size: var(--small-size);
      line-height: 1.4;
    }

    .site-manager__editor-input,
    .site-manager__measure {
      font: 650 ${MANAGER_INPUT_FONT}px/1 var(--font-ui);
      font-variant-numeric: tabular-nums;
    }

    .site-manager__editor-input {
      width: 100%;
      min-height: var(--control-height);
      padding: 6px 10px;
      border-radius: var(--control-radius);
      border: 1px solid var(--border-strong);
      background: var(--surface);
      color: var(--accent-ink);
    }

    .site-manager__editor-input[data-fit="overflow"]:not(:focus) {
      text-overflow: ellipsis;
    }

    /* The editor's complete text, while the field can show only part of it.
       The summary above keeps the saved value. */
    .site-manager__full-value {
      margin: 0;
      color: var(--ink);
      font-size: var(--small-size);
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      line-height: 1.45;
      overflow-wrap: anywhere;
    }

    .site-manager__editor-input[aria-invalid="true"] {
      border-color: var(--danger-ink);
    }

    .site-manager__confirmation {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 8px;
    }

    .site-manager__empty {
      padding: 14px 12px;
      border-radius: var(--control-radius);
      text-align: center;
      color: var(--muted);
      font-size: var(--small-size);
      background: var(--sunken);
      border: 1px dashed var(--border-strong);
    }

    .site-manager__empty:focus {
      outline: 2px solid var(--focus);
      outline-offset: -2px;
    }

    /* Low-frequency actions sit between and below the cards, without card chrome. */
    .pause-row {
      display: flex;
      padding: 0 ${config.isTouch ? "4px" : "2px"};
      margin: ${config.isTouch ? "-6px 0" : "-4px 0"};
    }

    .quiet-button {
      appearance: none;
      max-width: 100%;
      min-height: ${config.isTouch ? "44px" : "28px"};
      margin: 0 ${config.isTouch ? "-10px" : "-8px"};
      padding: ${config.isTouch ? "8px 10px" : "4px 8px"};
      border: 0;
      border-radius: var(--control-radius);
      background: transparent;
      color: var(--accent-ink);
      font: 600 var(--button-size)/1.25 var(--font-ui);
      text-align: left;
      white-space: normal;
      transition: background-color 0.15s;
      ${pointerStyles}
    }

    .quiet-button:${interactionPseudoClass}:not(:disabled) {
      background: var(--hover);
    }

    .backup-section {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 2px;
      margin: 0 ${config.isTouch ? "4px" : "2px"};
      padding-top: ${config.isTouch ? "6px" : "4px"};
      border-top: 1px solid var(--border);
    }

    .backup-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0 ${config.isTouch ? "20px" : "16px"};
    }

    .backup-note {
      margin: 0;
      color: var(--muted);
      font-size: var(--small-size);
      line-height: 1.45;
    }

    .backup-section .import-error {
      margin-top: 6px;
    }

    .import-error {
      margin: 0;
      padding: 9px 10px;
      border-radius: var(--control-radius);
      border: 1px solid var(--danger-border);
      background: var(--danger-tint);
      color: var(--danger-ink);
      font-size: var(--small-size);
      line-height: 1.45;
    }

    .storage-state {
      flex: 1 1 auto;
      min-height: ${config.isTouch ? "180px" : "220px"};
      padding: ${config.isTouch ? "24px 18px" : "22px 16px"};
      display: flex;
      align-items: center;
      justify-content: center;
    }

    .storage-state__panel {
      width: min(100%, 340px);
      padding: ${config.isTouch ? "18px" : "16px"};
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 12px;
      text-align: center;
      border-radius: ${config.isTouch ? "16px" : "12px"};
      color: var(--muted);
      background: var(--surface);
      border: 1px solid var(--border);
    }

    .storage-state[data-phase="error"] .storage-state__panel {
      color: var(--danger-ink);
      border-color: var(--danger-border);
      background: var(--danger-tint);
    }

    .storage-state__message {
      margin: 0;
      font-size: var(--body-size);
      line-height: 1.5;
    }

    .footer {
      min-height: 36px;
      flex-shrink: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 8px 16px;
      border-top: 1px solid var(--border);
    }

    .status {
      display: grid;
      grid-template-rows: 0fr;
      min-width: 0;
      opacity: 0;
      color: var(--accent-ink);
      font-size: var(--small-size);
      font-weight: 600;
      line-height: 1.35;
      text-align: center;
      transition: opacity 140ms, grid-template-rows 180ms ease 140ms;
    }

    .status.visible {
      grid-template-rows: 1fr;
      opacity: 1;
      transition: grid-template-rows 180ms ease, opacity 140ms 100ms;
    }

    .status__text {
      min-height: 0;
      overflow: hidden;
    }

    .status-announcement {
      position: absolute;
      width: 1px;
      height: 1px;
      clip-path: inset(50%);
      overflow: hidden;
    }

    @media (prefers-reduced-motion: reduce) {
      *,
      *::before,
      *::after {
        scroll-behavior: auto !important;
        transition-duration: 0.01ms !important;
      }

      .status,
      .status.visible {
        transition: none;
      }
    }
  ` + createDepthMarkStyles() + createReminderStyles({ adaptToViewport: config.isTouch });

  shadow.appendChild(style);

  function el(tag, cls, attrs = {}) {
    const element = document.createElement(tag);
    if (cls) {
      element.className = cls;
    }
    Object.entries(attrs).forEach(([key, value]) => {
      element.setAttribute(key, value);
    });
    return element;
  }

  function svgEl(tag, attrs = {}) {
    const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
    Object.entries(attrs).forEach(([key, value]) => {
      element.setAttribute(key, value);
    });
    return element;
  }

  function createLogoSvg() {
    const svg = svgEl("svg", {
      width: "18",
      height: "18",
      viewBox: "0 0 16 16",
      fill: "none",
      "aria-hidden": "true",
    });

    [
      { points: "3,3 8,7 13,3", opacity: "1" },
      { points: "3,7 8,11 13,7", opacity: "0.55" },
      { points: "3,11 8,15 13,11", opacity: "0.2" },
    ].forEach((polyline) => {
      svg.appendChild(svgEl("polyline", {
        points: polyline.points,
        stroke: "currentColor",
        "stroke-width": "1.8",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
        opacity: polyline.opacity,
      }));
    });

    return svg;
  }

  function createSwitch(id, ariaLabel) {
    const wrap = el("label", "switch");
    const input = el("input", null, {
      type: "checkbox",
      id,
      role: "switch",
      "aria-label": ariaLabel,
    });
    const track = el("span", "switch__track");
    const thumb = el("span", "switch__thumb");
    track.appendChild(thumb);
    wrap.append(input, track);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        input.click();
      }
    });
    return { wrap, input };
  }

  function createThresholdControl({ inputId, inputAriaLabel, decrementAriaLabel, incrementAriaLabel }) {
    const root = el("div", "threshold-control");
    const stepper = el("div", "threshold-stepper");
    const decrementButton = el("button", "stepper-button", {
      type: "button",
      "data-direction": "decrement",
      "aria-label": decrementAriaLabel,
    });
    decrementButton.textContent = "−";

    const display = el("div", "stepper-display");
    const input = el("input", "threshold-input", createNumericFieldAttributes({
      id: inputId,
      "aria-label": inputAriaLabel,
    }));
    const unit = el("span", "threshold-unit");
    // The value in the field's font, measured to size the field.
    const measure = createMeasure("threshold-measure");
    display.append(input, unit, measure.parentElement);

    const incrementButton = el("button", "stepper-button", {
      type: "button",
      "data-direction": "increment",
      "aria-label": incrementAriaLabel,
    });
    incrementButton.textContent = "+";

    // The complete value, written out while the field can show only its start.
    // The field itself still holds and exposes the whole value.
    const fullValue = el("p", "threshold-full-value", { "aria-hidden": "true" });
    fullValue.hidden = true;

    stepper.append(decrementButton, display, incrementButton);
    root.append(stepper, fullValue);

    return {
      root,
      stepper,
      display,
      input,
      unit,
      measure,
      fullValue,
      decrementButton,
      incrementButton,
    };
  }

  // A text field with number semantics: screen readers get a spin button with
  // its value, phones a decimal keypad, and the arrow keys step it.
  function createNumericFieldAttributes(attributes) {
    return {
      type: "text",
      role: "spinbutton",
      inputmode: "decimal",
      autocomplete: "off",
      autocapitalize: "off",
      spellcheck: "false",
      ...attributes,
    };
  }

  // The number a field's text reads as, for assistive technology, in the
  // field's own words. Text that reads as a number is valid: a refused save
  // marks the site manager's editor invalid only until its text is corrected.
  function syncNumericFieldValue(input) {
    const value = parsePositiveThreshold(input.value);
    if (value === null) {
      input.removeAttribute("aria-valuenow");
    } else {
      input.setAttribute("aria-valuenow", String(value));
      input.removeAttribute("aria-invalid");
    }
    if (input.value) {
      input.setAttribute("aria-valuetext", input.value);
    } else {
      input.removeAttribute("aria-valuetext");
    }
  }

  // A hidden box for measuring text, inside its own empty clip; append the
  // clip, the returned element's parent.
  function createMeasure(className) {
    const clip = el("span", "measure-clip", { "aria-hidden": "true" });
    const measure = el("span", className);
    clip.appendChild(measure);
    return measure;
  }

  function measureText(measure, text, size) {
    measure.style.fontSize = `${size}px`;
    measure.textContent = text;
    return measure.getBoundingClientRect().width + THRESHOLD_CARET_ROOM;
  }

  // The largest size, in half pixels from `base` down to `floor`, at which the
  // text fits `room`, or null.
  function fittingFontSize(measure, text, room, base, floor) {
    const full = measureText(measure, text, base);
    if (full <= room) {
      return base;
    }

    let size = Math.min(base, Math.floor((base * room) / full * 2) / 2);
    while (size >= floor && measureText(measure, text, size) > room) {
      size -= 0.5;
    }
    return size >= floor ? size : null;
  }

  // Sizes a threshold control to its value, which the field shows whole:
  // beside its unit at full size, or somewhat smaller; above the unit, down
  // to a readable minimum; past that, its start with an ellipsis, and the
  // whole value written below. Only the layout changes, never the text, the
  // caret or the selection. A hidden control is fitted when it appears.
  function fitThresholdControl(control) {
    const { display, input, unit, measure, fullValue } = control;
    syncNumericFieldValue(input);
    const width = display.clientWidth;
    control.fittedWidth = width;
    if (width === 0) {
      return;
    }

    const text = input.value;
    const unitWidth = unit.getBoundingClientRect().width;
    // The field's own padding and border, inside its width (border-box).
    const style = getComputedStyle(input);
    const frame = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
      + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth);
    const inlineRoom = width - 2 * THRESHOLD_PADDING_X - THRESHOLD_UNIT_GAP - unitWidth - frame;
    const stackedRoom = width - 2 * THRESHOLD_STACKED_PADDING_X - frame;
    let fit = "inline";
    let size = fittingFontSize(measure, text, inlineRoom, THRESHOLD_FONT, THRESHOLD_FONT_SMALL);
    if (size === null) {
      fit = "stacked";
      size = fittingFontSize(measure, text, stackedRoom, THRESHOLD_FONT_SMALL, THRESHOLD_FONT_MIN);
    }
    if (size === null) {
      fit = "overflow";
      size = THRESHOLD_FONT_MIN;
    }

    // Beside the unit, a smaller value keeps the field's full height, so the
    // control and its − and + buttons never get smaller.
    if (!control.fieldHeight) {
      input.style.fontSize = "";
      input.style.height = "";
      control.fieldHeight = input.getBoundingClientRect().height;
    }
    if (display.dataset.fit !== fit) {
      display.dataset.fit = fit;
    }
    input.style.fontSize = size < THRESHOLD_FONT ? `${size}px` : "";
    input.style.height = fit === "inline" && size < THRESHOLD_FONT ? `${control.fieldHeight}px` : "";
    input.style.minWidth = fit === "overflow" ? "" : `${Math.ceil(measureText(measure, text, size) + frame)}px`;
    fullValue.hidden = fit !== "overflow";
    setTextIfChanged(fullValue, fit === "overflow" ? `${text} ${unit.textContent}` : "");
  }

  // The width each site manager editor was last fitted to.
  const fittedEditorWidths = new WeakMap();

  // The site manager's editor fills its row: a long value only shrinks, down
  // to a readable minimum, and past that shows its start with an ellipsis
  // until the field is focused, and its complete text below it. Only the
  // layout changes, never the text, the caret or the selection.
  function fitManagerInput(input) {
    syncNumericFieldValue(input);
    const box = input.getBoundingClientRect().width;
    fittedEditorWidths.set(input, box);
    // The border box less padding and border: Chromium's clientWidth of a
    // text field already leaves out its padding, Firefox's does not.
    const style = getComputedStyle(input);
    const room = box
      - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth);
    if (room <= 0) {
      return;
    }

    const measure = input.form.querySelector(".site-manager__measure");
    const fullValue = input.form.querySelector(".site-manager__full-value");
    const size = fittingFontSize(measure, input.value, room, MANAGER_INPUT_FONT, MANAGER_INPUT_FONT_MIN);
    const shown = size ?? MANAGER_INPUT_FONT_MIN;
    input.style.fontSize = shown < MANAGER_INPUT_FONT ? `${shown}px` : "";
    if (size === null) {
      input.dataset.fit = "overflow";
      const value = parsePositiveThreshold(input.value);
      setTextIfChanged(fullValue, value === null ? input.value : `${input.value} ${getUnitScreensMsg(value)}`);
    } else {
      delete input.dataset.fit;
    }
    fullValue.hidden = size !== null;
  }

  // Stable elements, filled in place: typing a draft rewrites a few text nodes.
  function createScheduleView(id) {
    const root = el("div", "threshold-schedule", { id, "data-active": "true" });
    const levels = el("div", "threshold-schedule__levels", { "aria-hidden": "true" });
    const values = [1, 2, 3].map((depth) => {
      const level = el("span", "threshold-schedule__level");
      const icon = createDepthIcon(depth, { block: "depth-mark", strokeWidth: "2" });
      icon.dataset.depth = String(depth);
      const value = el("span", "threshold-schedule__value");
      level.append(icon, value);
      levels.append(level);
      return value;
    });
    const unit = el("span", "threshold-schedule__unit");
    values[2].parentElement.append(unit);
    // The levels in words, and the description of the threshold field.
    const description = el("span", "sr-only", { id: id + "Description" });
    const fallback = el("p", "threshold-schedule__fallback", { "aria-hidden": "true" });
    fallback.hidden = true;
    root.append(levels, fallback, description);
    return { root, levels, values, unit, fallback, description };
  }

  const shell = el("div", "shell");

  const header = el("header", "header");
  const brand = el("div", "brand");
  const brandIcon = el("div", "brand__icon");
  brandIcon.appendChild(createLogoSvg());
  const brandName = el("h1", "brand__name");
  brandName.textContent = msg("extensionShortName");
  brand.append(brandIcon, brandName);
  // The explainer gives way to the off status while reminders are off globally.
  const headerDescription = el("p", "header-description");
  const headerExplainer = el("span");
  headerExplainer.textContent = msg("popupExplainer");
  const headerOffStatus = el("span", "header-status");
  const headerOffTitle = el("strong", "header-status__title");
  headerOffTitle.textContent = msg("popupRemindersOffTitle");
  headerOffStatus.append(headerOffTitle, document.createTextNode(" " + msg("popupRemindersOffDetail")));
  headerOffStatus.hidden = true;
  headerDescription.append(headerExplainer, headerOffStatus);

  const headerToggle = el("div", "header__toggle");
  const headerToggleLabel = el("span", "toggle-label sr-only");
  headerToggleLabel.textContent = msg("popupGlobalToggleLabel");
  const globalSwitch = createSwitch("enabled", msg("ariaToggleGlobal"));
  globalSwitch.input.checked = true;
  headerToggle.append(headerToggleLabel, globalSwitch.wrap);

  header.append(brand, headerToggle, headerDescription);

  const storageStateEl = el("section", "storage-state", {
    role: "status",
    "aria-live": "polite",
    "aria-atomic": "true",
    "data-phase": "loading",
  });
  const storageStatePanel = el("div", "storage-state__panel");
  const storageStateMessage = el("p", "storage-state__message");
  storageStateMessage.textContent = msg("storageLoading");
  const storageRetryButton = el("button", "storage-state__retry", { type: "button" });
  storageRetryButton.textContent = msg("storageRetry");
  storageRetryButton.hidden = true;
  storageStatePanel.append(storageStateMessage, storageRetryButton);
  storageStateEl.appendChild(storageStatePanel);

  const content = el("main", "content");
  content.hidden = true;
  headerToggle.hidden = true;

  const permissionSection = el("section", "section permission-section", {
    "data-state": "loading",
    "aria-busy": "true",
  });
  const permissionHeader = el("div", "section__header");
  const permissionTitle = el("h2", "section__title");
  permissionTitle.textContent = msg("permissionHealthTitle");
  const permissionDescription = el("p", "section__description permission-status", {
    role: "status",
    tabindex: "-1",
    "aria-live": "polite",
    "aria-atomic": "true",
  });
  permissionDescription.textContent = msg("permissionHealthLoading");
  permissionHeader.append(permissionTitle, permissionDescription);
  const permissionActionButton = el("button", "permission-action", {
    type: "button",
    "aria-label": msg("ariaRestorePageAccess"),
  });
  permissionActionButton.textContent = msg("permissionRestoreAction");
  permissionActionButton.hidden = true;
  const permissionReload = el("p", "permission-reload");
  permissionReload.textContent = msg("permissionReloadHint");
  permissionReload.hidden = true;
  const permissionFallback = el("p", "permission-fallback");
  permissionFallback.textContent = msg("permissionPanelFallback");
  permissionFallback.hidden = true;
  permissionSection.append(
    permissionHeader,
    permissionActionButton,
    permissionReload,
    permissionFallback
  );

  const sessionSection = el("section", "section session-section", {
    "data-state": "loading",
    "aria-live": "polite",
    "aria-busy": "true",
  });
  const sessionHeader = el("div", "section__header");
  const sessionTitle = el("h2", "section__title");
  const sessionDescription = el("p", "section__description");
  sessionTitle.textContent = msg("sessionStateLoadingTitle");
  sessionDescription.textContent = msg("sessionStateLoadingDescription");
  sessionHeader.append(sessionTitle, sessionDescription);
  const sessionActionButton = el("button", "session-action", {
    type: "button",
    "aria-label": msg("ariaSessionPause"),
  });
  sessionActionButton.textContent = msg("sessionStateLoadingAction");
  sessionActionButton.disabled = true;
  sessionSection.append(sessionHeader, sessionActionButton);
  sessionSection.hidden = true;

  // While reminders run, pausing is a quiet action after the current-site
  // settings; the session banner above them only appears while paused or unavailable.
  const pauseRow = el("div", "pause-row");
  const pauseActionButton = el("button", "quiet-button pause-action", {
    type: "button",
    "aria-label": msg("ariaSessionPause"),
  });
  pauseActionButton.textContent = msg("sessionPauseAction");
  pauseActionButton.disabled = true;
  pauseRow.appendChild(pauseActionButton);

  const persistentSettings = el("div", "persistent-settings");

  const thresholdSection = el("section", "section");
  const thresholdHeader = el("div", "section__header");
  const thresholdHeaderRow = el("div", "section__header-row");
  const thresholdTitle = el("h2", "section__title");
  thresholdTitle.textContent = msg("popupThresholdTitle");
  const thresholdHelpButton = el("button", "icon-button", {
    type: "button",
    "aria-label": msg("ariaThresholdHelpToggle"),
    "aria-controls": "thresholdHelper",
    "aria-expanded": "false",
  });
  thresholdHelpButton.textContent = "?";
  thresholdHeaderRow.append(thresholdTitle, thresholdHelpButton);
  thresholdHeader.append(thresholdHeaderRow);

  const thresholdShell = el("div", "threshold-shell");
  const globalThresholdControl = createThresholdControl({
    inputId: "globalThresholdValue",
    inputAriaLabel: msg("ariaThresholdValue"),
    decrementAriaLabel: msg("ariaDecreaseThreshold"),
    incrementAriaLabel: msg("ariaIncreaseThreshold"),
  });
  const thresholdHelper = el("div", "helper-copy", { id: "thresholdHelper" });
  thresholdHelper.hidden = true;
  const thresholdHelperScreens = el("p");
  thresholdHelperScreens.textContent = msg("popupThresholdHelperScreens");
  const thresholdHelperCustom = el("p");
  thresholdHelperCustom.textContent = msg("popupThresholdCustomHint");
  const thresholdHelperBehavior = el("p");
  thresholdHelperBehavior.textContent = msg("popupThresholdBehaviorHint");
  thresholdHelper.append(thresholdHelperScreens, thresholdHelperCustom, thresholdHelperBehavior);
  const globalSchedule = createScheduleView("globalThresholdSchedule");
  // While the current site uses its own value, the global one applies elsewhere.
  // The site's own value needs no caption of its own: its switch, the site
  // description and the reminder levels below it already say what it is.
  const globalThresholdRole = el("p", "threshold-role", { id: "globalThresholdRole" });
  globalThresholdRole.textContent = msg("popupThresholdDefaultRole");
  globalThresholdRole.hidden = true;
  thresholdShell.append(globalThresholdControl.root, globalSchedule.root, globalThresholdRole, thresholdHelper);
  thresholdSection.append(thresholdHeader, thresholdShell);

  const textSection = el("section", "section");
  const textHeader = el("div", "section__header");
  const textHeaderRow = el("div", "section__header-row");
  const textTitle = el("h2", "section__title", { id: "notificationTextLabel" });
  textTitle.textContent = msg("popupNotificationTextTitle");
  const textResetButton = el("button", "ghost-button reminder-editor__reset", { type: "button" });
  textResetButton.textContent = msg("notificationTextReset");
  const textDescription = el("p", "section__description", { id: "notificationTextHint" });
  textDescription.textContent = msg("popupNotificationTextHint");
  textHeaderRow.append(textTitle, textResetButton);
  textHeader.append(textHeaderRow, textDescription);

  const textInput = el("textarea", "text-input", {
    rows: "2",
    id: "notificationText",
    placeholder: DEFAULTS.text,
    "aria-labelledby": "notificationTextLabel",
    "aria-describedby": "notificationTextHint",
  });

  const previewBlock = el("div", "preview-block", {
    role: "group",
    "aria-labelledby": "notificationPreviewLabel",
  });
  const previewLabel = el("span", "preview-label", { id: "notificationPreviewLabel" });
  previewLabel.textContent = msg("popupPreviewLabel");
  const { card: previewCard, message: previewTitle } = createReminderCard({
    depth: 1,
    text: DEFAULTS.text,
    preview: true,
  });
  const previewStage = el("div", "preview-stage");
  previewStage.appendChild(previewCard);
  const previewHint = el("p", "section__description", { id: "notificationPreviewTruncation" });
  previewHint.textContent = msg("popupPreviewTruncation");
  previewHint.hidden = true;
  previewBlock.append(previewLabel, previewStage, previewHint);

  const siteSection = el("section", "section");
  const siteHeader = el("div", "section__header");
  const siteTitle = el("h2", "section__title");
  siteTitle.textContent = msg("popupSiteTitleFallback");
  const siteDescription = el("p", "section__description");
  siteDescription.textContent = msg("popupSiteDescriptionDefault");
  siteHeader.append(siteTitle, siteDescription);

  const siteUnavailableNote = el("div", "site-note");
  siteUnavailableNote.textContent = msg("popupCurrentSiteUnavailable");
  siteUnavailableNote.hidden = true;

  const siteEnabledRow = el("div", "section-row");
  const siteEnabledCopy = el("div", "section-row__copy");
  const siteEnabledTitle = el("span", "section-row__title");
  siteEnabledTitle.textContent = msg("enabledOnSite");
  siteEnabledCopy.appendChild(siteEnabledTitle);
  const siteSwitch = createSwitch("siteEnabled", msg("enabledOnSite"));
  siteSwitch.input.checked = true;
  siteEnabledRow.append(siteEnabledCopy, siteSwitch.wrap);

  const siteOverrideRow = el("div", "section-row");
  const siteOverrideCopy = el("div", "section-row__copy");
  const siteOverrideTitle = el("span", "section-row__title");
  siteOverrideTitle.textContent = msg("popupSiteOverrideToggleLabel");
  siteOverrideCopy.appendChild(siteOverrideTitle);
  const overrideSwitch = createSwitch("siteOverrideEnabled", msg("siteOverrideEnabled"));
  siteOverrideRow.append(siteOverrideCopy, overrideSwitch.wrap);

  const siteOverridePanel = el("div", "site-override-panel");
  siteOverridePanel.hidden = true;
  const siteThresholdControl = createThresholdControl({
    inputId: "siteThresholdValue",
    inputAriaLabel: msg("ariaSiteThresholdValue"),
    decrementAriaLabel: msg("ariaDecreaseSiteThreshold"),
    incrementAriaLabel: msg("ariaIncreaseSiteThreshold"),
  });
  const siteSchedule = createScheduleView("siteThresholdSchedule");
  siteOverridePanel.append(siteThresholdControl.root, siteSchedule.root);

  const manageButton = el("button", "ghost-button", {
    type: "button",
    "aria-controls": "siteSettingsManager",
    "aria-expanded": "false",
  });
  manageButton.textContent = msg("manageSites");
  const siteManager = el("div", "site-manager", {
    id: "siteSettingsManager",
    role: "region",
    "aria-labelledby": "siteSettingsManagerTitle",
  });
  siteManager.hidden = true;
  const siteManagerHeader = el("div", "site-manager__header");
  const siteManagerTitle = el("h3", "site-manager__title", { id: "siteSettingsManagerTitle" });
  siteManagerTitle.textContent = msg("siteManagerTitle");
  const siteManagerCloseButton = el("button", "icon-button", {
    type: "button",
    "aria-label": msg("siteManagerClose"),
  });
  siteManagerCloseButton.textContent = "✕";
  siteManagerHeader.append(siteManagerTitle, siteManagerCloseButton);
  const siteManagerList = el("div", "site-manager__list");
  siteManager.append(siteManagerHeader, siteManagerList);

  siteSection.append(
    siteHeader,
    siteUnavailableNote,
    siteEnabledRow,
    siteOverrideRow,
    siteOverridePanel,
    manageButton,
    siteManager,
  );

  textSection.append(textHeader, textInput, previewBlock);

  const backupSection = el("section", "backup-section", { "aria-labelledby": "settingsBackupTitle" });
  const backupTitle = el("h2", "sr-only", { id: "settingsBackupTitle" });
  backupTitle.textContent = msg("settingsBackupTitle");
  const backupDescription = el("p", "backup-note");
  backupDescription.textContent = msg("settingsBackupDescription");
  const backupActions = el("div", "backup-actions");
  const exportButton = el("button", "quiet-button backup-action", {
    type: "button",
    id: "settingsExport",
    "aria-label": msg("ariaExportSettings"),
  });
  exportButton.textContent = msg("settingsExportAction");
  const importButton = el("button", "quiet-button backup-action", {
    type: "button",
    id: "settingsImport",
    "aria-label": msg("ariaImportSettings"),
  });
  importButton.textContent = msg("settingsImportAction");
  backupActions.append(exportButton, importButton);

  const importError = el("p", "import-error", {
    role: "alert",
    "aria-live": "assertive",
    tabindex: "-1",
  });
  importError.hidden = true;
  backupSection.append(backupTitle, backupActions, backupDescription, importError);

  persistentSettings.append(thresholdSection, siteSection, pauseRow, textSection);
  content.append(permissionSection, sessionSection, persistentSettings, backupSection);

  const footer = el("footer", "footer");
  const statusEl = el("div", "status", { "aria-hidden": "true" });
  const statusText = el("span", "status__text");
  statusEl.appendChild(statusText);
  const statusAnnouncement = el("span", "status-announcement", {
    role: "status",
    "aria-live": "polite",
    "aria-atomic": "true",
  });
  footer.append(statusEl, statusAnnouncement);

  shell.append(header, storageStateEl, content, footer);
  shadow.appendChild(shell);

  let activeHostname = "";
  let currentThreshold = DEFAULTS.threshold;
  let isSiteManagerOpen = false;
  let editingOverrideHost = "";
  // Unsaved editor text, kept when its row is rebuilt while the editor is open.
  let editingDraft = null;
  // The settings generation the open editor began in (ADR-007).
  let editingGeneration = null;
  let pendingConfirmation = null;
  let feedbackOwner = null;
  let statusTimer = null;
  let statusDismissalPending = false;
  let statusIsTextSave = false;
  let textStatusTimer = null;
  let statusPress = null;
  let statusAfterPress = null;
  let pointerPressed = false;
  let storageErrorPhase = null;
  let uiWriteRevision = 0;
  let settingsState = normalizeSettings(schemaDefaults, { defaultText: DEFAULTS.text });
  // The background's import generation for settingsState; null until loaded.
  let settingsGeneration = null;
  let sessionUiPhase = "loading";
  let isSessionPaused = false;
  // The last checked page access, kept while a request is in progress.
  let hostAccessState = null;
  let sessionRequestRevision = 0;
  let permissionRequestRevision = 0;

  function setGlobalThresholdValue(value, { syncInput = true } = {}) {
    currentThreshold = value;
    if (syncInput) {
      globalThresholdControl.input.value = formatThresholdNumber(value);
    }
    globalThresholdControl.unit.textContent = getUnitScreensMsg(value);
    fitThresholdControl(globalThresholdControl);

    if (!overrideSwitch.input.checked) {
      setSiteThresholdValue(value);
    }
    syncThresholdContext();
  }

  function setSiteThresholdValue(value, { syncInput = true } = {}) {
    if (syncInput) {
      siteThresholdControl.input.value = formatThresholdNumber(value);
    }
    siteThresholdControl.unit.textContent = getUnitScreensMsg(value);
    fitThresholdControl(siteThresholdControl);
    syncThresholdContext();
  }

  const thresholdControls = [globalThresholdControl, siteThresholdControl];

  // Refits a control whose width changed: a resized popup or phone, browser
  // zoom, or a control that was hidden. Height changes, such as a value
  // moving above its unit, are left alone, and the fit runs outside the
  // observer callback.
  const thresholdResizeObserver = typeof ResizeObserver === "function"
    ? new ResizeObserver((entries) => {
      const changed = entries
        .map((entry) => thresholdControls.find((control) => control.stepper === entry.target))
        .filter((control) => control && control.fittedWidth !== control.display.clientWidth);
      if (changed.length > 0) {
        requestAnimationFrame(() => changed.forEach(fitThresholdControl));
      }
    })
    : null;

  thresholdControls.forEach((control) => thresholdResizeObserver?.observe(control.stepper));

  let previewMeasurement = null;
  let previewWidth = null;

  function measurePreviewAfterLayout() {
    if (previewMeasurement !== null) {
      return;
    }
    previewMeasurement = requestAnimationFrame(() => {
      previewMeasurement = null;
      // These heights are rounded to whole CSS pixels. A hidden preview is
      // measured again when it has a width, and a clipped line exceeds 1px.
      const truncated = previewTitle.scrollHeight - previewTitle.clientHeight > 1;
      if (previewHint.hidden === truncated) {
        previewHint.hidden = !truncated;
        textInput.setAttribute("aria-describedby", truncated
          ? "notificationTextHint notificationPreviewTruncation"
          : "notificationTextHint");
      }
    });
  }

  const previewResizeObserver = new ResizeObserver(([entry]) => {
    // Text and the hint can change the height. Only a new wrapping width
    // calls for another measurement, outside the observer callback.
    const width = entry.contentRect.width;
    if (width !== previewWidth) {
      previewWidth = width;
      measurePreviewAfterLayout();
    }
  });
  previewResizeObserver.observe(previewTitle);
  document.fonts?.addEventListener("loadingdone", measurePreviewAfterLayout);

  function syncPreviewText() {
    const text = textInput.value.trim() || DEFAULTS.text;
    if (previewTitle.textContent !== text) {
      previewTitle.textContent = text;
      measurePreviewAfterLayout();
    }
    textResetButton.disabled = text === DEFAULTS.text;
    return text;
  }

  function syncThresholdHelpVisibility() {
    const isExpanded = !thresholdHelper.hidden;
    thresholdHelpButton.setAttribute("aria-expanded", String(isExpanded));
  }

  // Feedback follows user actions, including drafts and reads. Settings
  // responses still use the write revision to reconcile persisted state.
  function beginFeedback(textSave = false) {
    clearTimeout(textStatusTimer);
    feedbackOwner = { textSave };
    return feedbackOwner;
  }

  function showStatus(message, owner) {
    if (owner !== feedbackOwner) {
      return;
    }
    if (statusPress) {
      statusAfterPress = { message, owner };
      return;
    }

    statusText.textContent = message;
    statusAnnouncement.textContent = message;
    statusEl.classList.add("visible");
    statusIsTextSave = owner.textSave;
    statusDismissalPending = false;
    clearTimeout(statusTimer);
    statusTimer = setTimeout(hideStatus, 2200);
  }

  function hideStatus() {
    clearTimeout(statusTimer);
    if (statusPress) {
      statusDismissalPending = true;
      return;
    }
    statusDismissalPending = false;
    statusIsTextSave = false;
    statusEl.classList.remove("visible");
    statusAnnouncement.textContent = "";
  }

  function setStorageUiState(phase, errorPhase = null) {
    const isReady = phase === "ready";
    const isError = phase === "error";
    const activeElement = shadow.activeElement;
    const settingsFocusWillBeHidden = Boolean(
      isError
      && activeElement
      && (content.contains(activeElement) || headerToggle.contains(activeElement))
    );

    storageErrorPhase = isError ? errorPhase : null;
    if (isError) {
      beginFeedback();
      hideStatus();
    }
    storageStateEl.hidden = isReady;
    content.hidden = !isReady;
    headerToggle.hidden = !isReady;
    storageRetryButton.hidden = !isError;
    storageStateEl.dataset.phase = phase;
    storageStateEl.setAttribute("role", isError ? "alert" : "status");
    syncThresholdContext();

    if (isReady) {
      shell.removeAttribute("aria-busy");
      // The controls were laid out hidden; fit them before the first paint.
      thresholdControls.forEach(fitThresholdControl);
      return;
    }

    shell.setAttribute("aria-busy", phase === "loading" ? "true" : "false");
    storageStateMessage.textContent = msg(phase === "loading" ? "storageLoading" : {
      read: "storageReadError",
      unsaved: "storageChangeNotSaved",
    }[errorPhase] || "storageWriteError");

    if (settingsFocusWillBeHidden) {
      storageRetryButton.focus();
    }
  }

  // Reminders off keeps every setting usable and legible; the header and the
  // reminder levels say that reminders are off instead of fading the controls.
  function syncGlobalState() {
    syncThresholdContext();
  }

  function setTextIfChanged(node, text) {
    if (node.textContent !== text) {
      node.textContent = text;
    }
  }

  const scheduleListFormat = typeof Intl.ListFormat === "function"
    ? new Intl.ListFormat(uiLanguage, { type: "conjunction" })
    : null;
  // Longer levels do not fit the compact row on a narrow phone: the row gives
  // way to the 2x and 3x wording, while screen readers still get the values.
  const SCHEDULE_COMPACT_LEVEL_LENGTH = 7;

  function renderSchedule(view, value, active) {
    const levels = calculateThresholdSchedule(value);
    const formatted = levels?.map((level) => formatThresholdDecimal(level, uiLanguage)) ?? null;
    const compact = Boolean(formatted?.every((text) => text.length <= SCHEDULE_COMPACT_LEVEL_LENGTH));
    const unit = levels ? getUnitScreensMsg(Number(levels[2])) : "";

    view.root.dataset.active = String(active);
    view.levels.hidden = !compact;
    view.fallback.hidden = compact;
    if (compact) {
      formatted.forEach((text, index) => setTextIfChanged(view.values[index], text));
      setTextIfChanged(view.unit, unit);
    } else {
      setTextIfChanged(view.fallback, msg("popupThresholdBehaviorHint"));
    }

    const list = formatted
      ? (scheduleListFormat ? scheduleListFormat.format(formatted) : formatted.join(", "))
      : "";
    setTextIfChanged(view.description, formatted
      ? msg("popupThresholdSchedule", list + "\u00a0" + unit)
      : msg("popupThresholdBehaviorHint"));
  }

  // Which threshold applies on this page, its three reminder levels, whether a
  // reminder can appear now, and the words for all of it. Drafts count like the
  // unit label: a valid typed value shows its levels; anything else shows the
  // saved value's. Nothing here writes settings.
  function syncThresholdContext() {
    const hasHost = Boolean(activeHostname);
    const usesSiteValue = hasHost && overrideSwitch.input.checked;
    const siteOn = !hasHost || siteSwitch.input.checked;
    const globalOn = globalSwitch.input.checked;
    // A reminder cannot appear now while reminders are off here or everywhere,
    // paused, or without access to any page. Only a confirmed pause state
    // counts: while it is first read, read again, being changed, or could not
    // be read, the levels stay neutral. An unsupported page shows the default;
    // partial access proves nothing.
    const active = globalOn
      && siteOn
      && sessionUiPhase === "ready"
      && !isSessionPaused
      && hostAccessState !== ACCESS_STATES.missing;

    globalThresholdControl.root.dataset.effective = String(!usesSiteValue);
    siteThresholdControl.root.dataset.effective = String(usesSiteValue);
    globalSchedule.root.hidden = usesSiteValue;
    globalThresholdRole.hidden = !usesSiteValue;
    siteSchedule.root.hidden = !usesSiteValue;
    globalThresholdControl.input.setAttribute(
      "aria-describedby",
      usesSiteValue ? globalThresholdRole.id : globalSchedule.description.id
    );
    siteThresholdControl.input.setAttribute("aria-describedby", siteSchedule.description.id);

    if (usesSiteValue) {
      const saved = settingsState[KEYS.siteOverrides][activeHostname];
      const fallback = typeof saved === "number" ? saved : currentThreshold;
      renderSchedule(siteSchedule, parsePositiveThreshold(siteThresholdControl.input.value) ?? fallback, active);
    } else {
      renderSchedule(globalSchedule, parsePositiveThreshold(globalThresholdControl.input.value) ?? currentThreshold, active);
    }

    if (hasHost) {
      setTextIfChanged(siteDescription, msg(
        !siteSwitch.input.checked
          ? "popupSiteDescriptionOff"
          : usesSiteValue ? "popupSiteDescriptionCustom" : "popupSiteDescriptionDefault"
      ));
    }

    // Only settings that loaded can say reminders are off.
    const showOff = !globalOn && !headerToggle.hidden;
    headerExplainer.hidden = showOff;
    headerOffStatus.hidden = !showOff;
  }

  function syncSiteAvailability() {
    const hasHost = Boolean(activeHostname);
    siteUnavailableNote.hidden = hasHost;
    siteDescription.hidden = !hasHost;
    siteEnabledRow.hidden = !hasHost;
    siteOverrideRow.hidden = !hasHost;
    siteSwitch.input.disabled = !hasHost;
    overrideSwitch.input.disabled = !hasHost;
    syncOverrideVisibility();
    syncSiteManagerVisibility();

    // The heading names the host, so the switch row keeps its short label;
    // the switch's accessible name starts with that label and adds the host.
    if (!hasHost) {
      siteTitle.textContent = msg("popupSiteTitleFallback");
      siteSwitch.input.setAttribute("aria-label", msg("enabledOnSite"));
    } else {
      siteTitle.textContent = msg("popupSiteTitle", activeHostname);
      siteSwitch.input.setAttribute("aria-label", msg("ariaEnabledOnThisSite", activeHostname));
    }
  }

  async function resolveActiveTabContext() {
    const tabs = await browser.tabs.query({ active: true, currentWindow: true });
    const activeTab = tabs[0];
    const pageContext = getCurrentPageContext(activeTab?.url);
    activeHostname = pageContext.available
      ? normalizeHostname(pageContext.hostname) || ""
      : "";
  }

  function syncPermissionUi(state, outcome = null) {
    if (Object.values(ACCESS_STATES).includes(state)) {
      hostAccessState = state;
      syncThresholdContext();
    }
    const requesting = state === "requesting";
    const restored = outcome === REQUEST_OUTCOMES.restored;
    const missingState = [
      ACCESS_STATES.missing,
      ACCESS_STATES.partial,
      ACCESS_STATES.unavailable,
    ].includes(state);
    const failedOutcome = outcome && outcome !== REQUEST_OUTCOMES.restored;

    permissionSection.dataset.state = restored ? "restored" : outcome || state;
    // Healthy access needs no card; it appears only when access needs attention.
    permissionSection.hidden = !outcome && (state === "loading" || state === ACCESS_STATES.granted);
    permissionSection.setAttribute("aria-busy", String(state === "loading" || requesting));
    permissionActionButton.hidden = !(missingState || failedOutcome || requesting);
    permissionActionButton.disabled = requesting;
    permissionActionButton.textContent = msg(
      requesting ? "permissionRequestingAction" : "permissionRestoreAction"
    );
    permissionReload.hidden = !restored;
    permissionFallback.hidden = !failedOutcome && state !== ACCESS_STATES.unavailable;

    if (outcome) {
      const outcomeMessage = {
        [REQUEST_OUTCOMES.restored]: "permissionRestored",
        [REQUEST_OUTCOMES.denied]: "permissionRequestDenied",
        [REQUEST_OUTCOMES.partial]: "permissionRequestPartial",
        [REQUEST_OUTCOMES.exception]: "permissionRequestException",
        [REQUEST_OUTCOMES.unverified]: "permissionRequestUnverified",
      }[outcome];
      permissionDescription.textContent = msg(outcomeMessage);
      return;
    }

    const stateMessage = {
      loading: "permissionHealthLoading",
      requesting: "permissionHealthRequesting",
      [ACCESS_STATES.granted]: "permissionHealthGranted",
      [ACCESS_STATES.missing]: "permissionHealthMissing",
      [ACCESS_STATES.partial]: "permissionHealthPartial",
      [ACCESS_STATES.unavailable]: "permissionHealthUnavailable",
    }[state];
    permissionDescription.textContent = msg(stateMessage);
  }

  async function loadPermissionHealth() {
    const revision = ++permissionRequestRevision;
    syncPermissionUi("loading");
    const health = await checkHostAccess(browser.permissions);
    if (revision === permissionRequestRevision) {
      syncPermissionUi(health.state);
    }
    return health;
  }

  function sendSettingsMessage(message) {
    return browser.runtime.sendMessage(message).then((response) => {
      if (!response || typeof response.ok !== "boolean") {
        throw new Error("SETTINGS_BACKGROUND_UNAVAILABLE");
      }
      classifySettingsResponse(response);
      return response;
    });
  }

  // Decides once, before any consumer sees a reply, whether its settings may
  // be applied. The background's generation never moves backwards, so:
  // - a newer generation reveals an import this popup missed and is shown;
  // - the current generation may update what the popup shows;
  // - an older one left the background before an import this popup already
  //   shows, and changes nothing but its draft's acknowledgement;
  // - an unknown one (an unreadable counter) may report success or failure
  //   but never replaces the settings shown once a generation is known.
  function classifySettingsResponse(response) {
    const generation = Number.isSafeInteger(response.generation) ? response.generation : null;
    if (generation !== null && (settingsGeneration === null || generation > settingsGeneration)) {
      if (settingsGeneration !== null && response.settings) {
        applyImportedSettings(response.settings, generation);
      } else if (settingsGeneration === null) {
        settingsGeneration = generation;
      }
    }

    response.older = generation !== null && settingsGeneration !== null && generation < settingsGeneration;
    response.current = generation === settingsGeneration;
  }

  function sendSessionMessage(message) {
    return browser.runtime.sendMessage(message).then((response) => {
      if (!response || typeof response.ok !== "boolean") {
        throw new Error("SESSION_BACKGROUND_UNAVAILABLE");
      }
      return response;
    });
  }

  // A successful reply confirms a state only with a boolean pause flag, the
  // rule content scripts follow (ADR-008). Anything else is a failed read.
  function confirmedSessionState(response, failure) {
    if (!response.ok) {
      throw new Error(response.error || failure);
    }
    const state = parseSessionState(response);
    if (!state) {
      throw new Error("SESSION_STATE_MALFORMED");
    }
    return state;
  }

  function syncSessionUi(phase, paused = isSessionPaused, { preserveActionFocus = false } = {}) {
    const focusedAction = [sessionActionButton, pauseActionButton]
      .find((button) => button === shadow.activeElement);
    sessionUiPhase = phase;
    isSessionPaused = paused === true;
    syncThresholdContext();
    sessionSection.setAttribute("aria-busy", String(phase === "loading"));
    sessionActionButton.disabled = phase === "loading" && !preserveActionFocus;
    pauseActionButton.disabled = phase === "loading" && !preserveActionFocus;

    // Visibility follows confirmed state only, so a pending toggle keeps its button in place.
    // A confirmed change, including one broadcast from another page, carries focus across.
    const showBanner = phase === "error" || isSessionPaused;
    sessionSection.hidden = !showBanner;
    pauseActionButton.hidden = showBanner;
    if (focusedAction?.closest("[hidden]")) {
      focusVisibleSessionAction();
    }

    if (phase === "loading") {
      sessionSection.dataset.state = "loading";
      sessionTitle.textContent = msg("sessionStateLoadingTitle");
      sessionDescription.textContent = msg("sessionStateLoadingDescription");
      sessionActionButton.textContent = msg("sessionStateLoadingAction");
      sessionActionButton.setAttribute("aria-label", msg("sessionStateLoadingAction"));
      return;
    }

    if (phase === "error") {
      sessionSection.dataset.state = "error";
      sessionTitle.textContent = msg("sessionStateErrorTitle");
      sessionDescription.textContent = msg("sessionStateErrorDescription");
      sessionActionButton.textContent = msg("sessionStateRetryAction");
      sessionActionButton.setAttribute("aria-label", msg("ariaSessionRetry"));
      return;
    }

    sessionSection.dataset.state = isSessionPaused ? "paused" : "active";
    sessionTitle.textContent = msg(isSessionPaused ? "sessionPausedTitle" : "sessionPauseTitle");
    sessionDescription.textContent = msg(
      isSessionPaused ? "sessionPausedDescription" : "sessionPauseDescription"
    );
    sessionActionButton.textContent = msg(
      isSessionPaused ? "sessionResumeAction" : "sessionPauseAction"
    );
    sessionActionButton.setAttribute(
      "aria-label",
      msg(isSessionPaused ? "ariaSessionResume" : "ariaSessionPause")
    );
  }

  async function loadSessionState() {
    const revision = ++sessionRequestRevision;
    syncSessionUi("loading");

    try {
      const response = await sendSessionMessage({ type: SESSION_MESSAGE_TYPES.get });
      if (revision !== sessionRequestRevision) {
        return;
      }

      syncSessionUi("ready", confirmedSessionState(response, "SESSION_STATE_UNAVAILABLE").paused);
    } catch (error) {
      if (revision === sessionRequestRevision) {
        syncSessionUi("error");
      }
    }
  }

  browser.runtime.onMessage.addListener((message) => {
    if (message?.type === SETTINGS_REPLACED_MESSAGE) {
      // A late broadcast of an older import must not undo a newer one.
      if (
        Number.isSafeInteger(message.generation)
        && (settingsGeneration === null || message.generation > settingsGeneration)
        && message.settings
        && typeof message.settings === "object"
      ) {
        applyImportedSettings(message.settings, message.generation);
      }
      return;
    }

    // A broadcast without a usable state confirms nothing, so it neither
    // replaces the state shown nor cancels a read or change in progress.
    const state = message?.type === SESSION_MESSAGE_TYPES.changed ? parseSessionState(message) : null;
    if (!state) {
      return;
    }

    sessionRequestRevision += 1;
    syncSessionUi("ready", state.paused);
  });

  // Only a write that failed after the background accepted the change is
  // retried as a write. A change the background refused, or no longer holds,
  // was never saved: the popup reads the settings again and asks for the
  // change again. A failed read is read again.
  function failedResponsePhase(response, { change = false } = {}) {
    if (response.error === "STORAGE_WRITE_FAILED") {
      return "write";
    }
    return !change && response.phase === "read" ? "read" : "unsaved";
  }

  // Only the reply to the popup's latest write updates it, and only if it is
  // not older than the settings the popup shows (see classifySettingsResponse).
  function handleWriteResponse(revision, response, successMessage, owner) {
    if (revision !== uiWriteRevision || response.older) {
      return;
    }

    if (response.current) {
      rememberResponseSettings(response);
    }
    if (!response.ok) {
      setStorageUiState("error", failedResponsePhase(response, { change: true }));
      return;
    }
    if (response.superseded || owner !== feedbackOwner) {
      return;
    }
    if (owner.textSave) {
      // Only the latest successful edit can announce a save after a pause.
      textStatusTimer = setTimeout(() => {
        showStatus(successMessage, owner);
      }, REMINDER_TEXT_STATUS_DELAY);
    } else {
      showStatus(successMessage, owner);
    }
  }

  function rememberResponseSettings(response) {
    if (response?.settings) {
      settingsState = normalizeSettings(response.settings, { defaultText: DEFAULTS.text });
      reconcileThresholdControls();
    }
  }

  function persistSettingsPatch(patch, successMessage = msg("statusAutoSaved"), { textEdit = false, ...extra } = {}) {
    const owner = beginFeedback(textEdit);
    settingsState = normalizeSettings(
      { ...settingsState, ...patch },
      { defaultText: DEFAULTS.text }
    );

    const revision = ++uiWriteRevision;
    const operation = sendSettingsMessage({
      ...extra,
      type: MESSAGE_TYPES.update,
      patch,
    });

    operation.then((response) => handleWriteResponse(revision, response, successMessage, owner)).catch(() => {
      if (revision === uiWriteRevision) {
        setStorageUiState("error", "write");
      }
    });

    return operation;
  }

  function persistSiteSettingsIntent(intent, successMessage, focusRequest = null, extra = {}) {
    const owner = beginFeedback();
    try {
      settingsState = applySiteSettingsIntent(
        settingsState,
        intent,
        { defaultText: DEFAULTS.text }
      );
    } catch (error) {
      showStatus(msg("statusError"), owner);
      return Promise.reject(error);
    }

    syncActiveSiteControls({
      preserveFocusedThreshold: siteThresholdEditor.dirty,
    });
    renderManagerRows([normalizeHostname(intent.hostname)], focusRequest);

    const revision = ++uiWriteRevision;
    const operation = sendSettingsMessage({
      ...extra,
      type: MESSAGE_TYPES.updateSite,
      intent,
    });

    operation.then((response) => handleWriteResponse(revision, response, successMessage, owner)).catch(() => {
      if (revision === uiWriteRevision) {
        setStorageUiState("error", "write");
      }
    });

    return operation;
  }

  // ── Threshold drafts ──────────────────────────────────────────────────────
  // A threshold field is dirty only after the user edits it, and only a dirty
  // field commits: on Enter, a native change (arrow keys or leaving a changed
  // field), leaving the field, or closing the popup. A stepper commits from the
  // draft or else the saved value. Each commit and mirrored draft names the
  // settings generation its edit began in, so an edit from before an import
  // never replaces it. A dirty draft, and a commit until its write is
  // confirmed, is mirrored to the background, which commits it if the popup
  // closes first. Tabs only read stored settings. See ADR-007.
  const DRAFT_PORT_RECONNECT_LIMIT = 2;
  const draftSession = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
  const thresholdEditors = [];
  let draftPort = null;
  let draftPortFailures = 0;
  let draftSequence = 0;

  function createThresholdEditor(control, editor) {
    const thresholdEditor = {
      control,
      ...editor,
      // True from the user's first edit until it is committed or discarded.
      dirty: false,
      // The settings generation the current edit began in.
      editGeneration: null,
      // The { id, value, generation } the background holds, or null.
      mirror: null,
    };
    thresholdEditors.push(thresholdEditor);
    return thresholdEditor;
  }

  const globalThresholdEditor = createThresholdEditor(globalThresholdControl, {
    getTarget: () => ({ scope: "global" }),
    isActive: () => true,
    getCommittedValue: () => settingsState[KEYS.threshold],
    showValue: (value) => setGlobalThresholdValue(value),
    persist(value, extra) {
      setGlobalThresholdValue(value);
      const operation = persistSettingsPatch({ [KEYS.threshold]: value }, msg("statusAutoSaved"), extra);
      syncManagerGlobalThreshold();
      return operation;
    },
  });

  const siteThresholdEditor = createThresholdEditor(siteThresholdControl, {
    getTarget: () => ({ scope: "site", hostname: activeHostname }),
    isActive: () => Boolean(activeHostname) && overrideSwitch.input.checked,
    getCommittedValue: () => settingsState[KEYS.siteOverrides][activeHostname] ?? settingsState[KEYS.threshold],
    showValue: (value) => setSiteThresholdValue(value),
    persist(value, extra) {
      setSiteThresholdValue(value);
      return persistSiteSettingsIntent(
        { hostname: activeHostname, override: value },
        msg("statusAutoSaved"),
        null,
        extra
      );
    },
  });

  function connectDraftPort() {
    if (!draftPort) {
      const port = browser.runtime.connect({ name: THRESHOLD_DRAFT_PORT });
      draftPort = port;
      port.onMessage.addListener(handleDraftPortMessage);
      port.onDisconnect.addListener(() => handleDraftPortDisconnect(port));
    }

    return draftPort;
  }

  function postDraftMessage(message) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let port = null;
      try {
        port = connectDraftPort();
        port.postMessage(message);
        return;
      } catch (error) {
        if (draftPort === port) {
          draftPort = null;
        }
      }
    }
  }

  function draftMessage(editor, { id, value, generation }) {
    return {
      type: THRESHOLD_DRAFT_MESSAGE_TYPES.draft,
      session: draftSession,
      target: editor.getTarget(),
      id,
      value,
      generation,
    };
  }

  // Mirrors a value, or clears the mirror with null, under a new draft id.
  // Ids only grow, so a late message can never replace a newer one.
  function mirrorThreshold(editor, value, generation = null) {
    const id = ++draftSequence;
    if (value === null && editor.mirror === null) {
      return id;
    }

    editor.mirror = value === null ? null : { id, value, generation };
    postDraftMessage(draftMessage(editor, { id, value, generation }));
    if (value === null) {
      releaseIdleDraftPort();
    }
    return id;
  }

  // The port only exists while a value is mirrored, so an open popup does not
  // keep the background alive.
  function releaseIdleDraftPort() {
    if (!draftPort || thresholdEditors.some((editor) => editor.mirror !== null)) {
      return;
    }

    const port = draftPort;
    draftPort = null;
    try {
      port.disconnect();
    } catch (error) {
      // Already disconnected.
    }
  }

  function handleDraftPortMessage() {
    // Any message, including the greeting, shows the background is running.
    draftPortFailures = 0;
  }

  function handleDraftPortDisconnect(port) {
    if (draftPort === port) {
      draftPort = null;
    }

    const mirrored = thresholdEditors.filter((editor) => editor.mirror !== null);
    if (mirrored.length === 0) {
      return;
    }

    // The background stopped, for example an idle service worker. Mirror the
    // same drafts again while the popup is open, unless it cannot start at all.
    draftPortFailures += 1;
    if (draftPortFailures <= DRAFT_PORT_RECONNECT_LIMIT) {
      mirrored.forEach((editor) => postDraftMessage(draftMessage(editor, editor.mirror)));
    }
  }

  // Ends the current edit; returns the id that supersedes its drafts.
  function endThresholdEdit(editor) {
    editor.dirty = false;
    editor.editGeneration = null;
    return mirrorThreshold(editor, null);
  }

  function discardThresholdEdit(editor) {
    endThresholdEdit(editor);
    editor.showValue(editor.getCommittedValue());
  }

  function commitThresholdValue(editor, value, generation) {
    // Keep the value mirrored until the background confirms the write, so a
    // popup that closes in between still commits it.
    const id = mirrorThreshold(editor, value, generation);
    editor.dirty = false;
    editor.editGeneration = null;
    const release = () => {
      // Compare ids, not values: the field may hold a newer edit by now.
      if (editor.mirror?.id === id) {
        mirrorThreshold(editor, null);
      }
    };
    editor.persist(value, {
      generation,
      draft: { session: draftSession, target: editor.getTarget(), id },
    }).then(release, release);
  }

  function readThresholdDraft(editor) {
    // Incomplete or ambiguous text, such as "-", "e" or "1,234" in English,
    // is no draft; "5," reads as 5 until the next digit.
    return parsePositiveThreshold(editor.control.input.value);
  }

  function handleThresholdInput(editor) {
    if (!editor.isActive()) {
      return;
    }

    if (!editor.dirty) {
      if (settingsGeneration === null) {
        // Without the import generation the background refuses this edit
        // (ADR-007). Say so at the first keystroke, so no typed value can be
        // lost quietly, for example when the popup closes.
        editor.showValue(editor.getCommittedValue());
        setStorageUiState("error", "unsaved");
        return;
      }
      editor.dirty = true;
      editor.editGeneration = settingsGeneration;
      // A saved status from an earlier commit does not describe this edit.
      beginFeedback();
      hideStatus();
    }

    const value = readThresholdDraft(editor);
    const committed = editor.getCommittedValue();
    editor.control.unit.textContent = getUnitScreensMsg(value ?? committed);
    fitThresholdControl(editor.control);
    syncThresholdContext();

    const draft = value !== null && value !== committed ? value : null;
    if (draft !== (editor.mirror?.value ?? null)) {
      mirrorThreshold(editor, draft, editor.editGeneration);
    }
  }

  function commitThresholdInput(editor) {
    if (!editor.isActive()) {
      return;
    }

    const committed = editor.getCommittedValue();
    if (!editor.dirty) {
      // An untouched field never writes, even if it shows an outdated value.
      if (editor.control.input.value !== formatThresholdNumber(committed)) {
        editor.showValue(committed);
      }
      return;
    }

    const value = readThresholdDraft(editor);
    if (value === null || value === committed) {
      // An empty, incomplete, or invalid draft never replaces the saved value.
      discardThresholdEdit(editor);
      return;
    }

    commitThresholdValue(editor, value, editor.editGeneration);
  }

  function stepThreshold(editor, delta) {
    if (!editor.isActive()) {
      return;
    }

    // Step from the draft being typed, or else from the saved value rather
    // than whatever an untouched field shows, and commit only the result.
    const committed = editor.getCommittedValue();
    const base = (editor.dirty ? readThresholdDraft(editor) : null) ?? committed;
    const generation = editor.dirty ? editor.editGeneration : settingsGeneration;
    const nextValue = adjustThresholdValue(base, delta);
    if (nextValue === committed) {
      discardThresholdEdit(editor);
      return;
    }

    commitThresholdValue(editor, nextValue, generation);
  }

  function handleThresholdKeydown(editor, event) {
    if (!editor.isActive()) {
      return;
    }

    if (event.key === "Enter") {
      commitThresholdInput(editor);
      return;
    }

    // The arrow keys step like the − and + buttons and commit at once.
    const delta = numericFieldStep(event);
    if (delta !== 0) {
      event.preventDefault();
      stepThreshold(editor, delta);
      return;
    }

    if (event.key === "Escape" && editor.dirty) {
      // Escape discards an edit first; without one, it closes the popup as usual.
      event.preventDefault();
      event.stopPropagation();
      discardThresholdEdit(editor);
    }
  }

  // Shows the latest settings in threshold controls nobody is editing. A field
  // with an edit in progress keeps it.
  function reconcileThresholdControls() {
    if (!globalThresholdEditor.dirty) {
      setGlobalThresholdValue(settingsState[KEYS.threshold]);
    }
    if (!siteThresholdEditor.dirty) {
      syncActiveSiteControls();
    }
  }

  // An import replaced the settings: every threshold edit begun before it is
  // dropped, including an open site-manager editor or removal confirmation.
  function applyImportedSettings(settings, generation) {
    if (feedbackOwner?.textSave) {
      beginFeedback();
    }
    if (statusIsTextSave) {
      hideStatus();
    }
    const focused = shadow.activeElement;
    const focusInManager = isSiteManagerOpen && siteManager.contains(focused);
    const closedRow = editingOverrideHost || pendingConfirmation?.hostname || "";
    const focusedRow = focused?.closest?.(".site-manager__item")?.dataset.hostname || "";
    settingsGeneration = generation;
    setEditingHost("");
    pendingConfirmation = null;
    // An open manager builds its list once, from the imported settings.
    applySettingsToUi(settings);
    if (focusInManager && !siteManager.contains(shadow.activeElement)) {
      // The focused row was rebuilt. Return to the same row: its Edit action
      // if an editor or confirmation closed, otherwise the control that had
      // focus. If the import removed that row, stay inside the open manager.
      const hostname = closedRow || focusedRow;
      const row = hostname ? findManagerRow(hostname) : null;
      const target = row
        ? managerRowControl(row, closedRow ? "edit-threshold" : focused.dataset.managerAction)
        : siteManagerList.querySelector(".site-manager__empty") || siteManagerCloseButton;
      target.focus();
    }
  }

  function saveText() {
    if (statusIsTextSave) {
      hideStatus();
    }
    return persistSettingsPatch({ [KEYS.text]: syncPreviewText() }, msg("statusAutoSaved"), {
      textEdit: true,
    });
  }

  // ArrowUp and ArrowDown, without modifiers and outside text composition.
  // With Shift, Ctrl, Alt or Meta they keep their text editing meaning, such
  // as extending the selection.
  function numericFieldStep(event) {
    if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) {
      return 0;
    }
    if (event.key === "ArrowUp") {
      return THRESHOLD_STEP;
    }
    return event.key === "ArrowDown" ? -THRESHOLD_STEP : 0;
  }

  function adjustThresholdValue(currentValue, delta) {
    // Add the displayed decimal values exactly, including scientific notation.
    // Convert back to Number only once so a half-screen step adds no binary noise.
    const parts = [currentValue, delta].map(thresholdDecimalParts);
    const exponent = Math.min(...parts.map((part) => part.exponent));
    const sum = parts.reduce((total, part) => (
      total + part.coefficient * 10n ** BigInt(part.exponent - exponent)
    ), 0n);
    const next = Number(`${sum}e${exponent}`);
    return Number.isFinite(next) && next > 0 ? next : currentValue;
  }

  function syncOverrideVisibility() {
    siteOverridePanel.hidden = !activeHostname || !overrideSwitch.input.checked;
    if (!siteOverridePanel.hidden) {
      fitThresholdControl(siteThresholdControl);
    }
    syncThresholdContext();
  }

  function syncActiveSiteControls({ preserveFocusedThreshold = false } = {}) {
    if (!activeHostname) {
      siteSwitch.input.checked = false;
      overrideSwitch.input.checked = false;
      setSiteThresholdValue(currentThreshold, { syncInput: !preserveFocusedThreshold });
      syncOverrideVisibility();
      return;
    }

    siteSwitch.input.checked = !settingsState[KEYS.disabledDomains].includes(activeHostname);
    const siteThreshold = settingsState[KEYS.siteOverrides][activeHostname];
    const hasOverride = typeof siteThreshold === "number";
    overrideSwitch.input.checked = hasOverride;
    setSiteThresholdValue(hasOverride ? siteThreshold : currentThreshold, {
      syncInput: !preserveFocusedThreshold,
    });
    syncOverrideVisibility();
  }

  // ── Saved-site manager ────────────────────────────────────────────────────
  // The list exists only while the manager is open. Opening builds it from the
  // popup's current settings, closing removes it, and every rendering function
  // below returns at once while it is closed, so changing other settings never
  // builds or rebuilds hidden rows. While it is open, opening an editor or a
  // confirmation, or changing one site, rebuilds only the rows involved; a
  // global threshold change rewrites the summaries that follow it; settings
  // loaded or imported as a whole rebuild the list once.
  function syncSiteManagerVisibility() {
    siteManager.hidden = !isSiteManagerOpen;
    manageButton.setAttribute("aria-expanded", String(isSiteManagerOpen));
  }

  function closeSiteManager({ restoreFocus = true } = {}) {
    isSiteManagerOpen = false;
    setEditingHost("");
    pendingConfirmation = null;
    // The rows go with their listeners; the next opening builds them anew.
    siteManagerList.replaceChildren();
    observeManagerEditor(null);
    syncSiteManagerVisibility();
    if (restoreFocus) {
      manageButton.focus();
    }
  }

  // The row of a site or, without one, the first row after it in hostname
  // order: where that site's row belongs. Null at the end of the list.
  function managerRowAt(hostname) {
    for (const row of siteManagerList.children) {
      // The empty state has no hostname and never matches.
      if (row.dataset.hostname >= hostname) {
        return row;
      }
    }
    return null;
  }

  function findManagerRow(hostname) {
    const row = managerRowAt(hostname);
    return row?.dataset.hostname === hostname ? row : null;
  }

  function managerRowControl(row, action) {
    return (action && row.querySelector(`[data-manager-action="${action}"]`))
      || row.querySelector("button, input");
  }

  // Focuses a control of a site's row. If the row has left the list, focus
  // moves to the row that took its place, or else the last row, or else the
  // empty state.
  function focusManagerRow({ hostname, action }) {
    const row = managerRowAt(hostname);
    if (row?.dataset.hostname === hostname) {
      managerRowControl(row, action).focus();
      return;
    }

    const rows = siteManagerList.querySelectorAll(".site-manager__item");
    const neighbor = row || rows[rows.length - 1];
    (neighbor ? managerRowControl(neighbor) : siteManagerList.querySelector(".site-manager__empty"))
      ?.focus();
  }

  function createManagerAction(label, hostname, action, onClick, {
    className = "site-manager__action",
    ariaLabel = `${label}: ${hostname}`,
  } = {}) {
    const button = el("button", className, {
      type: "button",
      "data-manager-action": action,
      "aria-label": ariaLabel,
    });
    button.textContent = label;
    button.addEventListener("click", onClick);
    return button;
  }

  function setEditingHost(hostname) {
    editingOverrideHost = hostname;
    editingDraft = null;
    editingGeneration = hostname ? settingsGeneration : null;
  }

  // At most one row shows an editor or a removal confirmation, so opening or
  // closing one rebuilds that row and the row that showed one before.
  function setManagerRowMode(hostname, mode, focusRequest) {
    const previous = editingOverrideHost || pendingConfirmation?.hostname || "";
    setEditingHost(mode === "edit" ? hostname : "");
    // A confirmation opened before an import cannot remove what it brought.
    pendingConfirmation = mode === "confirm"
      ? { hostname, generation: settingsGeneration }
      : null;
    renderManagerRows([previous, hostname], focusRequest);
  }

  function managerThresholdSummary(hasOverride, threshold) {
    return msg(
      hasOverride ? "siteManagerOverrideThreshold" : "siteManagerGlobalThreshold",
      `${formatThresholdNumber(threshold)} ${getUnitScreensMsg(threshold)}`
    );
  }

  // What each rendered row shows apart from its threshold: the site's state,
  // whether its threshold is custom, and an open editor or confirmation.
  const managerRowLayouts = new WeakMap();

  function managerRowLayout({ hostname, enabled, hasOverride }) {
    const mode = editingOverrideHost === hostname
      ? "edit"
      : pendingConfirmation?.hostname === hostname ? "confirm" : "";
    return `${enabled}|${hasOverride}|${mode}`;
  }

  // Writes a new threshold into a row without rebuilding it: its summary and,
  // while an editor in it is untouched, the value the editor starts from.
  function syncManagerRowThreshold(row, { hostname, hasOverride, threshold }, summary = null) {
    const line = row.querySelector(".site-manager__threshold");
    const text = summary ?? managerThresholdSummary(hasOverride, threshold);
    if (line.textContent !== text) {
      line.textContent = text;
    }
    const editorInput = hostname === editingOverrideHost && editingDraft === null
      ? row.querySelector("[data-manager-action='override-input']")
      : null;
    if (editorInput && editorInput.value !== formatThresholdNumber(threshold)) {
      editorInput.value = formatThresholdNumber(threshold);
      fitManagerInput(editorInput);
    }
  }

  function createManagerEmptyState() {
    const empty = el("div", "site-manager__empty", {
      role: "status",
      tabindex: "-1",
    });
    empty.textContent = msg("siteManagerEmpty");
    return empty;
  }

  function createManagerRow(entry) {
    const { hostname, enabled, hasOverride, threshold } = entry;
    const isEditing = editingOverrideHost === hostname;
    const isConfirming = pendingConfirmation?.hostname === hostname;
    const item = el("article", "site-manager__item", { "data-hostname": hostname });
    managerRowLayouts.set(item, managerRowLayout(entry));

    // Domain and state lead; the threshold and its edit action follow.
    const hostRow = el("div", "site-manager__row");
    const hostLine = el("div", "site-manager__host");
    hostLine.textContent = hostname;
    const toggle = el("div", "site-manager__toggle");
    const stateLine = el("span", "site-manager__state", {
      "data-enabled": String(enabled),
      "aria-hidden": "true",
    });
    stateLine.textContent = msg(enabled ? "siteManagerEnabled" : "siteManagerDisabled");
    const enabledSwitch = createSwitch(`managerEnabled-${hostname}`, msg("enabledOnHost", hostname));
    enabledSwitch.input.checked = enabled;
    enabledSwitch.input.dataset.managerAction = "toggle-enabled";
    enabledSwitch.input.addEventListener("change", () => {
      const nextEnabled = enabledSwitch.input.checked;
      // Focus stays on the switch. An enabled site with nothing else saved
      // leaves the list, and focus moves to the next row.
      persistSiteSettingsIntent(
        { hostname, enabled: nextEnabled },
        msg(nextEnabled ? "statusEnabledOnHost" : "statusDisabledOnHost", hostname),
        { hostname, action: "toggle-enabled" }
      );
    });
    toggle.append(stateLine, enabledSwitch.wrap);
    hostRow.append(hostLine, toggle);

    const thresholdRow = el("div", "site-manager__row");
    const thresholdLine = el("span", "site-manager__threshold");
    thresholdLine.textContent = managerThresholdSummary(hasOverride, threshold);
    thresholdRow.appendChild(thresholdLine);
    if (!isEditing && !isConfirming) {
      thresholdRow.appendChild(createManagerAction(
        msg("siteManagerEdit"),
        hostname,
        "edit-threshold",
        () => setManagerRowMode(hostname, "edit", { hostname, action: "override-input" }),
        { className: "quiet-button", ariaLabel: msg("siteManagerEditLabel", hostname) }
      ));
    }
    item.append(hostRow, thresholdRow);

    if (isEditing) {
      const editor = el("form", "site-manager__editor");
      const inputId = `managerOverride-${hostname}`;
      const editorLabel = el("label", "site-manager__editor-label", { for: inputId });
      editorLabel.textContent = msg("siteManagerOverrideInput", hostname);
      const editorInput = el("input", "site-manager__editor-input", createNumericFieldAttributes({
        id: inputId,
        value: editingDraft ?? formatThresholdNumber(threshold),
        "data-manager-action": "override-input",
      }));
      // The draft's complete text, while the field shows only its start.
      const editorFullValue = el("p", "site-manager__full-value", { "aria-hidden": "true" });
      editorFullValue.hidden = true;
      const editorMeasure = createMeasure("site-manager__measure");
      editorInput.addEventListener("input", () => {
        editingDraft = editorInput.value;
        fitManagerInput(editorInput);
      });
      // The arrow keys step the draft like the popup's − and +; only Save writes it.
      editorInput.addEventListener("keydown", (event) => {
        const delta = numericFieldStep(event);
        if (delta === 0) {
          return;
        }
        event.preventDefault();
        const base = parsePositiveThreshold(editorInput.value) ?? threshold;
        editorInput.value = formatThresholdNumber(adjustThresholdValue(base, delta));
        editingDraft = editorInput.value;
        fitManagerInput(editorInput);
      });
      editorInput.addEventListener("blur", () => {
        editorInput.scrollLeft = 0;
      });
      const editorActions = el("div", "site-manager__editor-actions");
      const saveButton = createManagerAction(
        msg("siteManagerSaveOverride"),
        hostname,
        "save-override",
        () => undefined,
        { className: "site-manager__action site-manager__action--primary" }
      );
      saveButton.type = "submit";
      const cancelButton = createManagerAction(
        msg("siteManagerCancel"),
        hostname,
        "cancel-edit",
        () => setManagerRowMode(hostname, null, { hostname, action: "edit-threshold" })
      );
      editorActions.append(saveButton, cancelButton);

      if (hasOverride) {
        // Only the threshold changes; the site's enabled state stays as it is.
        editorActions.appendChild(createManagerAction(
          msg("siteManagerUseGlobal"),
          hostname,
          "use-global",
          () => {
            const generation = editingGeneration;
            setEditingHost("");
            // A disabled site keeps its row and focus returns to Edit; an
            // enabled one leaves the list and focus moves to the next row.
            persistSiteSettingsIntent(
              { hostname, override: null },
              msg("statusOverrideDisabled", hostname),
              { hostname, action: "edit-threshold" },
              { generation }
            );
          },
          { className: "quiet-button" }
        ));
      }

      editor.append(editorLabel, editorInput, editorFullValue, editorActions, editorMeasure.parentElement);
      editor.addEventListener("submit", (event) => {
        event.preventDefault();
        const value = parsePositiveThreshold(editorInput.value);
        if (value === null) {
          editorInput.setAttribute("aria-invalid", "true");
          editorInput.focus();
          return;
        }

        const generation = editingGeneration;
        setEditingHost("");
        persistSiteSettingsIntent(
          { hostname, override: value },
          msg("statusOverrideEnabled", hostname),
          { hostname, action: "edit-threshold" },
          // An editor opened before an import cannot save over it.
          { generation }
        );
      });
      item.appendChild(editor);
    } else if (isConfirming) {
      const confirmation = el("div", "site-manager__confirmation", {
        role: "group",
        "aria-label": msg("siteManagerConfirmRemove", hostname),
      });
      const confirmationText = el("span", "site-manager__confirmation-text");
      confirmationText.textContent = msg("siteManagerConfirmRemove", hostname);
      const confirmationActions = el("div", "site-manager__editor-actions");
      const confirmButton = createManagerAction(
        msg("siteManagerConfirmAction"),
        hostname,
        "confirm",
        () => {
          const generation = pendingConfirmation?.generation ?? settingsGeneration;
          pendingConfirmation = null;
          // The row leaves the list; focus moves to the next row.
          persistSiteSettingsIntent(
            { hostname, remove: true },
            msg("statusSiteSettingsRemoved", hostname),
            { hostname, action: "remove-site" },
            { generation }
          );
        },
        { className: "site-manager__action site-manager__action--danger" }
      );
      const cancelButton = createManagerAction(
        msg("siteManagerCancel"),
        hostname,
        "cancel-confirm",
        () => setManagerRowMode(hostname, null, { hostname, action: "remove-site" })
      );
      confirmationActions.append(confirmButton, cancelButton);
      confirmation.append(confirmationText, confirmationActions);
      item.appendChild(confirmation);
    } else {
      item.appendChild(createManagerAction(
        msg("siteManagerRemoveSite"),
        hostname,
        "remove-site",
        () => setManagerRowMode(hostname, "confirm", { hostname, action: "confirm" }),
        { className: "quiet-button quiet-button--danger site-manager__remove" }
      ));
    }

    return item;
  }

  // Builds the whole list, for an opening or for settings replaced as a whole.
  function renderSiteManager() {
    if (!isSiteManagerOpen) {
      return;
    }

    const entries = getManagedSiteEntries(settingsState, { defaultText: DEFAULTS.text });
    // A row can disappear while open (enabled with nothing else saved, or changed
    // elsewhere); its editor or confirmation must not keep claiming Escape and focus.
    const hostnames = new Set(entries.map((entry) => entry.hostname));
    if (editingOverrideHost && !hostnames.has(editingOverrideHost)) {
      setEditingHost("");
    }
    if (pendingConfirmation && !hostnames.has(pendingConfirmation.hostname)) {
      pendingConfirmation = null;
    }

    const rows = document.createDocumentFragment();
    entries.forEach((entry) => rows.appendChild(createManagerRow(entry)));
    if (entries.length === 0) {
      rows.appendChild(createManagerEmptyState());
    }
    siteManagerList.replaceChildren(rows);
    fitOpenManagerEditor();
  }

  // An editor is built detached; it is sized once it is in the list, and
  // again whenever its width changes, like the threshold controls.
  function fitOpenManagerEditor() {
    const input = siteManagerList.querySelector(".site-manager__editor-input");
    observeManagerEditor(input);
    if (input) {
      fitManagerInput(input);
    }
  }

  // Watches the one editor in the list, and nothing once it is gone, so a
  // rebuilt row or a closed manager is never kept alive. The fit runs outside
  // the observer callback, and only for a changed width.
  let observedManagerEditor = null;
  const managerEditorResizeObserver = typeof ResizeObserver === "function"
    ? new ResizeObserver(() => {
      const input = observedManagerEditor;
      if (input && fittedEditorWidths.get(input) !== input.getBoundingClientRect().width) {
        requestAnimationFrame(() => {
          if (input === observedManagerEditor) {
            fitManagerInput(input);
          }
        });
      }
    })
    : null;

  function observeManagerEditor(input) {
    if (input === observedManagerEditor) {
      return;
    }
    if (observedManagerEditor) {
      managerEditorResizeObserver?.unobserve(observedManagerEditor);
    }
    observedManagerEditor = input;
    if (input) {
      managerEditorResizeObserver?.observe(input);
    }
  }

  // Rebuilds the rows of the given sites in place. A row whose layout is
  // unchanged only takes its new threshold, so its controls stay: a click that
  // commits the current site's threshold draft on the way still reaches them.
  // A site that became saved gets a row at its place in hostname order; one
  // that no longer is loses its row, editor, and confirmation. Other rows, and
  // the list's scroll position, stay as they are.
  function renderManagerRows(hostnames, focusRequest = null) {
    if (!isSiteManagerOpen) {
      return;
    }

    new Set(hostnames).forEach((hostname) => {
      if (!hostname) {
        return;
      }

      const entry = getManagedSiteEntry(settingsState, hostname);
      const place = managerRowAt(hostname);
      const row = place?.dataset.hostname === hostname ? place : null;
      if (row && entry && managerRowLayouts.get(row) === managerRowLayout(entry)) {
        syncManagerRowThreshold(row, entry);
        return;
      }
      if (entry) {
        const nextRow = createManagerRow(entry);
        if (row) {
          row.replaceWith(nextRow);
        } else {
          siteManagerList.insertBefore(nextRow, place);
        }
        return;
      }

      row?.remove();
      if (editingOverrideHost === hostname) {
        setEditingHost("");
      }
      if (pendingConfirmation?.hostname === hostname) {
        pendingConfirmation = null;
      }
    });

    const empty = siteManagerList.querySelector(".site-manager__empty");
    const hasRows = siteManagerList.querySelector(".site-manager__item") !== null;
    if (hasRows) {
      empty?.remove();
    } else if (!empty) {
      siteManagerList.appendChild(createManagerEmptyState());
    }
    fitOpenManagerEditor();

    if (focusRequest) {
      focusManagerRow(focusRequest);
    }
  }

  // Rows without a custom threshold show the global one. Its change takes
  // their new threshold in place; no row is rebuilt.
  function syncManagerGlobalThreshold() {
    if (!isSiteManagerOpen) {
      return;
    }

    const siteOverrides = settingsState[KEYS.siteOverrides];
    const threshold = settingsState[KEYS.threshold];
    const summary = managerThresholdSummary(false, threshold);
    siteManagerList.querySelectorAll(".site-manager__item").forEach((row) => {
      const { hostname } = row.dataset;
      if (!Object.prototype.hasOwnProperty.call(siteOverrides, hostname)) {
        syncManagerRowThreshold(row, { hostname, hasOverride: false, threshold }, summary);
      }
    });
  }

  function clearImportError() {
    importError.hidden = true;
    importError.textContent = "";
  }

  function showImportPageOpenError() {
    importError.textContent = msg("settingsImportPageOpenError");
    importError.hidden = false;
    importError.focus();
  }

  exportButton.addEventListener("click", async () => {
    if (exportButton.disabled) {
      return;
    }

    const owner = beginFeedback();
    exportButton.disabled = true;
    exportButton.setAttribute("aria-busy", "true");
    try {
      const revision = uiWriteRevision;
      const response = await sendSettingsMessage({ type: MESSAGE_TYPES.get });
      if (!response.ok) {
        throw new Error(response.error || "SETTINGS_EXPORT_SOURCE_UNAVAILABLE");
      }

      // A read overtaken by an import or by this popup's own write does not
      // replace what the popup shows; the file still holds what was read.
      if (response.current && revision === uiWriteRevision) {
        rememberResponseSettings(response);
      }
      const { envelope, text } = serializeSettingsExport(response.settings, {
        defaultText: DEFAULTS.text,
      });
      const blob = new Blob([text], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `surfaced-settings-${envelope.exportedAt.slice(0, 10)}.json`;
      link.hidden = true;
      shadow.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 0);
      showStatus(msg("settingsExportSuccess"), owner);
    } catch (error) {
      showStatus(msg(
        error?.code === "EXPORT_FILE_TOO_LARGE"
          ? "settingsExportErrorTooLarge"
          : "settingsExportError"
      ), owner);
    } finally {
      exportButton.disabled = false;
      exportButton.removeAttribute("aria-busy");
    }
  });

  importButton.addEventListener("click", async () => {
    beginFeedback();
    clearImportError();
    try {
      await openSettingsImportPage({
        mode: config.importPageMode,
      });
    } catch (error) {
      showImportPageOpenError();
    }
  });

  permissionActionButton.addEventListener("click", async () => {
    const revision = ++permissionRequestRevision;
    const restoreActionFocus = shadow.activeElement === permissionActionButton;
    syncPermissionUi("requesting");

    const result = await requestHostAccess(browser.permissions);
    if (revision !== permissionRequestRevision) {
      return;
    }

    syncPermissionUi(result.health.state, result.outcome);
    if (restoreActionFocus) {
      if (result.outcome === REQUEST_OUTCOMES.restored) {
        permissionDescription.focus();
      } else {
        permissionActionButton.focus();
      }
    }
  });

  function focusVisibleSessionAction() {
    (sessionSection.hidden ? pauseActionButton : sessionActionButton).focus();
  }

  async function toggleSessionPause(trigger) {
    if (sessionUiPhase === "loading") {
      return;
    }

    const restoreActionFocus = shadow.activeElement === trigger;

    if (sessionUiPhase === "error") {
      await loadSessionState();
      if (restoreActionFocus) {
        focusVisibleSessionAction();
      }
      return;
    }

    const nextPaused = !isSessionPaused;
    const revision = ++sessionRequestRevision;
    syncSessionUi("loading", isSessionPaused, { preserveActionFocus: restoreActionFocus });

    try {
      const response = await sendSessionMessage({
        type: SESSION_MESSAGE_TYPES.set,
        paused: nextPaused,
      });

      if (revision !== sessionRequestRevision) {
        return;
      }

      syncSessionUi("ready", confirmedSessionState(response, "SESSION_STATE_UPDATE_FAILED").paused);
      if (restoreActionFocus) {
        focusVisibleSessionAction();
      }
    } catch (error) {
      if (revision === sessionRequestRevision) {
        syncSessionUi("error", isSessionPaused);
        if (restoreActionFocus) {
          focusVisibleSessionAction();
        }
      }
    }
  }

  sessionActionButton.addEventListener("click", () => toggleSessionPause(sessionActionButton));
  pauseActionButton.addEventListener("click", () => toggleSessionPause(pauseActionButton));

  globalSwitch.input.addEventListener("change", () => {
    syncGlobalState();
    persistSettingsPatch(
      { [KEYS.enabled]: globalSwitch.input.checked },
      globalSwitch.input.checked ? msg("statusEnabled") : msg("statusDisabled")
    );
  });

  // ── Leaving a threshold field with a pointer ──────────────────────────────
  // Pressing a control elsewhere moves focus out of a threshold field, and
  // leaving a dirty field commits it. The commit refits the field to the value
  // it then shows, often shorter, and rewrites saved site summaries, so the
  // popup reflowed under a pointer that was still down. The release then
  // missed the pressed control and its click was lost. While a pointer is
  // down, leaving a field therefore commits when the press ends. A release is
  // hit-tested before its listeners run, so its click still reaches the
  // pressed control, and the commit still runs before that click acts. A
  // focus change from the keyboard commits at once.
  const commitsAfterPress = new Set();

  function leaveThresholdField(editor) {
    if (pointerPressed) {
      commitsAfterPress.add(editor);
      return;
    }
    commitThresholdInput(editor);
  }

  function endPointerPress() {
    pointerPressed = false;
    const editors = [...commitsAfterPress];
    commitsAfterPress.clear();
    editors.forEach((editor) => {
      // A field focused again in the meantime goes on with its edit.
      if (shadow.activeElement !== editor.control.input) {
        commitThresholdInput(editor);
      }
    });
  }

  // Focus moves as a press begins, with a mouse or as a tap's mousedown.
  window.addEventListener("mousedown", () => {
    pointerPressed = true;
  }, true);
  // A press ends with its release, or without one if it turns into a drag or
  // a context menu, a key is pressed, or the popup loses focus.
  ["mouseup", "dragstart", "contextmenu", "keydown"].forEach((type) => {
    window.addEventListener(type, endPointerPress, true);
  });
  window.addEventListener("blur", endPointerPress);

  // A footer height change can scroll the pressed control out from under
  // the pointer. Freeze transitions and keep visible and spoken updates
  // together until release or cancellation.
  function endStatusPress() {
    if (!statusPress) {
      return;
    }
    statusPress.animations.forEach((animation) => {
      if (animation.playState === "paused") animation.play();
    });
    statusPress = null;
    const next = statusAfterPress;
    statusAfterPress = null;
    if (next && next.owner === feedbackOwner) {
      showStatus(next.message, next.owner);
    } else if (statusDismissalPending) {
      hideStatus();
    }
  }

  window.addEventListener("pointerdown", (event) => {
    if (event.isPrimary && event.button === 0) {
      const animations = statusPress?.animations
        ?? statusEl.getAnimations().filter((animation) => animation.playState === "running");
      animations.forEach((animation) => {
        const time = animation.currentTime;
        animation.pause();
        // A pending pause can otherwise take effect at the next frame.
        animation.currentTime = time;
      });
      statusPress = { id: event.pointerId, animations };
    }
  }, true);
  window.addEventListener("pointerup", (event) => {
    const press = statusPress;
    if (press?.id === event.pointerId) {
      // Apply after the native release and click, before the next paint.
      requestAnimationFrame(() => {
        if (statusPress === press) {
          endStatusPress();
        }
      });
    }
  }, true);
  window.addEventListener("pointercancel", (event) => {
    if (statusPress?.id === event.pointerId) {
      endStatusPress();
    }
  }, true);
  ["dragstart", "contextmenu"].forEach((type) => {
    window.addEventListener(type, endStatusPress, true);
  });
  window.addEventListener("blur", endStatusPress);

  thresholdEditors.forEach((editor) => {
    const { input, decrementButton, incrementButton } = editor.control;
    input.addEventListener("input", () => handleThresholdInput(editor));
    // Enter and leaving a changed field fire change; blur also restores an
    // invalid draft. A repeated commit of the same value is a no-op.
    input.addEventListener("change", () => leaveThresholdField(editor));
    input.addEventListener("blur", () => {
      leaveThresholdField(editor);
      // A value longer than the field shows its start again, with the ellipsis.
      input.scrollLeft = 0;
    });
    input.addEventListener("keydown", (event) => handleThresholdKeydown(editor, event));

    [decrementButton, incrementButton].forEach((button) => {
      button.addEventListener("mousedown", (event) => {
        // Keep focus in the field, so its blur does not commit the typed value
        // before the stepper commits the stepped one.
        if (shadow.activeElement === input) {
          event.preventDefault();
        }
      });
    });
    decrementButton.addEventListener("click", () => stepThreshold(editor, -THRESHOLD_STEP));
    incrementButton.addEventListener("click", () => stepThreshold(editor, THRESHOLD_STEP));
  });

  thresholdHelpButton.addEventListener("click", () => {
    thresholdHelper.hidden = !thresholdHelper.hidden;
    syncThresholdHelpVisibility();
  });

  textInput.addEventListener("input", saveText);

  textInput.addEventListener("blur", () => {
    if (textInput.value !== settingsState[KEYS.text]) {
      textInput.value = settingsState[KEYS.text];
    }
    syncPreviewText();
  });

  textResetButton.addEventListener("click", () => {
    textInput.value = DEFAULTS.text;
    textInput.focus();
    saveText();
  });

  siteSwitch.input.addEventListener("change", () => {
    if (!activeHostname) {
      return;
    }

    persistSiteSettingsIntent(
      { hostname: activeHostname, enabled: siteSwitch.input.checked },
      siteSwitch.input.checked
        ? msg("statusEnabledOnHost", activeHostname)
        : msg("statusDisabledOnHost", activeHostname)
    );
  });

  overrideSwitch.input.addEventListener("change", () => {
    if (!activeHostname) {
      return;
    }

    const statusMessage = overrideSwitch.input.checked
      ? msg("statusOverrideEnabled", activeHostname)
      : msg("statusOverrideDisabled", activeHostname);

    // Turning the custom value on starts from the global threshold; turning it
    // off returns to it. Either way, the site edit and its drafts end here.
    const draftId = endThresholdEdit(siteThresholdEditor);
    setSiteThresholdValue(currentThreshold);
    syncOverrideVisibility();
    persistSiteSettingsIntent(
      {
        hostname: activeHostname,
        override: overrideSwitch.input.checked ? currentThreshold : null,
      },
      statusMessage,
      null,
      {
        // Turning it on writes the global threshold this popup shows, so a
        // popup that missed an import must not write its outdated value.
        generation: settingsGeneration,
        draft: { session: draftSession, target: siteThresholdEditor.getTarget(), id: draftId },
      }
    );
  });

  manageButton.addEventListener("click", () => {
    if (isSiteManagerOpen) {
      closeSiteManager();
      return;
    }

    isSiteManagerOpen = true;
    setEditingHost("");
    pendingConfirmation = null;
    syncSiteManagerVisibility();
    renderSiteManager();
    siteManagerCloseButton.focus();
  });

  siteManagerCloseButton.addEventListener("click", () => closeSiteManager());

  siteManager.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") {
      return;
    }

    event.preventDefault();
    if (editingOverrideHost) {
      const hostname = editingOverrideHost;
      setManagerRowMode(hostname, null, { hostname, action: "edit-threshold" });
      return;
    }

    if (pendingConfirmation) {
      const { hostname } = pendingConfirmation;
      setManagerRowMode(hostname, null, { hostname, action: "remove-site" });
      return;
    }

    closeSiteManager();
  });

  function applySettingsToUi(settings) {
    // Authoritative settings replace any threshold edit in progress.
    thresholdEditors.forEach(endThresholdEdit);
    settingsState = normalizeSettings(settings, { defaultText: DEFAULTS.text });
    const threshold = settingsState[KEYS.threshold];
    setGlobalThresholdValue(threshold);
    if (textInput.value !== settingsState[KEYS.text]) {
      textInput.value = settingsState[KEYS.text];
    }
    syncPreviewText();
    globalSwitch.input.checked = settingsState[KEYS.enabled];
    syncGlobalState();

    syncSiteAvailability();
    syncActiveSiteControls();
    // Builds the list only if the manager is open.
    renderSiteManager();
    syncSiteManagerVisibility();
  }

  async function loadSettings({ retry = false } = {}) {
    const response = await sendSettingsMessage({
      type: MESSAGE_TYPES.get,
      retry,
    });

    if (!response.current) {
      // An import broadcast already showed newer settings while this read was
      // on its way; the import also shows that storage works.
      setStorageUiState("ready");
      return true;
    }

    if (!response.ok) {
      rememberResponseSettings(response);
      if (response.settings) {
        applySettingsToUi(response.settings);
      }
      setStorageUiState("error", response.phase || "read");
      return false;
    }

    applySettingsToUi(response.settings);
    setStorageUiState("ready");
    return true;
  }

  storageRetryButton.addEventListener("click", async () => {
    const owner = beginFeedback();
    const retryPhase = storageErrorPhase || "read";
    const restoreRetryFocus = shadow.activeElement === storageRetryButton;
    const settle = (phase = null) => {
      setStorageUiState(phase ? "error" : "ready", phase);
      if (restoreRetryFocus) {
        // The button was hidden while loading; a failure keeps the user on it.
        (phase ? storageRetryButton : globalSwitch.input).focus();
      }
    };
    uiWriteRevision += 1;
    setStorageUiState("loading");

    try {
      // Only a failed write of an accepted change is written again. Otherwise
      // the popup reads the settings, and a read never reports a save.
      const response = retryPhase === "write"
        ? await sendSettingsMessage({ type: MESSAGE_TYPES.retry, phase: "write" })
        : await sendSettingsMessage({ type: MESSAGE_TYPES.get, retry: true });

      if (!response.current) {
        // An older reply means a newer import is already shown, which proves
        // storage works. A reply of unknown generation cannot replace the
        // settings shown, so it only ends a write retry it confirms.
        settle(response.older || (response.ok && retryPhase === "write")
          ? null
          : response.ok ? retryPhase : failedResponsePhase(response));
        return;
      }

      if (!response.ok) {
        rememberResponseSettings(response);
        settle(failedResponsePhase(response));
        return;
      }

      applySettingsToUi(response.settings);
      settle();
      if (retryPhase === "write") {
        showStatus(msg("statusAutoSaved"), owner);
      }
    } catch (error) {
      settle(retryPhase);
    }
  });

  async function init() {
    setStorageUiState("loading");
    const sessionStatePromise = loadSessionState();
    const permissionHealthPromise = loadPermissionHealth();

    try {
      await resolveActiveTabContext();
    } catch (error) {
      activeHostname = "";
    }

    try {
      await loadSettings();
    } catch (error) {
      setStorageUiState("error", "read");
      console.error("Failed to initialize popup settings", error);
    }

    await Promise.allSettled([sessionStatePromise, permissionHealthPromise]);
  }

  syncPreviewText();
  syncThresholdHelpVisibility();
  setGlobalThresholdValue(DEFAULTS.threshold);
  setSiteThresholdValue(DEFAULTS.threshold);
  syncOverrideVisibility();
  syncSessionUi("loading");
  syncPermissionUi("loading");

  init().catch((error) => {
    console.error("Failed to initialize popup", error);
  });
}
