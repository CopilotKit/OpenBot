/**
 * A subthread row's colours in the new design, from its Bot's finish (../finishes.ts), as the design paints its list:
 *
 * - the marks at the row's end (what it waits on, the unread dot) in the Bot's `badge`;
 * - the row that is open: its `selected` fill, a 1-point inset `edge` where the finish has one (Marble in light, Onyx in
 *   dark, which would vanish into the page without it), and its marks in `onSelected` where the finish has one, because
 *   a warm finish's badge is too light to read on its own selected fill.
 *
 * Free of the app's packages, so a test holds every finish to it.
 */
import type { FinishPaint } from "../finishes";

/** What a row reads of its Bot's finish. */
export type RowPaint = {
  badge: string;
  selected: string;
  /** The marks' colour on the open row. */
  marker: string;
  /** The open row's inset outline, where the finish has one. */
  edge?: string;
};

/** A finish's paint, as a row uses it. */
export function rowPaint(
  paint: Pick<FinishPaint, "badge" | "selected" | "onSelected" | "edge">,
): RowPaint {
  return {
    badge: paint.badge,
    selected: paint.selected,
    marker: paint.onSelected ?? paint.badge,
    // The metals write "transparent": no edge to draw.
    ...(paint.edge && paint.edge !== "transparent" ? { edge: paint.edge } : {}),
  };
}

/** How one row is drawn: its fill and edge (only when open), and the colour of its marks. */
export function rowLook(
  paint: RowPaint | undefined,
  open: boolean,
): { fill?: string; edge?: string; mark?: string } {
  if (!paint) return {};
  if (!open) return { mark: paint.badge };
  return {
    fill: paint.selected,
    mark: paint.marker,
    ...(paint.edge ? { edge: paint.edge } : {}),
  };
}
