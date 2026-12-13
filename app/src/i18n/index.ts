/**
 * OPENBOT'S WORDS, IN EVERY LANGUAGE IT HAS THEM IN.
 *
 * A screen imports `t` from here and nothing else (`useTranslation` for a component,
 * `translate` for a check or a component drawn outside React's tree). The catalog files, the
 * language and the fallback are this area's own business: a screen never reads `locales/` and never
 * names a language, which is what lets a language be added, or turned on, without touching one.
 *
 * How the files are laid out, how to add a language and how to add a screen's words:
 * `app/src/i18n/README.md`. The checks: `app/tests/i18n-catalogs.test.ts`.
 */
export {
  CATALOGS,
  LANGUAGES,
  type Language,
  type Namespace,
  type TranslationKey,
} from "./catalogs";
export { getLanguage, setLanguage, subscribeToLanguage } from "./language";
export {
  forgetMissingTranslations,
  interpolate,
  missingTranslations,
  resolve,
  translate,
  type CatalogSet,
  type TranslationValues,
} from "./translate";
export { useTranslation } from "./use-translation";
