/**
 * The few words a search result shows under a conversation's title: where the search was found in
 * it. The server's `get_my_bots` tool writes the same line for a Bot, by the same rule, so a search
 * on the Bots page and one a Bot runs read alike.
 *
 * THE RULE. Of the conversation's opening (the person's first words) and its last message, the first
 * that has the search in it, compared case-insensitively and composed (NFC), cut to about
 * {@link SNIPPET_LENGTH} characters around the first match, with "…" where it was cut (a text that
 * fits in {@link SNIPPET_LENGTH} is shown whole): about
 * {@link LEAD} characters before the match (none when the match is that near the start) and the
 * rest after it, so the match stays on the first line or two of a narrow panel. Neither has it (the
 * title matched): the last message, cut to {@link SNIPPET_LENGTH} from its start. Null when there is
 * no last message either.
 *
 * Shown on one line, so every run of whitespace, a new line included, is one space. A cut lands
 * between words where one is close, and never inside a character an emoji's two halves make.
 */

/** About how many characters a snippet holds, the "…" at its ends left out. */
export const SNIPPET_LENGTH = 120;

/** How far a cut may move to land between two words. */
const WORD_SLACK = 16;

/** About how many characters before the match are kept: a few words to read it in. */
const LEAD = 30;

const ELLIPSIS = "…";

/** One line, composed: what is compared and what is shown. */
function oneLine(text: string): string {
  return text.normalize("NFC").replace(/\s+/g, " ").trim();
}

const folded = (character: string) => character.toLowerCase();

/** Where `needle` first starts in `haystack`, both as lists of folded characters, or -1. */
function indexOf(haystack: string[], needle: string[]): number {
  search: for (let at = 0; at + needle.length <= haystack.length; at++) {
    for (let each = 0; each < needle.length; each++)
      if (haystack[at + each] !== needle[each]) continue search;
    return at;
  }
  return -1;
}

/** `characters` cut to about SNIPPET_LENGTH around `length` characters from `at`. */
function around(characters: string[], at: number, length: number): string {
  // A text that fits is shown whole: cutting it would only take words away.
  if (characters.length <= SNIPPET_LENGTH) return characters.join("");
  /*
   * A few words before the match, and the rest after it: a narrow panel shows a line or two, and
   * the match has to be on them. Cut only where it saves more than a word or two.
   */
  let start = at - LEAD > WORD_SLACK ? at - LEAD : 0;
  let end = Math.min(characters.length, start + SNIPPET_LENGTH);
  // Between words where one is close, and never into the match itself.
  if (start > 0 && characters[start - 1] !== " ") {
    const space = characters.indexOf(" ", start);
    if (space !== -1 && space < at && space - start <= WORD_SLACK)
      start = space + 1;
  }
  if (end < characters.length && characters[end] !== " ") {
    const space = characters.lastIndexOf(" ", end - 1);
    if (space >= at + length && end - space <= WORD_SLACK) end = space;
  }
  const words = characters.slice(start, end).join("").trim();
  return `${start > 0 ? ELLIPSIS : ""}${words}${end < characters.length ? ELLIPSIS : ""}`;
}

/**
 * The words to show under a conversation that `search` found, by the rule above, or null.
 *
 * Pure: the same search and conversation give the same line, wherever it is drawn.
 */
export function conversationSnippet(
  search: string,
  conversation: { opening?: string | null; lastMessage?: string | null },
): string | null {
  const needle = Array.from(oneLine(search)).map(folded);
  if (needle.length > 0)
    for (const field of [conversation.opening, conversation.lastMessage]) {
      if (!field) continue;
      const characters = Array.from(oneLine(field));
      const at = indexOf(characters.map(folded), needle);
      if (at !== -1) return around(characters, at, needle.length);
    }
  const last = conversation.lastMessage
    ? oneLine(conversation.lastMessage)
    : "";
  return last ? around(Array.from(last), 0, 0) : null;
}
