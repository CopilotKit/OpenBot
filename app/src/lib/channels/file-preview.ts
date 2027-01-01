import { mediaTypeOf } from "@openbot/shared/attachments";

/**
 * HOW A FILE IS SHOWN WHEN SOMEBODY PRESSES VIEW, by what it is.
 *
 * The leaders put a file in the conversation as a card with two separate actions: open it to look
 * at it in the app, and download it (ChatGPT, Gemini, Google Drive, Slack). What opens depends on the
 * kind, and every one of them shows a picture, a PDF and plain text in place, and says "no preview"
 * with a Download for the rest (Drive's "No preview available"). So:
 *
 * - `image`: the picture.
 * - `pdf`: its pages, drawn by PDF.js. Not the browser's own viewer: iOS Safari draws only the first
 *   page of a PDF in a frame (WebKit bug 253671), and opening the file itself on an iPhone's Home
 *   Screen app is the trap `save-on-phone.ts` exists to avoid.
 * - `table`: a CSV or TSV as a table, as Drive and Slack show one.
 * - `markdown`: drawn as the Bot's words are.
 * - `code`: any other text (code, JSON, YAML, logs, an HTML page's source), in a code block. An HTML
 *   file is shown as its source and never run, as the server never serves one as a page.
 * - `none`: Word, Excel, PowerPoint and anything else a browser can't draw. The viewer says so, with
 *   the file's Download (which on an iPhone opens the share sheet, where Quick Look and the person's
 *   own apps open it).
 */
export type FilePreview =
  | "image"
  | "pdf"
  | "table"
  | "markdown"
  | "code"
  | "none";

/** The extensions read as text whatever type the server gave (it gives most code `text/plain`). */
const TEXT_EXTENSIONS = new Set([
  "txt",
  "log",
  "md",
  "markdown",
  "csv",
  "tsv",
  "json",
  "jsonl",
  "yaml",
  "yml",
  "toml",
  "xml",
  "html",
  "htm",
  "css",
  "js",
  "mjs",
  "cjs",
  "jsx",
  "ts",
  "tsx",
  "py",
  "rb",
  "go",
  "rs",
  "java",
  "kt",
  "swift",
  "c",
  "h",
  "cc",
  "cpp",
  "hpp",
  "cs",
  "php",
  "sh",
  "bash",
  "zsh",
  "sql",
  "ini",
  "cfg",
  "conf",
  "env",
  "diff",
  "patch",
]);

/** Types that are text though they don't start with `text/`. */
const TEXT_TYPES = new Set([
  "application/json",
  "application/x-ndjson",
  "application/xml",
  "application/yaml",
  "application/x-yaml",
  "application/toml",
  "application/x-sql",
  "application/x-sh",
  "application/javascript",
  "application/typescript",
]);

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/** How a file with this type and name is shown in the viewer. */
export function filePreviewOf(mimeType: string, name: string): FilePreview {
  const type = mediaTypeOf(mimeType || "").toLowerCase();
  const extension = extensionOf(name);
  if (type.startsWith("image/")) return "image";
  if (type === "application/pdf" || (!type && extension === "pdf"))
    return "pdf";
  const text =
    type.startsWith("text/") ||
    TEXT_TYPES.has(type) ||
    ((type === "" || type === "application/octet-stream") &&
      TEXT_EXTENSIONS.has(extension));
  if (!text) return "none";
  if (
    type === "text/csv" ||
    type === "text/tab-separated-values" ||
    extension === "csv" ||
    extension === "tsv"
  )
    return "table";
  if (
    type === "text/markdown" ||
    extension === "md" ||
    extension === "markdown"
  )
    return "markdown";
  return "code";
}

/** The language a code block names for a file, from its extension (`py`, `json`), or none. */
export function codeLanguageOf(name: string): string {
  const extension = extensionOf(name);
  const named: Record<string, string> = {
    htm: "html",
    yml: "yaml",
    mjs: "js",
    cjs: "js",
    patch: "diff",
    txt: "",
    log: "",
  };
  const language = extension in named ? named[extension] : extension;
  return language && /^[a-z0-9+#-]+$/.test(language) ? language : "";
}

/**
 * The largest text file drawn in the viewer: a megabyte, the most a person may attach as text. A Bot's
 * larger log or export is offered as a download instead of locking up a phone's tab.
 */
export const LARGEST_TEXT_SHOWN = 1024 * 1024;

/** The most rows of a table drawn; the rest are a download away, and the viewer says so. */
export const MOST_TABLE_ROWS = 500;

/** The most columns of a table drawn, as the design's preview caps them (`textPreview`). */
export const MOST_TABLE_COLUMNS = 50;

/** The most pages of a PDF drawn; the rest are a download away, and the viewer says so. */
export const MOST_PDF_PAGES = 50;

/**
 * Text as a Markdown code block that no line of it can close: the fence is one backtick longer than
 * the longest run of backticks in the text (CommonMark's rule for a fence).
 */
export function fencedCode(text: string, language: string): string {
  const longest = Math.max(
    0,
    ...[...text.matchAll(/`+/g)].map((run) => run[0].length),
  );
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${language}\n${text.replace(/\n$/, "")}\n${fence}`;
}
