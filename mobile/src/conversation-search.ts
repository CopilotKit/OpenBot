/**
 * Searching the person's chats, as the web app's sidebar does (app/src/lib/channels/queries.ts): what is typed goes to
 * the server (listConversations `q`), which searches the whole history (each chat's name, summary, opening and latest
 * message), not only the chats the phone has read. It imports nothing the phone has to run, so it can be tested
 * without one.
 */

/** How many matches a page of a search holds: the web app's, under the server's own most of 50. */
export const SEARCH_PAGE = 20;

/** The fewest characters, in code points, sent to the server: one matches nearly everything, and the server refuses it. */
export const SEARCH_MIN_CODE_POINTS = 2;

/** The most the server takes. Longer, it refuses; the first 200 are searched. */
export const SEARCH_MAX_CODE_POINTS = 200;

/** How long the typing settles before the server is asked: each distinct search is a request. */
export const SEARCH_SETTLE_MS = 250;

/**
 * What the server compares a search as: trimmed, composed so an accent typed as two code points is the same search as
 * one typed as one, no control characters (the server refuses them), and at most 200 code points.
 */
export function searchText(typed: string): string {
  const composed = Array.from(
    typed
      .normalize("NFC")
      // biome-ignore lint/suspicious/noControlCharactersInRegex: the control characters the server refuses
      .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
      .trim(),
  );
  return composed.slice(0, SEARCH_MAX_CODE_POINTS).join("").trim();
}

/** Whether what is typed is long enough to search the whole history with. */
export function searchable(typed: string): boolean {
  return Array.from(searchText(typed)).length >= SEARCH_MIN_CODE_POINTS;
}
