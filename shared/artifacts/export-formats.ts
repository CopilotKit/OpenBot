/**
 * The files an artifact can be turned into, per kind: what the export API accepts, what the viewer's
 * download menu offers, and what the Bot's `artifact_export` tool describes. One table, so the three
 * never disagree about which kind exports to what.
 *
 * WHY THESE. They are what people open the work in elsewhere, kind by kind, as Claude's and
 * Google's own exports offer them: a document to Word, PDF and Markdown; a deck to PowerPoint, PDF
 * and a picture of each slide; a dashboard to PDF and a picture; a sheet to Excel and CSV; a diagram
 * to SVG, a picture and PDF; a page to one self-contained HTML file, PDF and a picture.
 *
 * Several files, one download. A deck's slides as PNG and a workbook's tabs as CSV are one file
 * each, so those exports are a .zip holding one file per slide or tab. A single tab is a plain .csv.
 */
import type { ArtifactKind } from "./kinds";

export const ARTIFACT_EXPORT_FORMATS = [
  "pdf",
  "docx",
  "markdown",
  "pptx",
  "png",
  "xlsx",
  "csv",
  "svg",
  "html",
] as const;
export type ArtifactExportFormat = (typeof ARTIFACT_EXPORT_FORMATS)[number];

/** Each kind's formats, the first being the one to offer first. */
export const EXPORT_FORMATS_BY_KIND = {
  document: ["pdf", "docx", "markdown"],
  slides: ["pptx", "pdf", "png"],
  dashboard: ["pdf", "png"],
  sheet: ["xlsx", "csv"],
  diagram: ["svg", "png", "pdf"],
  page: ["html", "pdf", "png"],
} as const satisfies Record<ArtifactKind, readonly ArtifactExportFormat[]>;

export function exportFormatsFor(
  kind: ArtifactKind,
): readonly ArtifactExportFormat[] {
  return EXPORT_FORMATS_BY_KIND[kind];
}

export function canExport(
  kind: ArtifactKind,
  format: ArtifactExportFormat,
): boolean {
  return (EXPORT_FORMATS_BY_KIND[kind] as readonly string[]).includes(format);
}

/** What a format is called on a menu or in a sentence a person reads. */
export const EXPORT_FORMAT_LABELS: Record<ArtifactExportFormat, string> = {
  pdf: "PDF",
  docx: "Word",
  markdown: "Markdown",
  pptx: "PowerPoint",
  png: "PNG",
  xlsx: "Excel",
  csv: "CSV",
  svg: "SVG",
  html: "HTML",
};

/**
 * Whether this export is one file per slide or tab, packed into a .zip: a deck as PNG, and a sheet
 * with more than one tab as CSV.
 */
export function exportIsZip(
  kind: ArtifactKind,
  format: ArtifactExportFormat,
  parts: number,
): boolean {
  if (kind === "slides" && format === "png") return true;
  if (kind === "sheet" && format === "csv") return parts > 1;
  return false;
}

const MEDIA_TYPES: Record<ArtifactExportFormat, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  markdown: "text/markdown; charset=utf-8",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  png: "image/png",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  csv: "text/csv; charset=utf-8",
  svg: "image/svg+xml",
  html: "text/html; charset=utf-8",
};

const EXTENSIONS: Record<ArtifactExportFormat, string> = {
  pdf: "pdf",
  docx: "docx",
  markdown: "md",
  pptx: "pptx",
  png: "png",
  xlsx: "xlsx",
  csv: "csv",
  svg: "svg",
  html: "html",
};

/** The media type and extension the downloaded file carries. */
export function exportFileType(
  format: ArtifactExportFormat,
  zip: boolean,
): { mediaType: string; extension: string } {
  if (zip) return { mediaType: "application/zip", extension: "zip" };
  return { mediaType: MEDIA_TYPES[format], extension: EXTENSIONS[format] };
}

/**
 * A file name from the artifact's title: what a person would type, with the characters no file
 * system takes replaced, and never empty. "Q3 review: EMEA" exports as "Q3 review EMEA.pptx".
 */
export function exportFileName(title: string, extension: string): string {
  const cleaned = title
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it removes
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, " ")
    .replace(/\s+/g, " ")
    // No leading dot (a hidden file) and nothing that reads as a path out of a folder.
    .replace(/^[.\s]+/, "")
    .slice(0, 120)
    .trim();
  return `${cleaned || "Artifact"}.${extension}`;
}
