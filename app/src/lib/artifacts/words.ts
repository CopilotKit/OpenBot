import {
  type ArtifactExportFormat,
  EXPORT_FORMAT_LABELS,
  EXPORT_FORMATS_BY_KIND,
} from "@openbot/shared/artifacts/export-formats";
import type {
  ArtifactAuthor,
  ArtifactKind,
  ArtifactVisibility,
} from "@/lib/api/generated/model";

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

/** A kind a newer server names that this app doesn't know yet is called an artifact. */
export function kindName(kind: string): string {
  return KIND_NAMES[kind as ArtifactKind] ?? "Artifact";
}

/** Whether this app knows how to draw a kind. One it doesn't is shown as its source. */
export function knownKind(kind: string): kind is ArtifactKind {
  return kind in KIND_NAMES;
}

/**
 * The second tab's name: a page is code, every typed kind is its source (the document's Markdown,
 * the deck's or dashboard's JSON).
 */
export function sourceTabName(kind: string): string {
  return kind === "page" ? "Code" : "Source";
}

/**
 * Who made a version, as the viewer says it: "You", "Researcher for you", "Researcher for Dana
 * Whitfield" when a Bot made it for somebody, or a connected Bot's own name. A name the server no
 * longer has (an account that is gone) is "Someone"; an author kind this app doesn't know is read
 * as a Bot, as the API asks.
 */
export function authorName(
  author: ArtifactAuthor,
  me: string | undefined,
): string {
  const name = author.name ?? "Someone";
  if (author.kind === "person")
    return author.id !== null && author.id === me ? "You" : name;
  if (author.kind === "connected-bot") return name;
  const forWhom = author.onBehalfOf;
  if (!forWhom) return name;
  return `${name} for ${forWhom.id === me ? "you" : (forWhom.name ?? "someone")}`;
}

/** The audience, as the viewer and the lists say it. */
export const VISIBILITY_NAMES: Record<ArtifactVisibility, string> = {
  // The Share dialog's own words for the same choice (sharing/known.ts `audienceChoice`).
  private: "Only people with access",
  organization: "Everyone in the organization",
  public: "Anyone with the link",
};

export function visibilityName(visibility: string): string {
  return VISIBILITY_NAMES[visibility as ArtifactVisibility] ?? "";
}

/** The files a kind can be downloaded as, the most useful first, with what the menu calls them. */
export function exportFormats(
  kind: string,
): { format: ArtifactExportFormat; label: string }[] {
  if (!knownKind(kind)) return [];
  return EXPORT_FORMATS_BY_KIND[kind].map((format) => ({
    format,
    label: EXPORT_FORMAT_LABELS[format],
  }));
}
