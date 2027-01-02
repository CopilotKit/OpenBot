/**
 * Written by scripts/generate-mobile-shared.ts from shared/scroll-edges.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * WHETHER A SCROLLING BOX HAS MORE BEYOND AN EDGE, by one rule in the web app and the phone: more
 * above once it is scrolled over a pixel from its top, more below while over a pixel of it lies under
 * its bottom edge, neither when it fits. Each app fades such an edge (the web app's `edgeFades`, the
 * phone's decision dock), so a list cut mid-row reads as one that goes on. The phone reads a copy of
 * this file (`bun run mobile:shared`); it imports nothing.
 */

export type ScrollEdges = { above: boolean; below: boolean };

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
