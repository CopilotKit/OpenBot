import { useSyncExternalStore } from "react";
import type { TranslationKey } from "./catalogs";
import { getLanguage, subscribeToLanguage } from "./language";
import { translate, type TranslationValues } from "./translate";

/**
 * `t` FOR A SCREEN: the words, in the language the screen is in now, and drawn again when it
 * changes.
 *
 * A component watches the language through `useSyncExternalStore`, so the setting that will pick
 * one redraws every component holding `t` and nothing else — no provider to wrap a screen in, and
 * nothing to pass down. A component drawn outside React's tree, or a check, calls `translate`
 * itself and reads the same fact.
 */
export function useTranslation() {
  const language = useSyncExternalStore(subscribeToLanguage, getLanguage);
  const t = (key: TranslationKey, values?: TranslationValues) =>
    translate(key, values, language);
  return { t, language };
}
