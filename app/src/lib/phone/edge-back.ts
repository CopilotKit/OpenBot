import { PHONE } from "@openbot/tokens/redesign";
import { animate } from "motion";
import { type RefObject, useEffect } from "react";
import {
  PULL_SPEED_FRESH_MS,
  PULL_SPRING,
  pullCloses,
  pullSpringSpeed,
  pullStart,
  pullStrays,
} from "./sheet-pull";
import { suppressRelease } from "./suppress-release";

/**
 * ON A PHONE, A SWIPE TO THE RIGHT ACROSS A SUBTHREAD GOES BACK, BY PRESSING ITS BACK BUTTON.
 *
 * The prototype's edge Back (phoneGestures.start, 20585-20651). It never claims the browser's own
 * Back: it starts 24px or more in from the left edge (Safari and Android keep their strip), and no
 * further in than half the screen or 210px. It is only a shortcut: completing it presses the real
 * Back button, so where it lands, and the history, are the button's. It starts only on the
 * conversation's transcript (`data-phone-transcript`), only where a Back button is (`data-phone-back`:
 * a subthread), and never:
 *
 * - on a control, a field, a canvas or a slider, or in a table or chart that scrolls across;
 * - with text selected, zoomed in, or with a dialog, sheet or menu open over the conversation;
 * - for a mouse or a pen, or a second finger.
 *
 * The finger has to go 7px right, and 1.35 times more right than up or down; going 8px across the
 * other way first, or 7px left, leaves it to the page. A cue (an arrow in a glass circle) follows the
 * finger and fills with the Bot's colour at 76px. Let go there, or past 36px faster than 640px/s, and
 * it goes back; never when the finger moves back faster than 480px/s. Short of that, the cue springs
 * away (stiffness 750, damping 52, mass 0.86).
 */

/** The strip at the left edge left to the browser's own Back (px). */
export const EDGE_BACK_RESERVE = 24;
/** The furthest in a swipe may start: half the screen, at most 210px. */
export const EDGE_BACK_REACH = 210;
/** How far the finger must go to go back (px). */
export const EDGE_BACK_LIMIT = 76;

/** Where the transcript is: the only place the swipe starts. */
export const EDGE_BACK_SURFACE = "[data-phone-transcript]";
/** The conversation's Back button, which completing the swipe presses. */
export const EDGE_BACK_TARGET = "[data-phone-back]";

/** What a finger on never starts the swipe. */
const CONTROLS =
  "a,button,summary,textarea,input,select,[contenteditable],canvas,[role=slider]";
/** What, open, means the conversation isn't the screen in front of the person. */
const OVER =
  "dialog[open],[role=dialog][data-open],[role=alertdialog][data-open],[role=menu][data-open]";

/** Whether a swipe may start this far from the left edge of a screen this wide. */
export function edgeBackStarts(x: number, width: number): boolean {
  return (
    x >= EDGE_BACK_RESERVE && x <= Math.min(width * 0.5, EDGE_BACK_REACH)
  );
}

/** Where the cue is when the finger has gone `distance` px: past the limit it gives, 0.16x, 28px at most. */
export function edgeBackPosition(distance: number): number {
  return distance > EDGE_BACK_LIMIT
    ? EDGE_BACK_LIMIT + Math.min(28, (distance - EDGE_BACK_LIMIT) * 0.16)
    : distance;
}

/** The cue's top, level with the finger, kept clear of the header and the foot (px). */
export function edgeBackCueTop(y: number, height: number): number {
  return Math.min(height - 74, Math.max(64, y - 21));
}

/** Whether a swipe let go here, at this speed (px/s, right is positive), goes back. */
export function edgeBackCompletes(position: number, speed: number): boolean {
  return pullCloses(position, EDGE_BACK_LIMIT, speed);
}

/** The Back button for the conversation the surface is in, if the conversation is in front. */
function backFor(surface: Element): HTMLElement | null {
  const doc = surface.ownerDocument;
  if (surface.closest("[inert]")) return null;
  if (doc.querySelector(OVER)) return null;
  if (doc.getSelection()?.isCollapsed === false) return null;
  const layer = surface.closest("[data-phone-reading-layer]");
  return (
    layer?.querySelector<HTMLElement>(EDGE_BACK_TARGET) ??
    doc.querySelector<HTMLElement>(EDGE_BACK_TARGET)
  );
}

/** Something between the finger and the transcript that scrolls across (a wide table, a chart). */
function scrollsAcross(from: Element, surface: Element): boolean {
  const win = from.ownerDocument.defaultView ?? window;
  for (
    let node: Element | null = from;
    node && node !== surface;
    node = node.parentElement
  )
    if (
      node.scrollWidth > node.clientWidth + 2 &&
      /auto|scroll/.test(win.getComputedStyle(node).overflowX)
    )
      return true;
  return false;
}

/**
 * Listens for the swipe anywhere on the page and draws its cue in `cue` (an element the caller
 * renders, `phone-back-cue`). Active only on a phone.
 */
export function useEdgeBack(cue: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const el = cue.current;
    if (!el) return;
    const doc = el.ownerDocument;
    const win = doc.defaultView ?? window;
    const phone = win.matchMedia(PHONE);
    const quiet = win.matchMedia("(prefers-reduced-motion: reduce)");
    let settling: { stop: () => void } | null = null;

    const place = (position: number) => {
      el.style.transform = `translate3d(${position}px,0,0)`;
      el.toggleAttribute("data-ready", position >= EDGE_BACK_LIMIT);
    };
    const hide = () => {
      settling?.stop();
      settling = null;
      el.removeAttribute("data-active");
      el.removeAttribute("data-ready");
      el.style.removeProperty("transform");
      el.style.removeProperty("top");
    };
    const springAway = (from: number, velocity: number) => {
      if (from < 1 || quiet.matches || !el.isConnected) return hide();
      const run = animate(from, 0, {
        type: "spring",
        ...PULL_SPRING,
        velocity: pullSpringSpeed(velocity),
        onUpdate: (value) => {
          if (value < 0.5) return hide();
          place(value);
        },
        onComplete: hide,
      });
      settling = { stop: () => run.stop() };
    };

    const start = (event: PointerEvent) => {
      if (
        !phone.matches ||
        !event.isPrimary ||
        event.pointerType !== "touch" ||
        event.button !== 0 ||
        !(event.target instanceof Element) ||
        event.target.closest(CONTROLS) ||
        Math.abs((win.visualViewport?.scale ?? 1) - 1) > 0.02
      )
        return;
      const target = event.target;
      const surface = target.closest(EDGE_BACK_SURFACE);
      if (!surface || !backFor(surface)) return;
      const x = event.clientX;
      const y = event.clientY;
      if (!edgeBackStarts(x, win.innerWidth)) return;
      if (scrollsAcross(target, surface)) return;

      const id = event.pointerId;
      let active = false;
      let position = 0;
      let speed = 0;
      let last = 0;
      let time = event.timeStamp;
      const abort = new AbortController();
      const options = { capture: true, passive: true, signal: abort.signal };

      const finish = (ev?: PointerEvent) => {
        if (ev && ev.pointerId !== id) return;
        abort.abort();
        if (!active) return;
        if (ev?.type === "pointerup") suppressRelease(true, win);
        if (
          ev?.type !== "pointerup" ||
          ev.timeStamp - time > PULL_SPEED_FRESH_MS
        )
          speed = 0;
        const back = backFor(surface);
        if (ev?.type === "pointerup" && edgeBackCompletes(position, speed)) {
          if (back) {
            hide();
            back.click();
            return;
          }
        }
        springAway(position, speed);
      };
      const cancel = () => finish();
      const move = (ev: PointerEvent) => {
        if (ev.pointerId !== id) return;
        const d = ev.clientX - x;
        const other = Math.abs(ev.clientY - y);
        if (!active) {
          const begins = pullStart(d, other, false);
          if (begins === "cancel") return cancel();
          if (begins === "wait") return;
          if (!backFor(surface)) return cancel();
          active = true;
          hide();
          // The cue fills with the conversation's Bot's colour: its saved finish, as the
          // conversation carries it (`finishAttributes`).
          const finish = surface
            .closest("[data-finish]")
            ?.getAttribute("data-finish");
          if (finish) el.setAttribute("data-finish", finish);
          else el.removeAttribute("data-finish");
          el.style.top = `${edgeBackCueTop(y, win.innerHeight)}px`;
          el.setAttribute("data-active", "");
        }
        if (pullStrays(d, other)) return cancel();
        const dt = ev.timeStamp - time;
        if (dt > 0) {
          speed = (1000 * (d - last)) / dt;
          time = ev.timeStamp;
          last = d;
        }
        position = edgeBackPosition(Math.max(0, d));
        place(position);
      };

      win.addEventListener("pointermove", move, options);
      for (const type of [
        "pointerup",
        "pointercancel",
        "lostpointercapture",
      ] as const)
        win.addEventListener(type, finish, options);
      for (const type of ["resize", "pagehide", "keydown"] as const)
        win.addEventListener(type, cancel, options);
      // A second finger ends the swipe; the first finger's own press already started it.
      win.addEventListener(
        "pointerdown",
        (ev) => {
          if (ev.pointerId !== id) cancel();
        },
        options,
      );
      win.addEventListener("blur", cancel, { signal: abort.signal });
      doc.addEventListener("visibilitychange", cancel, options);
    };

    win.addEventListener("pointerdown", start, { passive: true });
    return () => {
      win.removeEventListener("pointerdown", start);
      hide();
    };
  }, [cue]);
}
