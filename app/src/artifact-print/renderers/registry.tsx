import type { ComponentType } from "react";
import type { PrintableContentByKind, PrintableKind } from "../contract";
import { PrintDashboard } from "./dashboard";
import { PrintDiagram } from "./diagram";
import { PrintDocument } from "./document";
import { PrintSlides } from "./slides";

/**
 * THE SEAM between the print page and the renderers that draw each kind.
 *
 * Every kind the print page draws is looked up here and nowhere else. These are the print page's own
 * renderers, built at the same time as the app's in-app renderers for the same kinds. When the two
 * are fused, point an entry at the app's renderer for that kind (with `size="print"` or whatever it
 * takes to draw for paper) in this one place; the page, its readiness and its contract with the
 * export worker stay as they are.
 */
export type PrintRendererProps<K extends PrintableKind> = {
  title: string;
  content: PrintableContentByKind[K];
};

export const PRINT_RENDERERS: {
  [K in PrintableKind]: ComponentType<PrintRendererProps<K>>;
} = {
  document: PrintDocument,
  slides: PrintSlides,
  dashboard: PrintDashboard,
  diagram: PrintDiagram,
};
