/*
 * The one line a task says under its title, wherever it is listed: the Needs you board, a Bot's
 * Activity page and the task list. The server hands over the Bot's own closing words, which are
 * Markdown and can be the last row of a table or a note of where the answer came from. A row is one
 * line of plain text, so the marks come off here, and a line that says nothing about the task is
 * left out: the title and the status stand on their own.
 */

/** A line that only says where an answer came from: "Source: …", "References - …". */
const FOOTNOTE = /^(?:sources?|references?|citations?)\s*[:：\-–]/i;

/**
 * What names a source rather than saying something: a Markdown link (one cut short where the line
 * was cut too), an address, a numbered citation ("[2]") or a model's citation mark ("【4†source】").
 */
const SOURCE_MARKS = [
  /!?\[[^\]]*\]\((?:[^()]|\([^)]*\))*\)/g,
  /!?\[[^\]]*\]\([^)\s]*…?$/,
  /!?\[[^\]]*\]\[[^\]]*\]/g,
  /<https?:\/\/[^>\s]+>/g,
  /https?:\/\/\S+/g,
  /\[\d+\]/g,
  /【[^】]*】/g,
];

/**
 * Whether a line is only a list of sources: every word in it is a link's, an address or a citation,
 * with nothing between them but punctuation. "[The Seattle Times](…); [KING 5](…)" names where an
 * answer came from and says nothing it found. A sentence that cites a source has words of its own.
 */
function onlySources(said: string): boolean {
  let named = false;
  let rest = said;
  for (const mark of SOURCE_MARKS)
    rest = rest.replace(mark, () => {
      named = true;
      return " ";
    });
  return named && !/[\p{L}\p{N}]/u.test(rest);
}

/** A table's rule under its heading: `| --- | :--: |`. */
const TABLE_RULE = /^:?-{2,}:?$/;

/**
 * A table row cut at each `|` that is not escaped (`\|`), read character by character rather than
 * with a lookbehind, which Safari reads only from 16.4 (app/tests/older-safari-build.test.ts).
 */
export function cellsOf(row: string): string[] {
  const cells: string[] = [];
  let start = 0;
  for (let at = 0; at < row.length; at++) {
    if (row[at] !== "|" || row[at - 1] === "\\") continue;
    cells.push(row.slice(start, at));
    start = at + 1;
  }
  cells.push(row.slice(start));
  return cells;
}

/** One row of a Markdown table as a sentence would say it: "Begins: Columbia Lake". */
function tableRow(line: string): string | null {
  const row = line.trim();
  if (!row.startsWith("|") && !row.endsWith("|")) return null;
  const cells = cellsOf(row)
    .map((cell) => cell.trim())
    .filter(Boolean);
  if (cells.length === 0 || cells.every((cell) => TABLE_RULE.test(cell)))
    return "";
  const [first, ...rest] = cells;
  return rest.length ? `${first}: ${rest.join(", ")}` : (first ?? "");
}

/**
 * Underscores that close emphasis: after a character that is not a space, before the end or a
 * character that is not a letter or a number. The character before is matched and put back, rather
 * than looked behind at, which Safari reads only from 16.4 (app/tests/older-safari-build.test.ts).
 */
export const CLOSING_UNDERSCORES = /(\S)_+(?=$|[^\p{L}\p{N}])/gu;

/** Markdown's marks taken off one line, leaving the words. */
function withoutMarks(line: string): string {
  return (
    line
      // An image says nothing in a line of text; a link keeps the words it was on.
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[([^\]]*)\]\((?:[^()]|\([^)]*\))*\)/g, "$1")
      .replace(/\[([^\]]*)\]\[[^\]]*\]/g, "$1")
      // A link the line was cut inside keeps its words too: the address is not something to read.
      .replace(/\[([^\]]*)\]\([^)\s]*…?$/, "$1…")
      .replace(/\[([^\]]*)$/, "$1")
      .replace(/<(https?:\/\/[^>\s]+)>/g, "$1")
      .replace(/<\/?[a-z][^>]*>/gi, "")
      // A heading, a quote, a list item or a task box at the start of the line.
      .replace(/^\s*(?:#{1,6}|>+|[-*+•]|\d+[.)])\s+/, "")
      .replace(/^\[[ xX]\]\s+/, "")
      // What was struck through was taken back, so it is not said.
      .replace(/~~[^~]*~~\s*/g, "")
      // Emphasis and code. An underscore inside a word is part of the word.
      .replace(/`+/g, "")
      .replace(/\*+|~~/g, "")
      .replace(/(^|[^\p{L}\p{N}])_+(?=\S)/gu, "$1")
      .replace(CLOSING_UNDERSCORES, "$1")
      .replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, "$1")
      .replace(/\s+/g, " ")
      .trim()
  );
}

/**
 * A task's line as plain text, or null when it has nothing to say about the task.
 *
 * Left out, not shown: a line with no words in it (a table's rule, a row of marks), a note of where
 * the answer came from, which is a footnote to a result the row does not hold, and a line that is
 * only a list of sources or citations. The row then stands on its title and status.
 */
export function taskLine(said: string | null | undefined): string | null {
  if (said && onlySources(said)) return null;
  const lines = (said ?? "")
    .split("\n")
    .map((line) => withoutMarks(tableRow(line) ?? line))
    .filter((line) => /[\p{L}\p{N}]/u.test(line));
  const text = lines.join(" ").trim();
  if (!text || FOOTNOTE.test(text)) return null;
  return text;
}
