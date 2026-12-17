const LOCALES = Object.freeze(["en", "pl", "fr"]);

async function readLocale(locale) {
  const localeUrl = new URL(`../../../shared/_locales/${locale}/messages.json`, import.meta.url);
  if (localeUrl.protocol === "file:") {
    const { readFile } = await import("node:fs/promises");
    return JSON.parse(await readFile(localeUrl, "utf8"));
  }

  const response = await fetch(localeUrl);
  if (!response.ok) {
    throw new Error(`Unable to load ${locale} locale: ${response.status}`);
  }
  return response.json();
}

const rawLocales = await Promise.all(LOCALES.map(async (locale) => [locale, await readLocale(locale)]));
const localeEntries = rawLocales.map(([locale, messages]) => [locale, Object.freeze(Object.fromEntries(
  Object.entries(messages).map(([key, entry]) => [key, entry.message])
))]);
// Named placeholders per message, as browser.i18n resolves them: { schedule: "$1" }.
const placeholderEntries = rawLocales.map(([locale, messages]) => [locale, Object.freeze(Object.fromEntries(
  Object.entries(messages)
    .filter(([, entry]) => entry.placeholders)
    .map(([key, entry]) => [key, Object.freeze(Object.fromEntries(
      Object.entries(entry.placeholders).map(([name, placeholder]) => [name.toLowerCase(), placeholder.content])
    ))])
))]);

export const MESSAGES_BY_LOCALE = Object.freeze(Object.fromEntries(localeEntries));
const PLACEHOLDERS_BY_LOCALE = Object.freeze(Object.fromEntries(placeholderEntries));
export const EN_MESSAGES = MESSAGES_BY_LOCALE.en;

export function getMessages(locale = "en") {
  const language = String(locale).toLowerCase().split(/[-_]/, 1)[0];
  return MESSAGES_BY_LOCALE[language] || EN_MESSAGES;
}

export function getMessagePlaceholders(locale = "en") {
  const language = String(locale).toLowerCase().split(/[-_]/, 1)[0];
  return PLACEHOLDERS_BY_LOCALE[language] || PLACEHOLDERS_BY_LOCALE.en;
}
