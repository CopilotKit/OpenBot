import type { Language } from "./catalogs";

/**
 * WHICH LANGUAGE THE SCREEN IS IN, AND WHO IS TOLD WHEN IT CHANGES.
 *
 * One fact for the page. Everything already drawn in words reads it, so setting it redraws what is
 * on the screen and nothing else.
 *
 * It starts as English and stays English until something sets it. There is no setting to pick a
 * language yet, and until one lands the browser's own language is not what chooses: `navigator`
 * would put a Chinese-speaking person in `zh` today, and only Appearance has Chinese words, so the
 * rest of the app would read English around one row that does not. A person reading a half
 * translated screen is worse off than one reading a screen in one language. OpenBot Desktop, OpenBot
 * Mobile and the web settings that will set this are the change that reads the person's choice; a
 * language goes in front of people when every screen it draws has words in it.
 */

let language: Language = "en";

const listeners = new Set<() => void>();

/** The language the screen is in now. */
export function getLanguage(): Language {
  return language;
}

/** Puts the screen in `next`, and redraws every screen that reads the words it shows. */
export function setLanguage(next: Language): void {
  if (next === language) return;
  language = next;
  for (const changed of listeners) changed();
}

/** Called when the language changes, the way `useSyncExternalStore` wants to be told. */
export function subscribeToLanguage(changed: () => void): () => void {
  listeners.add(changed);
  return () => {
    listeners.delete(changed);
  };
}
