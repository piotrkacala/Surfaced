(function initializeSurfacedSettings(root, factory) {
  const api = factory();

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }

  root.SurfacedSettings = api;
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  "use strict";

  const SCHEMA_VERSION = 1;
  const DEFAULT_THRESHOLD = 7;
  const SETTINGS_EXPORT_FORMAT = "surfaced-settings";
  const SETTINGS_EXPORT_FORMAT_VERSION = 1;
  const SETTINGS_IMPORT_MAX_BYTES = 256 * 1024;

  const KEYS = Object.freeze({
    threshold: "scrollNotifierThreshold",
    text: "scrollNotifierText",
    enabled: "scrollNotifierEnabled",
    disabledDomains: "scrollNotifierDisabledDomains",
    siteOverrides: "scrollNotifierSiteOverrides",
  });

  const STORAGE_KEYS = Object.freeze(Object.values(KEYS));

  const MESSAGE_TYPES = Object.freeze({
    get: "SURFACED_SETTINGS_GET",
    update: "SURFACED_SETTINGS_UPDATE",
    updateSite: "SURFACED_SETTINGS_UPDATE_SITE",
    replace: "SURFACED_SETTINGS_REPLACE",
    retry: "SURFACED_SETTINGS_RETRY",
  });

  // A popup mirrors an uncommitted or unconfirmed threshold over this port, so
  // the background can commit it if the popup closes. See ADR-007.
  const THRESHOLD_DRAFT_PORT = "surfaced-threshold-draft";

  const THRESHOLD_DRAFT_MESSAGE_TYPES = Object.freeze({
    ready: "ready",
    draft: "draft",
  });

  // Broadcast to extension pages after an import replaced the settings.
  const SETTINGS_REPLACED_MESSAGE = "SURFACED_SETTINGS_REPLACED";

  // Session-only counter of completed imports. It survives a service worker
  // restart but not a browser restart, and is not a persistent setting.
  const SETTINGS_GENERATION_KEY = "scrollNotifierSettingsGeneration";

  function isPlainObject(value) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return false;
    }

    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
  }

  const thresholdNumberSymbols = new Map();

  // The decimal and grouping symbols a locale writes numbers with.
  function numberSymbols(locale) {
    const key = String(locale || "");
    if (!thresholdNumberSymbols.has(key)) {
      let decimal = ".";
      let group = "";
      try {
        const parts = new Intl.NumberFormat(locale || undefined).formatToParts(1234567.5);
        decimal = parts.find((part) => part.type === "decimal")?.value || ".";
        group = parts.find((part) => part.type === "group")?.value || "";
      } catch (error) {
        // An unknown locale reads and writes numbers the canonical way.
      }
      thresholdNumberSymbols.set(key, { decimal, group });
    }
    return thresholdNumberSymbols.get(key);
  }

  // A typed or pasted threshold as a number, or null. The text is digits with
  // at most one decimal separator and an optional exponent: "5,5", "0.004",
  // "1e-7", "1,5e3". It has no sign but "+", no grouping and no inner spaces.
  // "." and "," both separate decimals, as does the locale's own symbol,
  // except where the locale groups thousands with that character and the text
  // reads as such a group: in English "1,234" is refused rather than taken as
  // 1.234 or 1234, while "5,5" and "0,004" are unambiguous. Only finite
  // positive values are thresholds (ADR-003).
  function parseThresholdInput(value, locale) {
    const { decimal, group } = numberSymbols(locale);
    let text = String(value ?? "").trim();
    if (decimal !== "." && decimal !== ",") {
      text = text.split(decimal).join(".");
    }

    const match = /^\+?(\d*)(?:([.,])(\d*))?(?:[eE]([+-]?\d+))?$/.exec(text);
    if (!match) {
      return null;
    }

    const [, whole, separator, fraction = "", exponent = "0"] = match;
    if (!whole && !fraction) {
      return null;
    }
    if (separator === group && /[1-9]/.test(whole) && fraction.length === 3) {
      return null;
    }

    const parsed = Number(`${whole || "0"}.${fraction || "0"}e${exponent}`);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }

  function normalizeThreshold(value, fallback = DEFAULT_THRESHOLD) {
    return typeof value === "number" && Number.isFinite(value) && value > 0
      ? value
      : fallback;
  }

  // The shortest text that reads back as exactly this number, with the
  // locale's decimal symbol and without grouping. Scientific notation stays
  // where the number needs it ("1e-7", "1e+21"), so nothing is rounded.
  // parseThresholdInput reads every result back to the same number.
  function formatThresholdForDisplay(value, locale) {
    const exact = String(value);
    const { decimal } = numberSymbols(locale);
    return decimal === "." ? exact : exact.replace(".", decimal);
  }

  // A threshold's shortest round-trip decimal form as an exact integer
  // coefficient and a power of ten, including scientific notation. Sums and
  // multiples of these parts add no binary noise (0.1 × 3 is 0.3) and cannot
  // overflow to Infinity.
  function thresholdDecimalParts(value) {
    const [mantissa, exponent = "0"] = String(value).split("e");
    const fractionLength = (mantissa.split(".")[1] || "").length;
    return {
      coefficient: BigInt(mantissa.replace(".", "")),
      exponent: Number(exponent) - fractionLength,
    };
  }

  // The first reminder comes at the threshold, the next two at its multiples.
  const THRESHOLD_SCHEDULE_MULTIPLIERS = Object.freeze([1, 2, 3]);
  // A schedule value with more significant digits, or more digits in all, is
  // not shown as a number: rounding it would misstate a value the user typed.
  const THRESHOLD_SCHEDULE_MAX_SIGNIFICANT_DIGITS = 9;
  const THRESHOLD_SCHEDULE_MAX_DIGITS = 12;

  function decimalPartsToPlain({ coefficient, exponent }) {
    const digits = coefficient.toString();
    const significant = digits.replace(/0+$/, "").length;
    const integerDigits = Math.max(1, digits.length + exponent);
    const fractionDigits = Math.max(0, -exponent);
    if (
      significant > THRESHOLD_SCHEDULE_MAX_SIGNIFICANT_DIGITS
      || integerDigits + fractionDigits > THRESHOLD_SCHEDULE_MAX_DIGITS
    ) {
      return null;
    }

    if (exponent >= 0) {
      return digits + "0".repeat(exponent);
    }

    const padded = digits.padStart(fractionDigits + 1, "0");
    const whole = padded.slice(0, padded.length - fractionDigits);
    const fraction = padded.slice(padded.length - fractionDigits).replace(/0+$/, "");
    return fraction ? `${whole}.${fraction}` : whole;
  }

  // The three reminder levels as exact decimal strings ("5.5", "11", "16.5"),
  // or null when the threshold is invalid or a level would be too long to read.
  function createThresholdSchedule(value) {
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
      return null;
    }

    const { coefficient, exponent } = thresholdDecimalParts(value);
    const levels = THRESHOLD_SCHEDULE_MULTIPLIERS.map((multiplier) => decimalPartsToPlain({
      coefficient: coefficient * BigInt(multiplier),
      exponent,
    }));
    return levels.every((level) => level !== null) ? levels : null;
  }

  const thresholdDecimalFormats = new Map();

  // Formats an exact decimal string for the locale. Engines that format the
  // string itself keep it exact; older ones read it as a number first, which
  // is still exact for the at most twelve digits a schedule level has.
  function formatThresholdDecimal(plain, locale) {
    try {
      const key = String(locale || "");
      if (!thresholdDecimalFormats.has(key)) {
        thresholdDecimalFormats.set(key, new Intl.NumberFormat(locale || undefined, { maximumFractionDigits: 20 }));
      }
      return thresholdDecimalFormats.get(key).format(plain);
    } catch (error) {
      return formatThresholdForDisplay(Number(plain), locale);
    }
  }

  function normalizeText(value, defaultText) {
    if (typeof value !== "string") {
      return defaultText;
    }

    const normalized = value.trim();
    return normalized || defaultText;
  }

  function normalizeHostname(value) {
    if (typeof value !== "string") {
      return null;
    }

    let candidate = value.trim().toLowerCase();
    if (!candidate || /[\s\\/@?#]/.test(candidate)) {
      return null;
    }

    if (candidate.endsWith(".")) {
      candidate = candidate.slice(0, -1);
    }

    if (!candidate || candidate.startsWith(".") || candidate.endsWith(".") || candidate.includes("..")) {
      return null;
    }

    if (candidate.includes(":") && !(candidate.startsWith("[") && candidate.endsWith("]"))) {
      return null;
    }

    try {
      const parsed = new URL(`http://${candidate}/`);
      const hostname = parsed.hostname.toLowerCase();

      if (!hostname || parsed.port || parsed.username || parsed.password) {
        return null;
      }

      if (hostname.length > 253 || ["__proto__", "constructor", "prototype"].includes(hostname)) {
        return null;
      }

      if (!hostname.startsWith("[")) {
        const labels = hostname.split(".");
        const validLabels = labels.every((label) => (
          label.length > 0
          && label.length <= 63
          && /^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?$/i.test(label)
        ));
        if (!validLabels) {
          return null;
        }
      }

      return hostname;
    } catch (error) {
      return null;
    }
  }

  function normalizeDisabledDomains(value) {
    if (!Array.isArray(value)) {
      return [];
    }

    const domains = new Set();
    value.forEach((entry) => {
      const hostname = normalizeHostname(entry);
      if (hostname) {
        domains.add(hostname);
      }
    });

    return Array.from(domains).sort();
  }

  function normalizeSiteOverrides(value) {
    if (!isPlainObject(value)) {
      return {};
    }

    const normalizedEntries = new Map();
    Object.entries(value).forEach(([rawHostname, rawThreshold]) => {
      const hostname = normalizeHostname(rawHostname);
      if (!hostname) {
        return;
      }

      normalizedEntries.set(hostname, normalizeThreshold(rawThreshold));
    });

    return Array.from(normalizedEntries.entries())
      .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
      .reduce((result, [hostname, threshold]) => {
        result[hostname] = threshold;
        return result;
      }, {});
  }

  function createDefaults(defaultText) {
    const text = typeof defaultText === "string" && defaultText.trim()
      ? defaultText.trim()
      : "Surfaced";

    return {
      [KEYS.threshold]: DEFAULT_THRESHOLD,
      [KEYS.text]: text,
      [KEYS.enabled]: true,
      [KEYS.disabledDomains]: [],
      [KEYS.siteOverrides]: {},
    };
  }

  function normalizeSettings(value, { defaultText = "Surfaced" } = {}) {
    const source = isPlainObject(value) ? value : {};
    const defaults = createDefaults(defaultText);

    return {
      [KEYS.threshold]: normalizeThreshold(source[KEYS.threshold], defaults[KEYS.threshold]),
      [KEYS.text]: normalizeText(source[KEYS.text], defaults[KEYS.text]),
      [KEYS.enabled]: typeof source[KEYS.enabled] === "boolean"
        ? source[KEYS.enabled]
        : defaults[KEYS.enabled],
      [KEYS.disabledDomains]: normalizeDisabledDomains(source[KEYS.disabledDomains]),
      [KEYS.siteOverrides]: normalizeSiteOverrides(source[KEYS.siteOverrides]),
    };
  }

  function serializeSettings(value, options) {
    const normalized = normalizeSettings(value, options);
    return {
      [KEYS.threshold]: normalized[KEYS.threshold],
      [KEYS.text]: normalized[KEYS.text],
      [KEYS.enabled]: normalized[KEYS.enabled],
      [KEYS.disabledDomains]: [...normalized[KEYS.disabledDomains]],
      [KEYS.siteOverrides]: { ...normalized[KEYS.siteOverrides] },
    };
  }

  function validateSettingsSnapshot(value) {
    if (!isPlainObject(value)) {
      throw createSettingsError("IMPORT_SETTINGS_INVALID");
    }

    const keys = Object.keys(value);
    const missingKeys = STORAGE_KEYS.filter((key) => !Object.prototype.hasOwnProperty.call(value, key));
    if (missingKeys.length > 0) {
      throw createSettingsError("IMPORT_SETTINGS_MISSING_FIELDS");
    }

    if (keys.some((key) => !STORAGE_KEYS.includes(key))) {
      throw createSettingsError("IMPORT_SETTINGS_UNKNOWN_FIELDS");
    }

    if (
      typeof value[KEYS.threshold] !== "number"
      || !Number.isFinite(value[KEYS.threshold])
      || value[KEYS.threshold] <= 0
    ) {
      throw createSettingsError("IMPORT_THRESHOLD_INVALID");
    }

    if (typeof value[KEYS.text] !== "string" || !value[KEYS.text].trim()) {
      throw createSettingsError("IMPORT_TEXT_INVALID");
    }

    if (typeof value[KEYS.enabled] !== "boolean") {
      throw createSettingsError("IMPORT_ENABLED_INVALID");
    }

    if (!Array.isArray(value[KEYS.disabledDomains])) {
      throw createSettingsError("IMPORT_DISABLED_DOMAINS_INVALID");
    }

    const disabledDomains = [];
    const disabledDomainSet = new Set();
    value[KEYS.disabledDomains].forEach((rawHostname) => {
      if (typeof rawHostname !== "string") {
        throw createSettingsError("IMPORT_DISABLED_DOMAINS_INVALID");
      }

      const hostname = normalizeHostname(rawHostname);
      if (!hostname) {
        throw createSettingsError("IMPORT_HOSTNAME_INVALID");
      }
      if (disabledDomainSet.has(hostname)) {
        throw createSettingsError("IMPORT_HOSTNAME_DUPLICATE");
      }

      disabledDomainSet.add(hostname);
      disabledDomains.push(hostname);
    });

    if (!isPlainObject(value[KEYS.siteOverrides])) {
      throw createSettingsError("IMPORT_OVERRIDES_INVALID");
    }

    const siteOverrides = {};
    const overrideHostnameSet = new Set();
    Object.entries(value[KEYS.siteOverrides]).forEach(([rawHostname, threshold]) => {
      const hostname = normalizeHostname(rawHostname);
      if (!hostname) {
        throw createSettingsError("IMPORT_HOSTNAME_INVALID");
      }
      if (overrideHostnameSet.has(hostname)) {
        throw createSettingsError("IMPORT_HOSTNAME_DUPLICATE");
      }
      if (typeof threshold !== "number" || !Number.isFinite(threshold) || threshold <= 0) {
        throw createSettingsError("IMPORT_OVERRIDE_INVALID");
      }

      overrideHostnameSet.add(hostname);
      siteOverrides[hostname] = threshold;
    });

    return {
      [KEYS.threshold]: value[KEYS.threshold],
      [KEYS.text]: value[KEYS.text].trim(),
      [KEYS.enabled]: value[KEYS.enabled],
      [KEYS.disabledDomains]: disabledDomains.sort(),
      [KEYS.siteOverrides]: Object.fromEntries(
        Object.entries(siteOverrides).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
      ),
    };
  }

  // Whether two snapshots hold the same five persistent settings. Both must be
  // complete snapshots; anything that does not validate never matches.
  function settingsEqual(left, right) {
    let a;
    let b;
    try {
      a = validateSettingsSnapshot(left);
      b = validateSettingsSnapshot(right);
    } catch (error) {
      return false;
    }

    const leftOverrides = Object.entries(a[KEYS.siteOverrides]);
    const rightOverrides = b[KEYS.siteOverrides];
    return a[KEYS.threshold] === b[KEYS.threshold]
      && a[KEYS.text] === b[KEYS.text]
      && a[KEYS.enabled] === b[KEYS.enabled]
      && a[KEYS.disabledDomains].length === b[KEYS.disabledDomains].length
      && a[KEYS.disabledDomains].every((hostname, index) => hostname === b[KEYS.disabledDomains][index])
      && leftOverrides.length === Object.keys(rightOverrides).length
      && leftOverrides.every(([hostname, threshold]) => (
        Object.prototype.hasOwnProperty.call(rightOverrides, hostname) && rightOverrides[hostname] === threshold
      ));
  }

  function utf8ByteLength(value) {
    if (typeof TextEncoder === "function") {
      return new TextEncoder().encode(value).byteLength;
    }

    return unescape(encodeURIComponent(value)).length;
  }

  function createSettingsExport(value, { exportedAt = new Date(), defaultText = "Surfaced" } = {}) {
    const settings = validateSettingsSnapshot(serializeSettings(value, { defaultText }));
    const timestamp = exportedAt instanceof Date ? exportedAt : new Date(exportedAt);
    if (!Number.isFinite(timestamp.getTime())) {
      throw createSettingsError("EXPORT_DATE_INVALID");
    }

    return {
      format: SETTINGS_EXPORT_FORMAT,
      formatVersion: SETTINGS_EXPORT_FORMAT_VERSION,
      exportedAt: timestamp.toISOString(),
      settings,
    };
  }

  // A backup is indented JSON with a final newline. Only when that would pass
  // the import limit does the same envelope go out as compact JSON, which the
  // importer reads alike. Nothing is ever shortened or left out to fit.
  function serializeSettingsEnvelope(envelope) {
    const indented = `${JSON.stringify(envelope, null, 2)}\n`;
    if (utf8ByteLength(indented) <= SETTINGS_IMPORT_MAX_BYTES) {
      return indented;
    }

    const compact = JSON.stringify(envelope);
    if (utf8ByteLength(compact) <= SETTINGS_IMPORT_MAX_BYTES) {
      return compact;
    }

    throw createSettingsError("EXPORT_FILE_TOO_LARGE");
  }

  function serializeSettingsExport(value, options) {
    const envelope = createSettingsExport(value, options);
    return { envelope, text: serializeSettingsEnvelope(envelope) };
  }

  function validateSettingsImport(value) {
    if (!isPlainObject(value)) {
      throw createSettingsError("IMPORT_ENVELOPE_INVALID");
    }
    if (value.format !== SETTINGS_EXPORT_FORMAT) {
      throw createSettingsError("IMPORT_FORMAT_INVALID");
    }
    if (!Number.isInteger(value.formatVersion)) {
      throw createSettingsError("IMPORT_VERSION_INVALID");
    }
    if (value.formatVersion !== SETTINGS_EXPORT_FORMAT_VERSION) {
      throw createSettingsError("IMPORT_VERSION_UNSUPPORTED");
    }
    if (typeof value.exportedAt !== "string" || !Number.isFinite(Date.parse(value.exportedAt))) {
      throw createSettingsError("IMPORT_DATE_INVALID");
    }
    if (!Object.prototype.hasOwnProperty.call(value, "settings")) {
      throw createSettingsError("IMPORT_SETTINGS_MISSING");
    }

    return {
      format: SETTINGS_EXPORT_FORMAT,
      formatVersion: SETTINGS_EXPORT_FORMAT_VERSION,
      exportedAt: value.exportedAt,
      settings: validateSettingsSnapshot(value.settings),
    };
  }

  function parseSettingsImport(text, { byteLength = null } = {}) {
    if (typeof text !== "string") {
      throw createSettingsError("IMPORT_JSON_INVALID");
    }

    const size = byteLength === null ? utf8ByteLength(text) : byteLength;
    if (!Number.isFinite(size) || size < 0 || size > SETTINGS_IMPORT_MAX_BYTES) {
      throw createSettingsError("IMPORT_FILE_TOO_LARGE");
    }

    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      throw createSettingsError("IMPORT_JSON_INVALID", error);
    }

    return validateSettingsImport(parsed);
  }

  function applySiteSettingsIntent(value, intent, options) {
    const settings = normalizeSettings(value, options);
    const hostname = normalizeHostname(intent?.hostname);
    if (!hostname) {
      throw createSettingsError("INVALID_SITE_HOSTNAME");
    }

    const disabledDomains = new Set(settings[KEYS.disabledDomains]);
    const siteOverrides = { ...settings[KEYS.siteOverrides] };

    if (intent.remove === true) {
      disabledDomains.delete(hostname);
      delete siteOverrides[hostname];
    } else {
      if (Object.prototype.hasOwnProperty.call(intent, "enabled")) {
        if (intent.enabled === true) {
          disabledDomains.delete(hostname);
        } else if (intent.enabled === false) {
          disabledDomains.add(hostname);
        } else {
          throw createSettingsError("INVALID_SITE_ENABLED_STATE");
        }
      }

      if (Object.prototype.hasOwnProperty.call(intent, "override")) {
        if (intent.override === null) {
          delete siteOverrides[hostname];
        } else if (
          typeof intent.override === "number"
          && Number.isFinite(intent.override)
          && intent.override > 0
        ) {
          siteOverrides[hostname] = intent.override;
        } else {
          throw createSettingsError("INVALID_SITE_OVERRIDE");
        }
      }
    }

    return normalizeSettings({
      ...settings,
      [KEYS.disabledDomains]: Array.from(disabledDomains),
      [KEYS.siteOverrides]: siteOverrides,
    }, options);
  }

  // A site has an entry while it is disabled or has a custom threshold.
  function createManagedSiteEntry(settings, hostname, disabled) {
    const siteOverrides = settings[KEYS.siteOverrides];
    const hasOverride = Object.prototype.hasOwnProperty.call(siteOverrides, hostname);
    if (!disabled && !hasOverride) {
      return null;
    }

    return {
      hostname,
      enabled: !disabled,
      hasOverride,
      threshold: hasOverride ? siteOverrides[hostname] : settings[KEYS.threshold],
    };
  }

  function getManagedSiteEntries(value, options) {
    const settings = normalizeSettings(value, options);
    const disabledDomains = new Set(settings[KEYS.disabledDomains]);
    const hostnames = new Set([
      ...disabledDomains,
      ...Object.keys(settings[KEYS.siteOverrides]),
    ]);

    return Array.from(hostnames)
      .sort((left, right) => left < right ? -1 : left > right ? 1 : 0)
      .map((hostname) => createManagedSiteEntry(settings, hostname, disabledDomains.has(hostname)));
  }

  // One site's entry in settings that normalizeSettings already returned, or
  // null when nothing is saved for the site. It does not normalize the whole
  // snapshot again, so a single row can be updated cheaply.
  function getManagedSiteEntry(settings, hostname) {
    return createManagedSiteEntry(
      settings,
      hostname,
      settings[KEYS.disabledDomains].includes(hostname)
    );
  }

  function createSettingsError(code, cause) {
    const error = new Error(code);
    error.code = code;
    error.cause = cause;
    return error;
  }

  function createSettingsStore(storageArea, { defaultText = "Surfaced", generationArea = null } = {}) {
    if (!storageArea || typeof storageArea.get !== "function" || typeof storageArea.set !== "function") {
      throw new TypeError("A storage area with get() and set() is required");
    }

    const normalizationOptions = { defaultText };
    let state = null;
    let status = "idle";
    let loadPromise = null;
    let writeActive = false;
    let activeWritePromise = Promise.resolve();
    const writeQueue = [];
    let replacementPending = false;
    let retryableWrite = false;
    let stateRevision = 0;
    // Advances only when an import succeeds. A threshold edit names the
    // generation it started in, so an edit from before an import is rejected
    // however late it arrives. See ADR-007.
    let generation = 0;
    // False until the session counter has been read successfully.
    let generationKnown = !generationArea;
    let generationLoad = null;

    function getState() {
      return state === null ? null : serializeSettings(state, normalizationOptions);
    }

    // Resolves to whether the generation is known. A failed read is not
    // remembered: the next operation that needs the generation reads again.
    function loadGeneration() {
      if (generationKnown) {
        return Promise.resolve(true);
      }

      if (!generationLoad) {
        generationLoad = Promise.resolve()
          .then(() => generationArea.get(SETTINGS_GENERATION_KEY))
          .then((stored) => {
            const value = stored?.[SETTINGS_GENERATION_KEY];
            if (value === undefined) {
              // Read successfully: no import yet in this browser session.
              generationKnown = true;
            } else if (Number.isSafeInteger(value) && value >= 0) {
              generation = Math.max(generation, value);
              generationKnown = true;
            }
          })
          .catch(() => undefined)
          .then(() => {
            generationLoad = null;
            return generationKnown;
          });
      }

      return generationLoad;
    }

    function writeGeneration(value) {
      try {
        return Promise.resolve(generationArea.set({ [SETTINGS_GENERATION_KEY]: value }));
      } catch (error) {
        return Promise.reject(error);
      }
    }

    // An edit that names a generation is checked against the real counter.
    // While the counter cannot be read, such an edit is refused rather than
    // checked against a guess; other settings still read and write normally.
    // An edit begun while the counter was unreadable names no number and can
    // never be checked, so it is refused the same way, never taken as stale.
    function whenGenerationKnown(baseGeneration, retry) {
      if (baseGeneration === undefined) {
        return null;
      }
      if (!Number.isSafeInteger(baseGeneration)) {
        return Promise.reject(createSettingsError("SETTINGS_GENERATION_UNAVAILABLE"));
      }
      if (generationKnown) {
        return null;
      }

      return loadGeneration().then((known) => (
        known ? retry() : Promise.reject(createSettingsError("SETTINGS_GENERATION_UNAVAILABLE"))
      ));
    }

    function rejectStale(baseGeneration) {
      // Edits that do not name a generation, such as reminder text, are not
      // threshold edits and apply on top of the current settings.
      return baseGeneration !== undefined && baseGeneration !== generation
        ? Promise.reject(createSettingsError("SETTINGS_GENERATION_STALE"))
        : null;
    }

    function load({ force = false } = {}) {
      if (loadPromise) {
        return loadPromise;
      }

      if (state !== null && !force) {
        // Each read retries a counter that could not be read before.
        return generationKnown
          ? Promise.resolve(getState())
          : loadGeneration().then(() => getState());
      }

      loadPromise = Promise.resolve()
        .then(async () => {
          await loadGeneration();
          if (force) {
            while (writeActive) await whenIdle();
            if (retryableWrite) return getState();
          }
          const readRevision = stateRevision;
          status = "loading";
          try {
            const stored = await storageArea.get(STORAGE_KEYS);
            if (readRevision === stateRevision) {
              state = normalizeSettings(stored, normalizationOptions);
              stateRevision += 1;
              status = "ready";
            }
          } catch (error) {
            if (readRevision !== stateRevision) {
              await whenIdle();
              return getState();
            }

            state = null;
            status = "read-error";
            throw createSettingsError("STORAGE_READ_FAILED", error);
          }

          await whenIdle();
          return getState();
        })
        .finally(() => {
          loadPromise = null;
        });

      return loadPromise;
    }

    function drainWrites() {
      if (writeActive || writeQueue.length === 0) {
        return;
      }

      const job = writeQueue.shift();
      writeActive = true;
      status = "saving";

      let storagePromise;
      try {
        storagePromise = job.write ? job.write() : storageArea.set(job.snapshot);
      } catch (error) {
        storagePromise = Promise.reject(error);
      }

      activeWritePromise = Promise.resolve(storagePromise)
        .then(() => {
          retryableWrite = false;
          job.onSuccess?.();
          status = writeQueue.length > 0 ? "saving" : "ready";
          job.resolve(serializeSettings(job.snapshot, normalizationOptions));
        })
        .catch((error) => {
          if (job.rollback) job.rollback();
          else retryableWrite = true;
          // A rolled-back import leaves nothing to retry unless an earlier edit is still pending.
          status = writeQueue.length > 0 ? "saving" : retryableWrite ? "write-error" : "ready";
          job.reject(createSettingsError("STORAGE_WRITE_FAILED", error));
        })
        .finally(() => {
          writeActive = false;
          drainWrites();
        });
    }

    function enqueueWrite(snapshot, { write = null, onSuccess = null, rollback = null } = {}) {
      return new Promise((resolve, reject) => {
        writeQueue.push({ snapshot, write, resolve, reject, onSuccess, rollback });
        drainWrites();
      });
    }

    function update(patch, { generation: baseGeneration } = {}) {
      if (replacementPending) {
        return Promise.reject(createSettingsError("SETTINGS_REPLACE_PENDING"));
      }
      if (state === null) {
        return load().then(() => update(patch, { generation: baseGeneration }));
      }

      const unverified = whenGenerationKnown(baseGeneration, () => update(patch, { generation: baseGeneration }));
      if (unverified) {
        return unverified;
      }

      const stale = rejectStale(baseGeneration);
      if (stale) {
        return stale;
      }

      const safePatch = isPlainObject(patch) ? patch : {};
      state = normalizeSettings({ ...state, ...safePatch }, normalizationOptions);
      stateRevision += 1;
      return enqueueWrite(serializeSettings(state, normalizationOptions));
    }

    function updateSite(intent, { generation: baseGeneration } = {}) {
      if (replacementPending) {
        return Promise.reject(createSettingsError("SETTINGS_REPLACE_PENDING"));
      }
      if (state === null) {
        return load().then(() => updateSite(intent, { generation: baseGeneration }));
      }

      const unverified = whenGenerationKnown(baseGeneration, () => updateSite(intent, { generation: baseGeneration }));
      if (unverified) {
        return unverified;
      }

      const stale = rejectStale(baseGeneration);
      if (stale) {
        return stale;
      }

      try {
        state = applySiteSettingsIntent(state, intent, normalizationOptions);
      } catch (error) {
        return Promise.reject(error);
      }
      stateRevision += 1;
      return enqueueWrite(serializeSettings(state, normalizationOptions));
    }

    // An import page names the settings its comparison was built on as
    // `expected`. If the settings differ by the time the import would start,
    // nothing is written and the caller compares again (ADR-010).
    function replace(settings, { expected } = {}) {
      const options = expected === undefined ? {} : { expected };
      if (replacementPending) {
        return Promise.reject(createSettingsError("SETTINGS_REPLACE_PENDING"));
      }
      if (state === null) {
        return load().then(() => replace(settings, options));
      }

      if (!generationKnown) {
        // An import must be numbered after the real counter, never a guess.
        return loadGeneration().then((known) => (
          known ? replace(settings, options) : Promise.reject(createSettingsError("SETTINGS_GENERATION_UNAVAILABLE"))
        ));
      }

      let nextState;
      try {
        nextState = validateSettingsSnapshot(settings);
      } catch (error) {
        return Promise.reject(error);
      }

      // The in-memory state already includes every accepted edit, queued or
      // written, so this check and the lock below leave no gap between them.
      if (expected !== undefined && !settingsEqual(getState(), expected)) {
        return Promise.reject(createSettingsError("SETTINGS_CHANGED"));
      }

      const previousState = getState();
      const previousGeneration = generation;
      const nextGeneration = generation + 1;
      const snapshot = serializeSettings(nextState, normalizationOptions);
      // Held for the whole job, counter included, so writes and other imports
      // cannot overlap it (ADR-007).
      replacementPending = true;
      state = nextState;
      stateRevision += 1;

      return enqueueWrite(snapshot, {
        // Each write starts in the turn the job starts, so a closing import
        // tab cannot stop it.
        write() {
          if (!generationArea) {
            return storageArea.set(snapshot);
          }

          // Record the number first: an import that cannot be numbered fails
          // before the settings change, so the stored counter never falls
          // behind a generation any popup has seen.
          return writeGeneration(nextGeneration).then(() => (
            Promise.resolve(storageArea.set(snapshot)).catch(async (error) => {
              // Nobody has seen the reserved number yet; return it. If even
              // this fails, the counter stays ahead, which only rejects older
              // edits.
              await writeGeneration(previousGeneration).catch(() => undefined);
              throw error;
            })
          ));
        },
        onSuccess() {
          // Only a completed import supersedes earlier threshold edits.
          generation = nextGeneration;
          replacementPending = false;
        },
        rollback() {
          state = previousState;
          stateRevision += 1;
          replacementPending = false;
        },
      }).then((replaced) => ({ settings: replaced, generation: nextGeneration }));
    }

    // Writes again only a change that was accepted and then failed to save.
    // A refused change, one a restarted background never held, or one a later
    // import replaced is not pending, and rewriting the stored settings would
    // only look like a save.
    function retryWrite() {
      if (replacementPending) {
        return Promise.reject(createSettingsError("SETTINGS_REPLACE_PENDING"));
      }
      if (!retryableWrite) {
        return Promise.reject(createSettingsError("SETTINGS_WRITE_NOT_PENDING"));
      }

      return enqueueWrite(serializeSettings(state, normalizationOptions));
    }

    async function whenIdle() {
      while (writeActive || writeQueue.length > 0) {
        try {
          await activeWritePromise;
        } catch (error) {
          // The caller inspects the final store status below.
        }
        await Promise.resolve();
      }

      return getState();
    }

    async function readForImport() {
      await load();
      while (writeActive) await whenIdle();
      // A replacement rolls back to its previous state. An ordinary write
      // keeps the desired state for the popup's Retry, even if a later
      // replacement also failed. Leave that state available for the popup.
      if (retryableWrite) {
        throw createSettingsError("SETTINGS_WRITE_UNSAVED");
      }
      return getState();
    }

    return {
      get schemaVersion() {
        return SCHEMA_VERSION;
      },
      get status() {
        return status;
      },
      // Null while the session counter cannot be read.
      get generation() {
        return generationKnown ? generation : null;
      },
      getState,
      load,
      readForImport,
      retryWrite,
      replace,
      update,
      updateSite,
      whenIdle,
    };
  }

  function errorResponse(phase, error, settings = null) {
    const response = {
      ok: false,
      phase,
      error: error?.code || (phase === "read" ? "STORAGE_READ_FAILED" : "STORAGE_WRITE_FAILED"),
      schemaVersion: SCHEMA_VERSION,
    };

    if (settings) {
      response.settings = settings;
    }

    return response;
  }

  function normalizeDraftTarget(target) {
    if (!isPlainObject(target)) {
      return null;
    }

    if (target.scope === "global") {
      return { scope: "global", key: "global" };
    }

    if (target.scope === "site") {
      const hostname = normalizeHostname(target.hostname);
      return hostname ? { scope: "site", hostname, key: `site:${hostname}` } : null;
    }

    return null;
  }

  function thresholdDraftKey(target) {
    return normalizeDraftTarget(target)?.key ?? null;
  }

  // Holds the threshold each open popup has typed or committed but not yet seen
  // saved. Drafts live only in memory, so no tab can apply them. The popup
  // commits through ordinary settings messages; if its port disconnects because
  // the popup closed, the background commits what is left. See ADR-007.
  function createThresholdDraftCoordinator(store, { maxSessions = 32 } = {}) {
    // Keyed by the popup's random session id, so a commit sent as a settings
    // message can supersede that popup's own mirrored drafts and no other's.
    const sessions = new Map();

    function sessionFor(sessionId) {
      let session = sessions.get(sessionId);
      if (!session) {
        session = { port: null, pending: new Map(), seen: new Map() };
        sessions.set(sessionId, session);
        if (sessions.size > maxSessions) {
          // Commits from popups that closed without a port leave small records.
          const [oldestIdle] = Array.from(sessions.entries())
            .find(([, entry]) => entry.port === null && entry.pending.size === 0) || [];
          if (oldestIdle !== undefined) {
            sessions.delete(oldestIdle);
          }
        }
      }
      return session;
    }

    // Draft ids grow with every change in a popup. A message carrying an id
    // that is not newer than one already seen for the field arrived late.
    function advance(session, target, id) {
      if (!Number.isSafeInteger(id) || id <= (session.seen.get(target.key) ?? 0)) {
        return false;
      }
      session.seen.set(target.key, id);
      return true;
    }

    function commit(draft) {
      // A draft from before an import names an older generation; the store
      // rejects it, so a late or leftover draft cannot replace imported settings.
      const options = { generation: Number.isSafeInteger(draft.generation) ? draft.generation : null };
      const operation = draft.scope === "global"
        ? store.update({ [KEYS.threshold]: draft.value }, options)
        : store.updateSite({ hostname: draft.hostname, override: draft.value }, options);

      // A failed write leaves the store in write-error with the draft as its
      // desired state, so the next popup offers Retry.
      return operation.catch(() => undefined);
    }

    function connect(port) {
      let sessionId = null;

      port.onMessage.addListener((message) => {
        if (
          message?.type !== THRESHOLD_DRAFT_MESSAGE_TYPES.draft
          || typeof message.session !== "string"
          || !message.session
          || (sessionId !== null && message.session !== sessionId)
        ) {
          return;
        }

        const target = normalizeDraftTarget(message.target);
        if (!target) {
          return;
        }

        sessionId = message.session;
        const session = sessionFor(sessionId);
        session.port = port;
        if (!advance(session, target, message.id)) {
          return;
        }

        if (typeof message.value === "number" && Number.isFinite(message.value) && message.value > 0) {
          session.pending.set(target.key, {
            ...target,
            id: message.id,
            value: message.value,
            generation: message.generation,
          });
        } else {
          session.pending.delete(target.key);
        }
      });

      port.onDisconnect.addListener(() => {
        const session = sessionId === null ? null : sessions.get(sessionId);
        if (!session || session.port !== port) {
          return;
        }

        sessions.delete(sessionId);
        // Closing the popup commits what it showed, like leaving the field.
        session.pending.forEach(commit);
      });

      // Lets the popup tell a restarted background from one that cannot start.
      try {
        port.postMessage({ type: THRESHOLD_DRAFT_MESSAGE_TYPES.ready });
      } catch (error) {
        // The popup is already gone.
      }
    }

    // A settings message that commits or clears a field supersedes the
    // sender's own drafts of it up to the id it names, in whatever order the
    // message and the drafts arrive.
    function noteCommit(meta) {
      if (!isPlainObject(meta) || typeof meta.session !== "string" || !meta.session) {
        return;
      }

      const target = normalizeDraftTarget(meta.target);
      if (!target || !Number.isSafeInteger(meta.id)) {
        return;
      }

      const session = sessionFor(meta.session);
      advance(session, target, meta.id);
      if ((session.pending.get(target.key)?.id ?? Infinity) <= meta.id) {
        session.pending.delete(target.key);
      }
    }

    function pendingCount() {
      let count = 0;
      sessions.forEach((session) => {
        count += session.pending.size;
      });
      return count;
    }

    return Object.freeze({ connect, noteCommit, pendingCount });
  }

  function createSettingsMessageHandler(store, { thresholdDrafts = null, onReplaced = null } = {}) {
    // Every response names the settings generation, so a popup learns about an
    // import from any reply, not only from the broadcast.
    function withGeneration(response) {
      return { ...response, generation: store.generation };
    }

    return function handleSettingsMessage(message) {
      if (!message || !Object.values(MESSAGE_TYPES).includes(message.type)) {
        return null;
      }

      if (message.type === MESSAGE_TYPES.get) {
        return (async () => {
          try {
            if (message.forImport === true) {
              const settings = await store.readForImport();
              return withGeneration({ ok: true, schemaVersion: SCHEMA_VERSION, settings });
            }
            if (store.status === "write-error" && !message.retry) {
              return withGeneration(errorResponse("write", null, store.getState()));
            }

            await store.load({ force: Boolean(message.retry) });
            await store.whenIdle();

            if (store.status === "write-error") {
              return withGeneration(errorResponse("write", null, store.getState()));
            }

            return withGeneration({ ok: true, schemaVersion: SCHEMA_VERSION, settings: store.getState() });
          } catch (error) {
            return withGeneration(errorResponse("read", error));
          }
        })();
      }

      if (message.type === MESSAGE_TYPES.retry) {
        const operation = message.phase === "read"
          ? store.load({ force: true })
          : store.retryWrite();

        return operation
          .then((settings) => withGeneration({ ok: true, schemaVersion: SCHEMA_VERSION, settings }))
          .catch((error) => withGeneration(
            errorResponse(message.phase === "read" ? "read" : "write", error, store.getState())
          ));
      }

      if (message.type === MESSAGE_TYPES.replace) {
        const replaceOptions = Object.prototype.hasOwnProperty.call(message, "expected")
          ? { expected: message.expected }
          : {};
        return store.replace(message.settings, replaceOptions)
          .then(({ settings, generation }) => {
            // Only a completed import is announced, with the generation that
            // belongs to its own snapshot; a failed one changes nothing.
            try {
              onReplaced?.(settings, generation);
            } catch (error) {
              // Pages that miss the broadcast still learn from their next reply.
            }
            return { ok: true, schemaVersion: SCHEMA_VERSION, settings, generation };
          })
          .catch((error) => withGeneration(
            errorResponse(error.code === "STORAGE_READ_FAILED" ? "read" : "write", error, store.getState())
          ));
      }

      // A threshold commit names the generation its edit started in and the
      // draft it consumes; other edits name neither.
      const options = Object.prototype.hasOwnProperty.call(message, "generation")
        ? { generation: message.generation }
        : {};
      thresholdDrafts?.noteCommit(message.draft);
      const operation = message.type === MESSAGE_TYPES.updateSite
        ? store.updateSite(message.intent, options)
        : store.update(message.patch, options);

      return operation
        .then((settings) => withGeneration({ ok: true, schemaVersion: SCHEMA_VERSION, settings }))
        .catch((error) => withGeneration(
          error?.code === "SETTINGS_GENERATION_STALE"
            // The edit began before an import; the import stands.
            ? { ok: true, superseded: true, schemaVersion: SCHEMA_VERSION, settings: store.getState() }
            : errorResponse(error.code === "STORAGE_READ_FAILED" ? "read" : "write", error, store.getState())
        ));
    };
  }

  return Object.freeze({
    SCHEMA_VERSION,
    DEFAULT_THRESHOLD,
    SETTINGS_EXPORT_FORMAT,
    SETTINGS_EXPORT_FORMAT_VERSION,
    SETTINGS_IMPORT_MAX_BYTES,
    KEYS,
    STORAGE_KEYS,
    MESSAGE_TYPES,
    SETTINGS_GENERATION_KEY,
    SETTINGS_REPLACED_MESSAGE,
    THRESHOLD_DRAFT_MESSAGE_TYPES,
    THRESHOLD_DRAFT_PORT,
    THRESHOLD_SCHEDULE_MULTIPLIERS,
    applySiteSettingsIntent,
    createDefaults,
    createSettingsExport,
    createSettingsMessageHandler,
    createSettingsStore,
    createThresholdDraftCoordinator,
    createThresholdSchedule,
    getManagedSiteEntries,
    getManagedSiteEntry,
    formatThresholdDecimal,
    formatThresholdForDisplay,
    normalizeDisabledDomains,
    normalizeHostname,
    normalizeSettings,
    normalizeSiteOverrides,
    normalizeThreshold,
    parseSettingsImport,
    parseThresholdInput,
    serializeSettings,
    serializeSettingsExport,
    settingsEqual,
    thresholdDecimalParts,
    thresholdDraftKey,
    validateSettingsImport,
    validateSettingsSnapshot,
  });
});
