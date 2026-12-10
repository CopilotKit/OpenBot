import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  IconCheck,
  IconCopy,
  IconDownload,
  IconGitCompare,
} from "@/components/icons";
import { byPosition } from "@/components/gallery/positions";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { statusFill } from "@/components/ui/status-tint";
import {
  type DiffFile,
  type DiffRow,
  type ParsedDiff,
  parseUnifiedDiff,
} from "@/lib/unified-diff";
import { cn } from "@/lib/utils";
import { Folded } from "./coding-tool-cards";

/**
 * A unified diff, drawn as a diff wherever one reaches the conversation: a fenced ```diff block in a
 * Bot's words, a .diff or .patch file a Bot sent or a person attached, and a plain text file whose
 * text is a diff (lib/unified-diff.ts says what counts).
 *
 * WHAT THE LEADERS SHOW, AND WHAT THIS TAKES FROM THEM (2026-12-09). Claude Code's /diff, Codex's
 * review pane, VS Code's Copilot edits and Cursor's review each list the files changed with the lines
 * added and removed, tint added lines green and removed lines red, and fold what is long. GitHub's
 * files view numbers each line on both sides and shows each hunk's `@@` header. So: a header with the
 * file and its +N −M, rows tinted with the app's own `success` and `destructive` tints (as a coding
 * Bot's edit already is, `DiffCard` in coding-tool-cards.tsx), the old and new line numbers where the
 * diff gives them, hunk headers in muted type, a fold after the first rows, and Copy and Download.
 *
 * Keyed on the content only, never on which Bot or engine wrote it: a stock AG-UI agent's ```diff is
 * drawn exactly as a built-in Bot's.
 */

/** Rows shown before the fold, as a Bot's edit folds (`DiffCard`) but with room for a hunk or two. */
const DIFF_ROWS = 20;

const ROW_TONES = {
  add: "bg-success/10",
  del: statusFill.destructive,
  same: "",
} as const;

const MARK_TONES = {
  add: "text-success",
  del: "text-destructive",
  same: "text-muted-foreground",
} as const;

const MARKS = { add: "+", del: "−", same: "" } as const;

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** The file's own name, which is what a person scans for; the whole path is its tooltip. */
function nameOf(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

/** What the header calls a diff: its one file, how many files, or "diff" for one that names none. */
export function diffTitle(diff: ParsedDiff): { title: string; path?: string } {
  const named = diff.files.filter((file) => file.path);
  if (diff.files.length > 1)
    return { title: plural(diff.files.length, "file", "files") };
  const [file] = named;
  return file
    ? { title: nameOf(file.path), path: file.path }
    : { title: "diff" };
}

/** The name a diff downloads as: its one file's, or `changes`, as a .diff. */
function downloadName(diff: ParsedDiff): string {
  const named = diff.files.filter((file) => file.path);
  const only = named.length === 1 ? nameOf(named[0]?.path ?? "") : "";
  return `${only || "changes"}.diff`;
}

/** +N −M, each in its colour, with the words for a screen reader. */
export function DiffCounts({
  added,
  removed,
}: {
  added: number;
  removed: number;
}) {
  if (!added && !removed) return null;
  return (
    <span className="flex shrink-0 gap-1.5 font-mono text-xs">
      {added ? (
        <span className={MARK_TONES.add}>
          +{added}
          <span className="sr-only">
            {" "}
            {added === 1 ? "line" : "lines"} added
          </span>
        </span>
      ) : null}
      {removed ? (
        <span className={MARK_TONES.del}>
          −{removed}
          <span className="sr-only">
            {" "}
            {removed === 1 ? "line" : "lines"} removed
          </span>
        </span>
      ) : null}
    </span>
  );
}

/** Copy the diff as text. The icon turns to a tick for a moment, and a screen reader hears so. */
export function CopyDiffButton({
  text,
  className,
  outlined = false,
}: {
  text: string;
  className?: string;
  /** Beside a file's outlined Download, as one of its pair; in a frame's header, a quiet icon. */
  outlined?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <>
      <Button
        aria-label="Copy diff"
        className={className}
        onClick={() => {
          void navigator.clipboard?.writeText(text).then(
            () => {
              setCopied(true);
              clearTimeout(timer.current);
              timer.current = setTimeout(() => setCopied(false), 2000);
            },
            () => undefined,
          );
        }}
        size={outlined ? "icon-sm" : "icon-xs"}
        variant={outlined ? "outline" : "ghost"}
      >
        {copied ? <IconCheck /> : <IconCopy />}
      </Button>
      <output aria-live="polite" className="sr-only">
        {copied ? "Copied" : ""}
      </output>
    </>
  );
}

/** Save the diff as a .diff file, made here from its text. */
function DownloadDiffButton({ text, name }: { text: string; name: string }) {
  return (
    <Button
      aria-label={`Download ${name}`}
      className="text-muted-foreground hover:text-foreground"
      onClick={() => {
        const url = URL.createObjectURL(
          new Blob([text], { type: "text/x-diff" }),
        );
        const link = document.createElement("a");
        link.href = url;
        link.download = name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 0);
      }}
      size="icon-xs"
      variant="ghost"
    >
      <IconDownload />
    </Button>
  );
}

/** How wide a gutter is for line numbers of this many digits, on the spacing scale. */
function gutterWidth(largest: number): string {
  const digits = String(largest).length;
  return digits <= 2
    ? "w-7"
    : digits <= 3
      ? "w-9"
      : digits <= 4
        ? "w-10"
        : "w-12";
}

/** A file's own header, inside a diff of several: its path, what happened to it, and its counts. */
function FileHeader({ file }: { file: DiffFile }) {
  const status =
    file.status === "added"
      ? "New file"
      : file.status === "deleted"
        ? "Deleted"
        : file.status === "renamed" && file.from
          ? `Renamed from ${nameOf(file.from)}`
          : undefined;
  return (
    <div
      className="flex min-w-0 items-center gap-2 border-border border-b bg-muted px-3 py-1"
      data-diff-row="file"
    >
      <span className="min-w-0 flex-1 truncate font-medium" title={file.path}>
        {file.path || "diff"}
      </span>
      {status ? (
        <span className="shrink-0 text-muted-foreground">{status}</span>
      ) : null}
      <DiffCounts added={file.added} removed={file.removed} />
    </div>
  );
}

/** One line of a diff: its numbers, its mark, and its text, tinted by what happened to it. */
function Row({
  row,
  gutter,
}: {
  row: DiffRow;
  /** The gutters' width, or undefined for a diff with no line numbers. */
  gutter: string | undefined;
}) {
  if (row.kind === "hunk")
    return (
      <div
        className="bg-muted/50 px-3 text-muted-foreground whitespace-pre"
        data-diff-row="hunk"
      >
        {row.text}
      </div>
    );
  const number = cn(
    gutter,
    "shrink-0 select-none pr-1 text-right text-muted-foreground tabular-nums",
  );
  return (
    <div className={cn("flex", ROW_TONES[row.kind])} data-diff-row={row.kind}>
      {gutter ? (
        <>
          <span aria-hidden className={number}>
            {row.oldLine ?? ""}
          </span>
          <span aria-hidden className={number}>
            {row.newLine ?? ""}
          </span>
        </>
      ) : null}
      <span
        aria-hidden
        className={cn(
          "w-5 shrink-0 select-none text-center",
          MARK_TONES[row.kind],
        )}
      >
        {MARKS[row.kind]}
      </span>
      <span className="flex-1 whitespace-pre pr-3">
        {row.kind === "same" ? null : (
          <span className="sr-only">
            {row.kind === "add" ? "Added: " : "Removed: "}
          </span>
        )}
        {row.text || " "}
      </span>
    </div>
  );
}

/**
 * The diff's rows: each file's header when there are several, each hunk's header, and every line with
 * its numbers and its mark. A file's header stays in view; its lines keep their indentation and scroll
 * sideways under it, as a code block's do, in a box as wide as the longest line, so a tinted row is
 * tinted all the way across. Folded after the first rows, counting the headers.
 */
export function DiffBody({
  diff,
  limit = DIFF_ROWS,
}: {
  diff: ParsedDiff;
  /** Rows before the fold; `Infinity` for none. */
  limit?: number;
}) {
  const several = diff.files.length > 1;
  const total = diff.files.reduce(
    (sum, file) => sum + file.rows.length + (several ? 1 : 0),
    0,
  );
  let largest = 0;
  for (const file of diff.files)
    for (const row of file.rows)
      if (row.kind !== "hunk")
        largest = Math.max(largest, row.oldLine ?? 0, row.newLine ?? 0);
  const gutter = largest > 0 ? gutterWidth(largest) : undefined;
  if (total === 0) return null;
  return (
    <Folded limit={Number.isFinite(limit) ? limit : total} total={total}>
      {(shown) => {
        let left = shown;
        return (
          <div className="font-mono text-xs leading-5">
            {/* Files and rows never move or reorder: the diff is drawn from one text. */}
            {byPosition(diff.files).map(({ item: file, key }) => {
              if (left <= 0) return null;
              if (several) left -= 1;
              const rows = file.rows.slice(0, Math.max(0, left));
              left -= rows.length;
              return (
                <div key={key}>
                  {several ? <FileHeader file={file} /> : null}
                  {rows.length ? (
                    <div className="overflow-x-auto">
                      <div
                        className={cn("w-max min-w-full", !several && "py-1")}
                      >
                        {byPosition(rows).map(({ item: row, key: at }) => (
                          <Row gutter={gutter} key={at} row={row} />
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        );
      }}
    </Folded>
  );
}

/**
 * A diff in its frame: a fenced code block's frame, headed by the file it changes, its +N −M, and
 * Copy and Download, with the rows under it. For a ```diff in a Bot's words, and for a diff file
 * opened full size.
 *
 * THE CODE BLOCK'S OWN FRAME, NAMED AS STREAMDOWN NAMES ITS PARTS. Drawn as `CodingFrame` draws one
 * (Streamdown's sidebar-coloured block, its header, and the body on the page's background), and
 * marked with Streamdown's `data-streamdown` names, so the one rule that draws a reply's code block
 * on a single surface (styles.css, `[data-reply-prose]`) draws this one the same: a diff in a reply
 * sits beside the Python block above it as one of the same family.
 */
export function DiffFrame({
  text,
  diff = parseUnifiedDiff(text),
  limit,
  aside,
}: {
  text: string;
  diff?: ParsedDiff;
  limit?: number;
  /** In place of the Download made from the text, for a file that has its own. */
  aside?: ReactNode;
}) {
  const { title, path } = diffTitle(diff);
  return (
    <Card className="my-1.5 w-full min-w-0 p-2">
      <section
        aria-label={path ? `Diff of ${path}` : "Diff"}
        className="flex min-w-0 flex-col gap-2"
        data-streamdown="code-block"
      >
        {/* The design's code module, as the terminal's block (computer/terminal-block.tsx). */}
        <header
          className="flex h-12 min-w-0 items-center gap-3 px-3 text-sm"
          data-streamdown="code-block-header"
        >
          <IconGitCompare
            aria-hidden
            className="size-5 shrink-0 text-muted-foreground"
          />
          <span className="min-w-0 flex-1 truncate font-mono" title={path}>
            {title}
          </span>
          <DiffCounts added={diff.added} removed={diff.removed} />
          <span className="flex shrink-0 items-center">
            <CopyDiffButton
              className="text-muted-foreground hover:text-foreground"
              text={text}
            />
            {aside ?? (
              <DownloadDiffButton name={downloadName(diff)} text={text} />
            )}
          </span>
        </header>
        <div
          className="min-w-0 overflow-hidden rounded-lg border border-border bg-background"
          data-streamdown="code-block-body"
        >
          <DiffBody diff={diff} limit={limit} />
        </div>
      </section>
    </Card>
  );
}

/**
 * Streamdown's renderer for a fenced block in the diff language (`diff`, `patch`, `udiff`), and for an
 * unlabelled one whose text has a diff's shape (`rehypeDiffFences` in lib/markdown.tsx). Drawn while
 * it streams, from whatever has arrived: the reader never throws on a diff cut short.
 */
export function DiffCodeBlock({ code }: { code: string }) {
  const text = code.replace(/\n$/, "");
  return <DiffFrame text={text} />;
}
