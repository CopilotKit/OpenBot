import type { ArtifactAuthor, ArtifactKind, ArtifactVisibility } from "./types";

/** What each kind is called where a person reads it. */
export const KIND_NAMES: Record<ArtifactKind, string> = {
  document: "Document",
  slides: "Slides",
  dashboard: "Dashboard",
  sheet: "Sheet",
  diagram: "Diagram",
  page: "Page",
};

/** The kinds, in the order the filter lists them. */
export const KINDS: readonly ArtifactKind[] = [
  "document",
  "slides",
  "dashboard",
  "sheet",
  "diagram",
  "page",
];

/** A kind a newer server names that this app doesn't know is drawn as a page's source would be. */
export function kindName(kind: string): string {
  return KIND_NAMES[kind as ArtifactKind] ?? "Artifact";
}

/**
 * The second tab's name: a page is code, every typed kind is its source (the document's Markdown,
 * the deck's or dashboard's JSON).
 */
export function sourceTabName(kind: string): string {
  return kind === "page" ? "Code" : "Source";
}

/**
 * Who made a version, as the version list says it: "you", "Researcher for Dana Whitfield" when a
 * Bot made it for somebody, or the connected Bot's own name when it acted for nobody.
 */
export function authorName(
  author: ArtifactAuthor,
  me: string | undefined,
): string {
  switch (author.kind) {
    case "person":
      return author.personId === me ? "You" : author.name;
    case "bot":
      return `${author.botName} for ${author.personId === me ? "you" : author.personName}`;
    case "connected-bot":
      return author.botName;
    default:
      return "Someone";
  }
}

/** The audience, as the Share button and the list say it. */
export const VISIBILITY_NAMES: Record<ArtifactVisibility, string> = {
  private: "Only you",
  organization: "Organization",
  public: "Anyone with the link",
};

export type ExportFormat = {
  /** What the server is asked for (`?format=`). */
  format: string;
  /** What the menu says. */
  label: string;
  /** The file's extension, shown beside the label. */
  extension: string;
};

const PDF: ExportFormat = { format: "pdf", label: "PDF", extension: ".pdf" };
const PNG: ExportFormat = {
  format: "png",
  label: "Picture",
  extension: ".png",
};

/** The files each kind can be downloaded as, the most useful first. */
export const EXPORT_FORMATS: Record<ArtifactKind, readonly ExportFormat[]> = {
  document: [
    { format: "docx", label: "Word document", extension: ".docx" },
    PDF,
    { format: "md", label: "Markdown", extension: ".md" },
  ],
  slides: [{ format: "pptx", label: "PowerPoint", extension: ".pptx" }, PDF],
  dashboard: [PDF, PNG],
  sheet: [
    { format: "xlsx", label: "Excel workbook", extension: ".xlsx" },
    { format: "csv", label: "CSV", extension: ".csv" },
  ],
  diagram: [{ format: "svg", label: "SVG", extension: ".svg" }, PNG, PDF],
  page: [{ format: "html", label: "Web page", extension: ".html" }, PDF, PNG],
};

export function exportFormats(kind: string): readonly ExportFormat[] {
  return EXPORT_FORMATS[kind as ArtifactKind] ?? [PDF];
}
