/**
 * THE ROOM A DOCK CARD GETS, AND WHAT GIVES WAY IN IT. Only what a card says (its words, a tool's body,
 * Keep going?'s summary and findings) scrolls, with its cut edge faded. Every control (an answer, a
 * choice, a field, Back, Next, Send) keeps its whole size below it, never under a fade or the dock's
 * clamp, as a dialog keeps its actions while its content scrolls. When the controls and the least of
 * what the card says (`SAID_LEAST`, two lines of its title) need more than the dock's room, the room
 * grows to hold them, up to the window less the message box and the dock's own bands (`CHROME`).
 *
 * The phone keeps a copy of this rule (mobile/src/dock/dock-room.ts), held to this one by its tests.
 */

/**
 * The least of what a card says that always shows: two lines of its title (15.5 on a 1.4 line) clear of the 22
 * its bottom fade takes while more lies below. Less, and the fade ate the only line shown.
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
  /** The card's height less what it says: its controls, its source line, its gaps. */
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

/** What a card says, the part of it that may scroll. */
const PROSE = ".rd-said, .run-limit-said, .run-limit-found";

/**
 * A callback ref for a dock card (`<article ref={dockRoom}>`): it measures the card as drawn and lets
 * the dock's room (its nearest `.rd-contents`) grow past its clamp when the card's controls need it,
 * by `cardRoom`. It follows the card's size, its parts' and the window's, and returns its cleanup.
 */
export function dockRoom(card: HTMLElement | null): (() => void) | undefined {
  const contents = card?.closest<HTMLElement>(".rd-contents");
  if (!card || !contents) return;
  const fit = () => {
    contents.style.removeProperty("min-height");
    const room = Number.parseFloat(getComputedStyle(contents).maxHeight);
    if (!Number.isFinite(room)) return;
    const prose = [...card.querySelectorAll<HTMLElement>(PROSE)];
    const shown = prose.reduce((all, one) => all + one.clientHeight, 0);
    const said = prose.reduce((all, one) => all + one.scrollHeight, 0);
    const needs = cardRoom({
      room,
      keep: card.scrollHeight - shown,
      said,
      window: window.visualViewport?.height ?? window.innerHeight,
    });
    if (needs > room + 0.5) contents.style.minHeight = `${needs}px`;
  };
  const sizes = new ResizeObserver(fit);
  const follow = () => {
    sizes.disconnect();
    sizes.observe(card);
    for (const part of card.querySelectorAll(`${PROSE}, .rd-decision > *`))
      sizes.observe(part);
    fit();
  };
  follow();
  const changes = new MutationObserver(follow);
  changes.observe(card, { childList: true, subtree: true });
  window.addEventListener("resize", fit);
  return () => {
    sizes.disconnect();
    changes.disconnect();
    window.removeEventListener("resize", fit);
    contents.style.removeProperty("min-height");
  };
}
