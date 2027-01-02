/**
 * A unified diff, read for drawing: its files, their hunks, and each line with the line numbers it
 * has in the old and the new file.
 *
 * WHY NOT `parsePatch` FROM `diff` (jsdiff), WHICH THE APP ALREADY HAS. It reads a patch to apply it,
 * so it is strict, and what a conversation draws is rarely a patch a tool could apply. Probed against
 * `diff` 9.0.0: a fenced block of `-`/`+` lines with no `@@` header (the way a model most often writes
 * one) gave no hunks at all; a hunk whose header counts disagree with its lines, which a model writes
 * as often as not, threw ("Hunk at line 5 contained invalid line"); and a diff still arriving, cut
 * mid-hunk, threw too ("Added line count did not match"). Each would have drawn nothing. So this
 * reads leniently, line by line, the way a diff viewer does, and never throws: a line it does not know
 * inside a hunk is an unchanged one, and line numbers are given only when a hunk header gave a start.
 */

export type DiffLineKind = "add" | "del" | "same";

export type DiffRow =
  | {
      kind: DiffLineKind;
      text: string;
      /** The line's number in the file before the change, when a hunk header gave one. */
      oldLine?: number;
      /** The line's number in the file after it. */
      newLine?: number;
    }
  /** A hunk's header, `@@ -12,7 +12,9 @@ function name`, as written. */
  | { kind: "hunk"; text: string };

export type DiffFile = {
  /** The path the change names, the new one for a rename; empty for a diff that names none. */
  path: string;
  /** The path before, when it differs (a rename). */
  from?: string;
  status: "changed" | "added" | "deleted" | "renamed";
  rows: DiffRow[];
  added: number;
  removed: number;
};

export type ParsedDiff = {
  files: DiffFile[];
  added: number;
  removed: number;
};

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
/**
 * A `diff --git` line that names one path twice, as every change but a rename does. Git does not quote
 * a path for its spaces, so where the second one starts is told by the two being the same.
 */
const GIT_HEADER_SAME = /^diff --git "?(?:a\/)?(.+?)"? "?(?:b\/)?\1"?$/;
const GIT_HEADER = /^diff --git (?:"?a\/)?(.+?)"? (?:"?b\/)?(.+?)"?$/;

/** A path as a header writes it: without `a/` or `b/`, a timestamp after a tab, or quotes. */
function pathOf(header: string): string {
  const path = header.split("\t")[0]?.trim().replace(/^"|"$/g, "") ?? "";
  return path === "/dev/null" ? path : path.replace(/^[ab]\//, "");
}

/**
 * Whether text has the shape of a unified diff: a `diff --git` line, a `---` line with a `+++` line
 * under it, or a hunk header. A run of `-` and `+` lines alone is not enough, since a list in
 * Markdown starts its lines the same way.
 */
export function looksLikeUnifiedDiff(text: string): boolean {
  const lines = text.split(/\r?\n/);
  return lines.some(
    (line, index) =>
      line.startsWith("diff --git ") ||
      HUNK.test(line) ||
      (line.startsWith("--- ") && (lines[index + 1] ?? "").startsWith("+++ ")),
  );
}

/** Every file and line of a unified diff, read leniently (see the top of this file). Never throws. */
export function parseUnifiedDiff(text: string): ParsedDiff {
  const files: DiffFile[] = [];
  let file: DiffFile | undefined;
  /** Where the next old and new line are numbered from, once a hunk header has said. */
  let oldLine: number | undefined;
  let newLine: number | undefined;
  /** How many lines the hunk header said are still to come, on each side. */
  let oldLeft = 0;
  let newLeft = 0;

  const start = (path = "", from?: string): DiffFile => {
    file = { path, status: "changed", rows: [], added: 0, removed: 0 };
    if (from !== undefined && from !== path) {
      file.from = from;
      file.status = "renamed";
    }
    files.push(file);
    oldLine = undefined;
    newLine = undefined;
    oldLeft = 0;
    newLeft = 0;
    return file;
  };
  const current = () => file ?? start();
  /** Still in the hunk its header counted, so a `---` or `diff` line is a changed line, not a header. */
  const inCountedHunk = () => oldLeft > 0 || newLeft > 0;
  /** Before any line of a file's own, where its header's lines belong. */
  const inHeader = () => file !== undefined && file.rows.length === 0;

  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  // The line ending after the last line is not a line.
  if (lines.at(-1) === "") lines.pop();

  for (const [index, line] of lines.entries()) {
    if (!inCountedHunk()) {
      const same = GIT_HEADER_SAME.exec(line);
      if (same) {
        start(same[1]);
        continue;
      }
      const git = GIT_HEADER.exec(line);
      if (git) {
        // A changed file names one path twice; a renamed one names two.
        start(pathOf(git[2] ?? ""), pathOf(git[1] ?? ""));
        continue;
      }
      if (
        line.startsWith("--- ") &&
        (lines[index + 1] ?? "").startsWith("+++ ")
      ) {
        const from = pathOf(line.slice(4));
        const to = pathOf((lines[index + 1] ?? "").slice(4));
        // After `diff --git`, these name the same file; otherwise they start one.
        const target = inHeader() ? (file as DiffFile) : start();
        if (to === "/dev/null") {
          target.path = from;
          target.status = "deleted";
        } else {
          target.path = to;
          if (from === "/dev/null") target.status = "added";
          else if (from !== to) {
            target.from = from;
            target.status = "renamed";
          }
        }
        continue;
      }
      if (line.startsWith("+++ ") && lines[index - 1]?.startsWith("--- "))
        continue;
      if (inHeader()) {
        if (line.startsWith("new file mode")) {
          (file as DiffFile).status = "added";
          continue;
        }
        if (line.startsWith("deleted file mode")) {
          (file as DiffFile).status = "deleted";
          continue;
        }
        // A rename's own lines name each path alone, so a space in one is never read as its end.
        const rename = /^rename (from|to) "?(.+?)"?$/.exec(line);
        if (rename) {
          const target = file as DiffFile;
          if (rename[1] === "from") target.from = rename[2];
          else target.path = rename[2] ?? "";
          target.status = "renamed";
          continue;
        }
        if (
          /^(index |similarity index|dissimilarity index|copy (from|to) |old mode|new mode|Binary files )/.test(
            line,
          )
        )
          continue;
      }
    }

    // A hunk header starts a hunk even where the last one's counts were wrong: no line of code in a
    // diff starts with `@@ -`, since every one starts with its mark.
    const hunk = HUNK.exec(line);
    if (hunk) {
      const at = current();
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[3]);
      oldLeft = hunk[2] === undefined ? 1 : Number(hunk[2]);
      newLeft = hunk[4] === undefined ? 1 : Number(hunk[4]);
      at.rows.push({ kind: "hunk", text: line });
      continue;
    }
    // "\ No newline at end of file" is about the patch, not the code.
    if (line.startsWith("\\")) continue;

    const at = current();
    const mark = line.charAt(0);
    const kind: DiffLineKind =
      mark === "+" ? "add" : mark === "-" ? "del" : "same";
    // A context line keeps its text after the space; a line with no mark at all is kept whole.
    const body =
      mark === "+" || mark === "-" || mark === " " ? line.slice(1) : line;
    const row: DiffRow = { kind, text: body };
    if (kind !== "add" && oldLine !== undefined) {
      row.oldLine = oldLine;
      oldLine += 1;
      oldLeft = Math.max(0, oldLeft - 1);
    }
    if (kind !== "del" && newLine !== undefined) {
      row.newLine = newLine;
      newLine += 1;
      newLeft = Math.max(0, newLeft - 1);
    }
    if (kind === "add") at.added += 1;
    if (kind === "del") at.removed += 1;
    at.rows.push(row);
  }

  return {
    files,
    added: files.reduce((sum, each) => sum + each.added, 0),
    removed: files.reduce((sum, each) => sum + each.removed, 0),
  };
}

/** The extensions a diff file goes by. */
const DIFF_NAME = /\.(diff|patch)(\.txt)?$/i;

/**
 * Whether a file is one to read as a diff before looking at its bytes: served as a diff, or named one,
 * a `.diff.txt` among them (the name a Bot gave its diff when it believed a `.diff` would be refused).
 */
export function isDiffFile(
  name: string,
  mimeType: string | undefined,
): boolean {
  return (
    (mimeType ?? "").toLowerCase().split(";")[0]?.trim() === "text/x-diff" ||
    DIFF_NAME.test(name)
  );
}

/**
 * Whether a text file may be a diff that only its bytes can tell: a plain text file. Any other kind
 * of text (CSV, JSON, Markdown, code) is what its type says.
 */
export function mayBeDiffText(
  name: string,
  mimeType: string | undefined,
): boolean {
  if (isDiffFile(name, mimeType)) return true;
  return (mimeType ?? "").toLowerCase().split(";")[0]?.trim() === "text/plain";
}
