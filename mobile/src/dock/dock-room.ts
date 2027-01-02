/**
 * The room a dock card gets, and what gives way in it, by the web app's rule (app/src/lib/requests/dock-room.ts):
 * only what a card says scrolls, with its cut edge faded. Every control (an answer, a choice, a field, Back, Next,
 * Send) keeps its whole size below it, never under a fade or the dock's clamp. When the controls and the least of
 * what the card says (`SAID_LEAST`, two lines of its title) need more than the dock's room, the room grows to hold
 * them, up to the window less the message box and the dock's own bands (`CHROME`). The tests hold this copy to the
 * web app's, case by case.
 */

/**
 * The least of what a card says that always shows: two lines of its title (15.5 on a 1.4 line) clear of the 22 its
 * bottom fade takes while more lies below. Less, and the fade ate the only line shown.
 */
export const SAID_LEAST = 66;

/** What a dock never covers, whatever its card needs: the message box, the pager and the header. */
export const CHROME = 205;

export function cardRoom({
  room,
  keep,
  said,
  window,
}: {
  /** The dock's own room for a card. */
  room: number;
  /** The card's height less what it says: its controls, its gaps. */
  keep: number;
  /** The full height of what it says. */
  said: number;
  /** The height of the window the dock is in. */
  window: number;
}): number {
  return Math.max(
    room,
    Math.min(keep + Math.min(said, SAID_LEAST), window - CHROME),
  );
}

/** The dock's own room for a card, on a window of this height: the web app's clamp (request-dock.css). */
export function dockRoom(height: number, low: boolean): number {
  return low
    ? Math.max(92, Math.min(height - 205, 228))
    : Math.min(370, height * 0.42 - 44);
}
