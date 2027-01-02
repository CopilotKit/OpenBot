/**
 * Whether a scrolling body has more beyond an edge, by the web app's rule (app/src/lib/edge-fades.ts):
 * more above once scrolled over a pixel from its top, more below while over a pixel of it lies under
 * the bottom edge. The dock's card fades each such edge, so a list cut mid-row reads as one that goes on.
 */
export type ScrollEdges = { above: boolean; below: boolean };

export const NO_EDGES: ScrollEdges = { above: false, below: false };

export function scrollEdges({
  offset,
  viewport,
  content,
}: {
  /** How far it is scrolled from its top. */
  offset: number;
  /** The height it is shown in. */
  viewport: number;
  /** The height of all it holds. */
  content: number;
}): ScrollEdges {
  return {
    above: offset > 1,
    below: content - viewport - offset > 1,
  };
}

/** A `#rrggbb` fill with nothing of it showing, to fade to it without a grey band between. */
export function clearOf(fill: string): string {
  return /^#[0-9a-f]{6}$/i.test(fill) ? `${fill}00` : "transparent";
}

/** The fade's sizes, the web app's: 18 at the top, 22 at the bottom. */
export const FADE_TOP = 18;
export const FADE_BOTTOM = 22;
