import { CATALOGS, type Language, type TranslationKey } from "./catalogs";
import { getLanguage } from "./language";

/**
 * THE WORDS A SCREEN SHOWS, ASKED FOR BY KEY.
 *
 * A screen asks for a key and gets the words, in the language the screen is in. What it never gets
 * is nothing: a language that has not translated a key shows the English, and a key no catalog has
 * (which the type already refuses, so only a catalog edited by hand can reach here) shows the key
 * itself and is named once in the console. A missing translation is something to report, never
 * something to stop a screen with — a person reading Settings in a language that is three quarters
 * done must see the other quarter, in English, rather than an error.
 *
 * `{name}` in a catalog's words is a value the screen passes: `Hello, {name}.` and `{ name: "Ada" }`
 * is `Hello, Ada.` A placeholder with no value is left standing as it is written, which is visible
 * in review and in a screenshot, and is what a translator's typo in a placeholder should look like.
 * `app/tests/i18n-catalogs.test.ts` holds every language's placeholders to the English ones, so the
 * typo fails there first.
 */

/** What fills a `{name}` in a catalog's words. */
export type TranslationValues = Record<string, string | number>;

/** A catalog per language, as `CATALOGS` is, with namespaces and keys that may be missing. */
export type CatalogSet = Partial<
  Record<Language, Partial<Record<string, Record<string, string>>>>
>;

const PLACEHOLDER = /\{(\w+)\}/g;

/** `Hello, {name}.` with `{ name: "Ada" }` is `Hello, Ada.` */
export function interpolate(text: string, values?: TranslationValues): string {
  if (!values) return text;
  return text.replace(PLACEHOLDER, (written, name: string) => {
    const value = values[name];
    return value === undefined ? written : String(value);
  });
}

/** The words one language has for one key, or `undefined` when it has none. */
function lookUp(
  catalogs: CatalogSet,
  language: Language,
  key: string,
): string | undefined {
  const dot = key.indexOf(".");
  if (dot < 0) return undefined;
  const namespace = key.slice(0, dot);
  return catalogs[language]?.[namespace]?.[key.slice(dot + 1)];
}

/**
 * The words for `key` in `language`, and in English when that language has none, and `undefined`
 * when neither has: the fallback chain on its own, so a catalog that is missing a key can be shown
 * to fall back without one on disk that is.
 */
export function resolve(
  catalogs: CatalogSet,
  language: Language,
  key: string,
): string | undefined {
  return lookUp(catalogs, language, key) ?? lookUp(catalogs, "en", key);
}

/** The keys asked for that no catalog had, once each, in the order they were asked for. */
const reported = new Set<string>();

/** The keys a screen asked for that no catalog had: what the console named, for a check to read. */
export function missingTranslations(): string[] {
  return [...reported];
}

/** Forgets which keys were reported, so a check can ask for the same one on a clean page. */
export function forgetMissingTranslations(): void {
  reported.clear();
}

/** The words for `key`, in `language` unless it has none, and the key itself when nothing has it. */
export function translate(
  key: TranslationKey,
  values?: TranslationValues,
  language: Language = getLanguage(),
  catalogs: CatalogSet = CATALOGS,
): string {
  const words = resolve(catalogs, language, key);
  if (words === undefined) {
    if (!reported.has(key)) {
      reported.add(key);
      console.warn(
        `OpenBot: no words for "${key}" in any catalog. The screen shows the key in its place.`,
      );
    }
    return key;
  }
  return interpolate(words, values);
}
