/**
 * Written by scripts/generate-mobile-shared.ts from shared/search-words.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * THE ONE RULE FOR WHETHER SOMETHING SEARCHED FOR BY ITS NAME HOLDS WHAT WAS TYPED: what is typed, trimmed and
 * lower-cased in the reader's own language, anywhere in the name, lower-cased the same way (the design's search,
 * `matches` and `threadMatch`: `s.toLowerCase().includes(term)`).
 *
 * Read by the web app's search (app/src/lib/search/match.ts and the search before the new design,
 * app/src/components/navigation/command-menu.tsx) and by the phone's Inbox search (its copy in mobile/src/shared-copy/,
 * written by `bun run mobile:shared`), so a row the web app's search finds by its title is the row the phone finds.
 * It imports nothing, so the phone's copy is this file word for word.
 */

/** What is typed, as it is compared: trimmed, lower-cased in the reader's own language. */
export function searchTerm(words: string): string {
  return words.trim().toLocaleLowerCase();
}

/** Whether `text` holds what was typed. Nothing typed is held by everything; no text holds nothing typed. */
export function holdsWords(
  text: string | null | undefined,
  words: string,
): boolean {
  const term = searchTerm(words);
  if (!term) return true;
  return Boolean(text?.toLocaleLowerCase().includes(term));
}
