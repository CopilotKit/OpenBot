/**
 * How OpenBot Mobile lays out on a big screen: iPhone Duo open. Plain numbers, so the tests read them without a
 * phone; a screen reads the window's width at each render (useWindowDimensions), never keeps it, since folding
 * and unfolding the phone change it while the app runs.
 */

/**
 * How wide a window is, in points, before the app lays out for a big screen: iPhone Duo open, whose
 * inner display is about 950 points across. A phone, and iPhone Duo's outer display, are narrower, and
 * keep the phone's own layout (docs/app-guidelines.md, "iPhone Duo").
 */
export const WIDE = 700;

/**
 * The widest a page's rows and text run on a big screen, as the phone's own apps keep a column to read
 * down rather than a line to read across. Narrower than this, a page runs edge to edge as on a phone.
 */
export const READING = 640;

/**
 * The room at each side of a column `READING` wide, centered in a space `width` across. Never less
 * than `least`, the room a phone's page keeps at its edges.
 */
export function sideRoom(width: number, least = 0) {
  return Math.max(least, Math.floor((width - READING) / 2));
}
