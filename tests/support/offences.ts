/**
 * WHAT A GUARD REPORTS: EVERY OFFENDER, NOT ONLY THE FIRST.
 *
 * A guard that reads the tree and asserts inside its loop stops at the first file that breaks its
 * rule: a builder fixes that one, runs it again, and meets the next, one run per offender. Each
 * guard gathers what breaks its rule here instead and fails once, with the whole list, sorted, one
 * offender a line as `file:line: rule`, so one run shows all there is to fix.
 */

export type Offence = {
  /** The file, from the root the guard reads from. */
  file: string;
  /** The line the offence starts on; left out where the rule is about the file as a whole. */
  line?: number;
  /** What breaks the rule, and what to do instead. */
  rule: string;
};

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Every offence, one a line, `file:line: rule`, sorted by file, then line, then rule. */
export function offenceList(offences: Iterable<Offence>): string[] {
  return [...offences]
    .sort(
      (a, b) =>
        byText(a.file, b.file) ||
        (a.line ?? 0) - (b.line ?? 0) ||
        byText(a.rule, b.rule),
    )
    .map(
      ({ file, line, rule }) =>
        `${file}${line === undefined ? "" : `:${line}`}: ${rule}`,
    );
}

/** The line, counted from 1, that `index` in `text` falls on. */
export function lineAt(text: string, index: number): number {
  return text.slice(0, index).split("\n").length;
}

/** The line of each match of `pattern` (global) in `text`. */
export function linesOf(text: string, pattern: RegExp): number[] {
  return [...text.matchAll(pattern)].map((match) =>
    lineAt(text, match.index ?? 0),
  );
}
