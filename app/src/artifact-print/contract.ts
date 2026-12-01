/**
 * The contract between the print page (`artifact-print.html`) and the export worker that loads it.
 *
 * THE WORKER loads the built page from disk under a fake origin in a headless browser, refuses every
 * request that is not one of the page's own files, and before the page's scripts run sets
 * `window.__OPENBOT_ARTIFACT_PRINT__` to one `PrintJob`. The page draws that one thing, in light mode
 * with OpenBot's tokens and Figtree (the content's theme laid over them), and then marks the document:
 *
 * - `<html data-print-ready="true">` once everything has drawn: fonts loaded, images decoded, charts
 *   and Mermaid finished. The worker takes its PDF, PNG or SVG only after this.
 * - `<html data-print-ready="error" data-print-error="<a plain sentence>">` when it can't. Nothing on
 *   the page is worth exporting then; the worker reports the sentence.
 *
 * What the worker reads, by target:
 * - every target: the element `[data-print-root]`, sized to what was drawn.
 * - slides: one `section[data-print-slide="<index from 0>"]` per slide, each exactly
 *   SLIDE_WIDTH x SLIDE_HEIGHT CSS px, one per printed page (`@page { size: 1280px 720px; margin: 0 }`).
 * - document: a printable article; `@page { size: A4 }` with margins, so print with
 *   `preferCSSPageSize`.
 * - dashboard: DASHBOARD_WIDTH CSS px wide, no `@page` size; size the PDF to the root's height.
 * - diagram: `[data-print-diagram] > svg`, self-contained (width, height and viewBox set, styles
 *   inside, no outside references), whose outerHTML is the SVG export.
 * - html-block: `[data-print-block]`, exactly width x height CSS px, on a transparent page, for a
 *   picture of a slide's `html` block in a PowerPoint file.
 * - figure: `[data-print-figure]`, `width` CSS px wide, one chart or Mermaid fence as a document
 *   draws it, for a picture of it in a Word file.
 *
 * The page makes no network request of its own: no fetch, no XHR, no outside image. An `https://`
 * image is drawn as a placeholder with its alt text; `asset:<sha256>` images come from `assets`.
 */
import type {
  DashboardContent,
  DiagramContent,
  DocumentContent,
  SlidesContent,
  ThemeOverride,
} from "@openbot/shared/artifacts/kinds";

/** The global the worker sets before the page loads. */
export const PRINT_JOB_GLOBAL = "__OPENBOT_ARTIFACT_PRINT__";

/** The kinds this page draws. A sheet and a page are exported without it. */
export const PRINTABLE_KINDS = [
  "document",
  "slides",
  "dashboard",
  "diagram",
] as const;
export type PrintableKind = (typeof PRINTABLE_KINDS)[number];

export type PrintableContentByKind = {
  document: DocumentContent;
  slides: SlidesContent;
  dashboard: DashboardContent;
  diagram: DiagramContent;
};

/** Images stored with the artifact: sha256 (64 lowercase hex) to a `data:image/...;base64,` URL. */
export type PrintAssets = Record<string, string>;

/** One typed artifact, drawn whole. */
export type ArtifactPrintJob = {
  [K in PrintableKind]: {
    target: "artifact";
    kind: K;
    title: string;
    content: PrintableContentByKind[K];
    assets: PrintAssets;
  };
}[PrintableKind];

/** One slide's `html` block, drawn at exactly width x height CSS px for a picture of it. */
export type HtmlBlockPrintJob = {
  target: "html-block";
  html: string;
  width: number;
  height: number;
  theme?: ThemeOverride;
};

/**
 * One of a document's component fences on its own (a chart or a Mermaid diagram), drawn `width` CSS
 * px wide as the document draws it, in `[data-print-figure]`: for a picture of it in a Word file.
 */
export type FigurePrintJob = {
  target: "figure";
  fence: "chart" | "mermaid";
  body: string;
  width: number;
  theme?: ThemeOverride;
};

export type PrintJob = ArtifactPrintJob | HtmlBlockPrintJob | FigurePrintJob;

/** `document.documentElement.dataset.printReady` once the page is done. */
export type PrintReadyState = "true" | "error";

/** What the worker queries. */
export const PRINT_SELECTORS = {
  root: "[data-print-root]",
  slide: "[data-print-slide]",
  diagram: "[data-print-diagram]",
  block: "[data-print-block]",
  figure: "[data-print-figure]",
} as const;

/** The attributes on `<html>` the worker waits on. */
export const PRINT_READY_ATTRIBUTE = "data-print-ready";
export const PRINT_ERROR_ATTRIBUTE = "data-print-error";

/** A slide, in CSS px: 16:9. */
export const SLIDE_WIDTH = 1280;
export const SLIDE_HEIGHT = 720;

/** A dashboard is laid out at this width, in CSS px. */
export const DASHBOARD_WIDTH = 1280;

declare global {
  interface Window {
    __OPENBOT_ARTIFACT_PRINT__?: PrintJob;
  }
}
