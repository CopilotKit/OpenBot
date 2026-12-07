/*
 * THE EMAIL ADDRESSES IN A BOT'S WORDS, FOUND WITHOUT A LOOKBEHIND.
 *
 * GitHub-flavoured Markdown links an address it finds in text (`dana@northwind.test`). Its
 * mdast-util-gfm-autolink-literal finds one with
 *
 *   /(?<=^|\s|\p{P}|\p{S})([-.\w+]+)@([-\w]+(?:\.[-\w]+)+)/gu
 *
 * on every reply, and Safari reads a lookbehind only from 16.4: in Safari 16.0 to 16.3, and in
 * OpenBot Desktop on macOS before 13.3, every reply in Markdown and every document failed to draw.
 * Its newer releases use more lookbehinds, not fewer. So the build gives it this instead
 * (`lookbehindFreeEmailLinks` in app/vite.config.ts): a regular expression whose `exec` finds the same
 * match from the same `lastIndex`, which is all mdast-util-find-and-replace asks of it. Leaving the
 * lookbehind out alone would find the same addresses, but try every character of a long word
 * (a key, a hash) to the word's end: seconds on a long one. This tries only where the lookbehind
 * would, the start or after a space, punctuation or a symbol, as quickly.
 *
 * app/tests/older-safari-same-words.test.ts holds it to the original's matches.
 */

/** An address from where it starts, as the original matches it after its lookbehind. */
const ADDRESS = /([-.\w+]+)@([-\w]+(?:\.[-\w]+)+)/uy;
/** What an address may start after: the original's lookbehind, one character. */
const BOUNDARY = /^(?:\s|\p{P}|\p{S})$/u;
/** What an address starts with. */
const FIRST = /[-.\w+]/;

/** Whether the original's lookbehind holds at `at`: the start, or after a space, punctuation or a symbol. */
function boundaryBefore(text: string, at: number): boolean {
  if (at === 0) return true;
  // The character before, a whole code point, as a lookbehind in `u` mode reads it.
  const low = text.charCodeAt(at - 1);
  const pair =
    at >= 2 &&
    low >= 0xdc00 &&
    low <= 0xdfff &&
    text.charCodeAt(at - 2) >= 0xd800 &&
    text.charCodeAt(at - 2) <= 0xdbff;
  return BOUNDARY.test(text.slice(pair ? at - 2 : at - 1, at));
}

export class EmailAfterBoundary extends RegExp {
  constructor() {
    super(ADDRESS.source, "gu");
  }

  override exec(input: string): RegExpExecArray | null {
    const text = String(input);
    for (let at = this.lastIndex; at < text.length; at++) {
      if (!FIRST.test(text.charAt(at)) || !boundaryBefore(text, at)) continue;
      ADDRESS.lastIndex = at;
      const match = ADDRESS.exec(text);
      if (match) {
        this.lastIndex = at + match[0].length;
        return match;
      }
    }
    this.lastIndex = 0;
    return null;
  }
}

/** The finder mdast-util-gfm-autolink-literal is built with in place of its lookbehind. */
export function emailAfterBoundary(): RegExp {
  return new EmailAfterBoundary();
}
