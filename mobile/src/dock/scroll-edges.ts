/**
 * Whether a scrolling body has more beyond an edge, by the web app's rule (../shared-copy/scroll-edges.ts, written
 * from shared/): more above once scrolled over a pixel from its top, more below while over a pixel of it lies under
 * the bottom edge. The dock's card fades each such edge, so a list cut mid-row reads as one that goes on.
 */
import type { ScrollEdges } from "../shared-copy/scroll-edges";

export { type ScrollEdges, scrollEdges } from "../shared-copy/scroll-edges";

export const NO_EDGES: ScrollEdges = { above: false, below: false };

/** A `#rrggbb` fill with nothing of it showing, to fade to it without a grey band between. */
export function clearOf(fill: string): string {
  return /^#[0-9a-f]{6}$/i.test(fill) ? `${fill}00` : "transparent";
}

/** The fade's sizes, the web app's: 18 at the top, 22 at the bottom. */
export const FADE_TOP = 18;
export const FADE_BOTTOM = 22;
