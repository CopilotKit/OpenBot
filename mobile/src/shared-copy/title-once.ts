/**
 * Written by scripts/generate-mobile-shared.ts from shared/title-once.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * A card says its title once. The line under an approval's title (a settings change's summary, in
 * every place the card is drawn: the conversation, the decision dock, Inbox, the phone) leaves out a
 * first sentence that only says the title again, and keeps what it adds.
 *
 * FOUND IN THE END-TO-END TEST (1 Jan 2027): the stop-all card read "Stop 2 jobs in this conversation" as its
 * title, then "Stop 2 jobs in this conversation. What each finished stays done" under it. The title
 * is the action in the one phrase every surface reads (shared/tool-name.ts `approvalPhrase`), and
 * the server's summary for the same change opens with the same words. Any tool whose summary opens
 * with its own action does the same, so the rule is here, once, for every kind of approval and every
 * Bot, built-in or connected, rather than in each tool's body.
 *
 * An alert's title says what will happen; the text under it says what the title doesn't (Apple,
 * Human Interface Guidelines, Alerts; "Writing Great Alerts", WWDC 2017).
 *
 * Words are compared without case, quotes or spacing, so "Delete the goal “Ship 1.3”" matches
 * "delete the goal "Ship 1.3"". A line that goes on in the same sentence ("Stop 2 jobs in this
 * conversation and its routines") says more than the title, and is kept whole. A title that names the
 * Bot first ("Scout wants to stop 2 jobs…") is matched by the phrase it ends with.
 *
 * Copied word for word to the phone (scripts/generate-mobile-shared.ts): it imports nothing.
 */

/** A word, with the position it starts and ends at in its text. */
type Word = { text: string; start: number; end: number };

const WORD = /[\p{L}\p{N}]+/gu;

function wordsOf(text: string): Word[] {
  return [...text.matchAll(WORD)].map((match) => ({
    text: match[0].toLocaleLowerCase(),
    start: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length,
  }));
}

/** What ends a sentence or a clause that stands alone: the title was said, and something else starts. */
const SAID = /[.!?:;—–]/;

/**
 * `line` without a first sentence that says `title` again: what it adds, starting with a capital, or
 * "" when it adds nothing. `line` as it is when it doesn't open with the title. Pass the action's
 * phrase (`approvalPhrase`) as `title`: a heading that names the Bot first ("Scout wants to stop 2
 * jobs…", the phone's) says the same action.
 */
export function withoutTitle(title: string, line: string): string {
  const heading = wordsOf(title);
  if (heading.length === 0) return line;
  const words = wordsOf(line);
  if (words.length < heading.length) return line;
  for (let at = 0; at < heading.length; at++)
    if (words[at]?.text !== heading[at]?.text) return line;
  const last = words[heading.length - 1];
  if (!last) return line;
  const next = words[heading.length];
  if (!next) return "";
  const between = line.slice(last.end, next.start);
  // It goes on in the same sentence: it says more than the title.
  if (!SAID.test(between)) return line;
  // An opening quote or bracket before the next word stays with it.
  const opener = /[“"'‘([]\s*$/u.exec(between)?.[0].trim() ?? "";
  const kept = `${opener}${line.slice(next.start).trim()}`;
  return kept.charAt(0).toLocaleUpperCase() + kept.slice(1);
}
