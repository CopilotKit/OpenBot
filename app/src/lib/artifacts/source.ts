import { structuredPatch } from "diff";

/** One file of a version's source, as the Code or Source tab shows it. */
export type SourceFile = { name: string; text: string; language: string };

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

function languageOf(name: string): string {
  const extension = name.split(".").pop()?.toLowerCase() ?? "";
  if (["ts", "tsx", "js", "jsx", "mjs"].includes(extension)) return "tsx";
  if (["html", "htm"].includes(extension)) return "html";
  if (extension === "css") return "css";
  if (extension === "json") return "json";
  if (extension === "md") return "markdown";
  return "text";
}

/**
 * What a version is written in: a document's Markdown, a diagram's Mermaid or SVG, a page's files
 * (its entry first), and a deck's, a dashboard's or a sheet's JSON. The same text the diff compares.
 */
export function sourceFiles(kind: string, content: unknown): SourceFile[] {
  const body = record(content);
  if (kind === "document" && typeof body.markdown === "string")
    return [{ name: "document.md", text: body.markdown, language: "markdown" }];
  if (kind === "diagram" && typeof body.source === "string") {
    const svg = body.format === "svg";
    return [
      {
        name: svg ? "diagram.svg" : "diagram.mmd",
        text: body.source,
        language: svg ? "html" : "text",
      },
    ];
  }
  if (kind === "page") {
    const files = record(body.files);
    const entry = typeof body.entry === "string" ? body.entry : "";
    const names = Object.keys(files).sort((a, b) =>
      a === entry ? -1 : b === entry ? 1 : a.localeCompare(b),
    );
    const sources = names.map((name) => ({
      name,
      text: typeof files[name] === "string" ? (files[name] as string) : "",
      language: languageOf(name),
    }));
    const packages = record(body.packages);
    if (Object.keys(packages).length > 0)
      sources.push({
        name: "packages.json",
        text: JSON.stringify(packages, null, 2),
        language: "json",
      });
    return sources;
  }
  return [
    {
      name: `${kind}.json`,
      text: JSON.stringify(content ?? null, null, 2),
      language: "json",
    },
  ];
}

export type DiffRow = {
  kind: "add" | "del" | "same" | "gap" | "file" | "file-add" | "file-del";
  text: string;
};

/**
 * Two versions compared line by line, file by file, with three lines of context around each change.
 * A file only one of them has is all added or all removed.
 */
export function versionDiff(
  before: readonly SourceFile[],
  after: readonly SourceFile[],
): { rows: DiffRow[]; added: number; removed: number } {
  const names = [
    ...new Set([
      ...after.map((file) => file.name),
      ...before.map((file) => file.name),
    ]),
  ];
  const several = names.length > 1;
  const rows: DiffRow[] = [];
  let added = 0;
  let removed = 0;
  for (const name of names) {
    const oldFile = before.find((file) => file.name === name);
    const newFile = after.find((file) => file.name === name);
    const was = oldFile?.text ?? "";
    const now = newFile?.text ?? "";
    if (was === now) {
      // An empty file still changed the file list, even though it contributes no diff lines.
      if (!oldFile) rows.push({ kind: "file-add", text: name });
      else if (!newFile) rows.push({ kind: "file-del", text: name });
      continue;
    }
    const patch = structuredPatch(name, name, was, now, undefined, undefined, {
      context: 3,
    });
    if (several) rows.push({ kind: "file", text: name });
    for (const [index, hunk] of patch.hunks.entries()) {
      if (index > 0) rows.push({ kind: "gap", text: "" });
      for (const line of hunk.lines) {
        if (line.startsWith("\\")) continue;
        const mark = line.charAt(0);
        const kind = mark === "+" ? "add" : mark === "-" ? "del" : "same";
        if (kind === "add") added++;
        if (kind === "del") removed++;
        rows.push({ kind, text: line.slice(1) });
      }
    }
  }
  return { rows, added, removed };
}
