/*
 * STANDS IN FOR THE VIEWER'S WORDS. The viewer keeps every word about artifacts here (kinds,
 * authors, audiences, export formats). The tool cards need only a kind's name, so this holds that
 * much, in the viewer's words, and the viewer's file replaces it with nothing else changing.
 */

type ArtifactKind =
  | "document"
  | "slides"
  | "dashboard"
  | "sheet"
  | "diagram"
  | "page";

/** What each kind is called where a person reads it. */
export const KIND_NAMES: Record<ArtifactKind, string> = {
  document: "Document",
  slides: "Slides",
  dashboard: "Dashboard",
  sheet: "Sheet",
  diagram: "Diagram",
  page: "Page",
};

/** A kind a newer server names that this app doesn't know yet is called an artifact. */
export function kindName(kind: string): string {
  return KIND_NAMES[kind as ArtifactKind] ?? "Artifact";
}
