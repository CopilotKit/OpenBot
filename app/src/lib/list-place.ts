import type { AnyRouter } from "@tanstack/react-router";

/**
 * BACK TO A LIST COMES BACK TO WHERE YOU WERE IN IT, ON THE ROW YOU OPENED.
 *
 * FOUND ON STAGING (1.5, build 354): a finding opened from far down the Inbox, then Back, landed at
 * the top of the Inbox, with nothing focused. A page the router draws afresh starts at its top, and a
 * list that scrolls in its own element (the Inbox, every configuration page) is not the window, so
 * the browser's own restoration never saw it.
 *
 * What the leading products do, and what this does the same way:
 * - Gmail's "Back to threadlist" (u) and the browser's Back return to the list where it was left,
 *   with the conversation you opened under the cursor (support.google.com/mail/answer/6594).
 * - Linear, back from an issue to its list, keeps the issue you opened as the active row and makes
 *   it plain which one it is (linear.app/changelog).
 * - The router's own scroll restoration keys a place to each step of the history and puts it back
 *   when that step is gone back or forward to, never on a new visit
 *   (tanstack.com/router/latest/docs/framework/react/guide/scroll-restoration). The web's Navigation
 *   API proposal does the same for focus: the focused element is kept with the step and given back
 *   on traversal (github.com/WICG/navigation-api, "focusReset").
 *
 * HOW. A list that keeps its place marks its scroller `data-keeps-place` with a name of its own
 * (`KEEPS_PLACE`). Before the router leaves a step, each marked list's scroll is written down under
 * that step's key, with the link inside it that was pressed, if one was. When the router draws a step
 * again (Back, Forward), each list is scrolled back and that link takes focus. A list whose rows
 * arrive a moment later (drawn as they come near, or read again) is tried again each frame until it
 * is back, for a second at most, and left alone as soon as the person scrolls, presses or types.
 * A new visit to the same address starts at its top, as before.
 *
 * Called once, where the router is made (router.tsx). Memory only: a reload starts each list afresh.
 */

/** The attribute a list's scroller carries, with the list's name, to keep its place. */
export const KEEPS_PLACE_ATTRIBUTE = "data-keeps-place";

/** Spread on a list's scroller: `<div {...keepsPlace("inbox")}>`. */
export function keepsPlace(name: string): Record<string, string> {
  return { [KEEPS_PLACE_ATTRIBUTE]: name };
}

/** A link in a list, as it is found again: its address, and which of the links to it in that list. */
type Opened = { list: string; href: string; nth: number };

type Place = { scrolls: Record<string, number>; opened: Opened | null };

/** The steps written down, oldest first, at most `KEPT` of them. */
const places = new Map<string, Place>();
const KEPT = 50;
/** How many frames a list is given to draw its rows back (about a second). */
const FRAMES = 60;

/** The link in a list the last press was on, until the router leaves the step it was pressed on. */
let pressed: Opened | null = null;

type KeyedLocation = { state: { __TSR_key?: string; key?: string } };

function keyOf(location: KeyedLocation): string {
  return location.state.__TSR_key ?? location.state.key ?? "";
}

function lists(): HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>(`[${KEEPS_PLACE_ATTRIBUTE}]`),
  );
}

function listNamed(name: string): HTMLElement | null {
  return (
    lists().find(
      (element) => element.getAttribute(KEEPS_PLACE_ATTRIBUTE) === name,
    ) ?? null
  );
}

function linksTo(list: Element, href: string): HTMLAnchorElement[] {
  return Array.from(list.querySelectorAll<HTMLAnchorElement>("a[href]")).filter(
    (link) => link.getAttribute("href") === href,
  );
}

/** The link a press was on, when it is inside a list that keeps its place; null otherwise. */
function linkPressed(target: EventTarget | null): Opened | null {
  const link =
    target instanceof Element
      ? target.closest<HTMLAnchorElement>("a[href]")
      : null;
  const list = link?.closest(`[${KEEPS_PLACE_ATTRIBUTE}]`);
  const href = link?.getAttribute("href");
  if (!link || !list || !href) return null;
  return {
    list: list.getAttribute(KEEPS_PLACE_ATTRIBUTE) ?? "",
    href,
    nth: Math.max(0, linksTo(list, href).indexOf(link)),
  };
}

function writeDown(key: string) {
  if (!key) return;
  const scrolls: Record<string, number> = {};
  for (const list of lists()) {
    const name = list.getAttribute(KEEPS_PLACE_ATTRIBUTE);
    if (name) scrolls[name] = list.scrollTop;
  }
  const opened = pressed;
  pressed = null;
  if (!Object.keys(scrolls).length && !opened) return;
  places.delete(key);
  places.set(key, { scrolls, opened });
  while (places.size > KEPT) {
    const oldest = places.keys().next().value;
    if (oldest === undefined) break;
    places.delete(oldest);
  }
}

/** Whether `element` shows inside `list`'s visible part. */
function inView(element: Element, list: Element): boolean {
  const box = element.getBoundingClientRect();
  const frame = list.getBoundingClientRect();
  return box.bottom > frame.top && box.top < frame.bottom;
}

/** Puts a step's lists back where they were, and focus on the link that was opened. */
function putBack(place: Place) {
  let frames = 0;
  let frame = 0;
  const stop = () => {
    cancelAnimationFrame(frame);
    for (const kind of LEFT_ALONE) removeEventListener(kind, stop, true);
  };
  // The person moving the list themselves wins.
  for (const kind of LEFT_ALONE) addEventListener(kind, stop, true);
  const attempt = () => {
    let back = true;
    for (const [name, top] of Object.entries(place.scrolls)) {
      const list = listNamed(name);
      if (!list) {
        back = false;
        continue;
      }
      if (Math.abs(list.scrollTop - top) > 1) list.scrollTop = top;
      if (Math.abs(list.scrollTop - top) > 1) back = false;
    }
    const opened = place.opened;
    const list = opened ? listNamed(opened.list) : null;
    const link =
      opened && list ? (linksTo(list, opened.href)[opened.nth] ?? null) : null;
    const last = ++frames >= FRAMES;
    if ((!back || (opened && !link)) && !last) {
      frame = requestAnimationFrame(attempt);
      return;
    }
    stop();
    if (!link || !list) return;
    link.focus({ preventScroll: true });
    // The list changed while it was away (a row left, one came): bring the row into view.
    if (!inView(link, list)) link.scrollIntoView({ block: "nearest" });
  };
  attempt();
}

const LEFT_ALONE = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

export function keepListPlaces(router: AnyRouter): () => void {
  if (!router.history || typeof document === "undefined") return () => {};
  const press = (event: Event) => {
    pressed = linkPressed(event.target);
  };
  document.addEventListener("click", press, true);
  const stopLeaving = router.subscribe("onBeforeLoad", (event) => {
    if (!event.fromLocation) return;
    const from = keyOf(event.fromLocation as KeyedLocation);
    if (from && from !== keyOf(event.toLocation as KeyedLocation))
      writeDown(from);
  });
  const stopArriving = router.subscribe("onRendered", (event) => {
    const to = keyOf(event.toLocation as KeyedLocation);
    if (event.fromLocation && keyOf(event.fromLocation as KeyedLocation) === to)
      return;
    const place = places.get(to);
    if (place) putBack(place);
  });
  return () => {
    document.removeEventListener("click", press, true);
    stopLeaving();
    stopArriving();
  };
}
