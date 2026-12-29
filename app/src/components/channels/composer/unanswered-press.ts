import { type RefObject, useEffect } from "react";
import { recordProblem } from "@/lib/desktop/problems";

/**
 * A PRESS ON THE MESSAGE BOX THAT DIDN'T PUT THE CURSOR IN IT, KEPT FOR THE TROUBLESHOOTING LOGS.
 *
 * One person reported a box that took no press and no typing in one conversation, and nothing they
 * could send in said why. So when the box still hasn't the focus half a second after a press on it,
 * one line says where the focus is, whether something lies over the box, and whether the box is on.
 *
 * FIXED WORDS ONLY, never what the box or the page holds. It goes where the page's other problems go
 * (`lib/desktop/problems.ts`): this page's memory and OpenBot Desktop's own log, which leave the
 * computer only in a file the person saves and sends. It is a "page-error" so that a Desktop already
 * installed, which refuses a kind it doesn't know, writes it too.
 *
 * IT ONLY LOOKS. Nothing here moves the focus or holds up the press.
 */

/** How long after the press the box is looked at. */
const LOOK_AFTER_MS = 500;
/** At most one line in this long, whatever boxes the page has. */
const ONE_LINE_PER_MS = 60_000;

const DIALOG = '[role="dialog"], [role="alertdialog"], [role="menu"], dialog';
/** What a person presses for itself, wherever it is drawn: a press on it was never the box's. */
const PRESSED_FOR_ITSELF = `${DIALOG}, a, button, input, select, textarea, [role="button"], [role="listbox"]`;

let lastLineAt = Number.NEGATIVE_INFINITY;

function whereFocusIs(): "page frame" | "dialog" | "nothing" | "other" {
  const focused = document.activeElement;
  // Said even when the window itself hasn't the focus: the frame is what holds the keyboard in it.
  if (focused instanceof HTMLIFrameElement) return "page frame";
  if (!document.hasFocus() || !focused || focused === document.body)
    return "nothing";
  return focused.closest(DIALOG) ? "dialog" : "other";
}

function stateOf(box: HTMLElement): "enabled" | "disabled" | "inert" {
  if (box.closest("[inert]")) return "inert";
  return box.isContentEditable ? "enabled" : "disabled";
}

/** Whether what is on top at this point is something laid over the box, not the box or what holds it. */
function liesOver(box: HTMLElement, top: Element | null): boolean {
  return top !== null && !box.contains(top) && !top.contains(box);
}

/** Watches presses on the message box inside `container` while `watching`. */
export function useUnansweredPress(
  container: RefObject<HTMLElement | null>,
  watching: boolean,
) {
  useEffect(() => {
    if (!watching) return;
    let look: ReturnType<typeof setTimeout> | undefined;
    const forget = () => clearTimeout(look);
    const onPress = (event: PointerEvent) => {
      forget();
      // A finger on the box may only be scrolling.
      if (event.button !== 0 || event.pointerType === "touch") return;
      const box =
        container.current?.querySelector<HTMLElement>('[role="textbox"]');
      if (!box || !(event.target instanceof Element)) return;
      const { clientX: x, clientY: y, target } = event;
      const { left, right, top, bottom } = box.getBoundingClientRect();
      if (x < left || x >= right || y < top || y >= bottom) return;
      const covered = liesOver(box, target);
      if (covered && target.closest(PRESSED_FOR_ITSELF)) return;
      look = setTimeout(() => {
        if (!box.isConnected) return;
        if (document.hasFocus() && box.contains(document.activeElement)) return;
        const stillCovered = liesOver(box, document.elementFromPoint(x, y));
        // The press closed what was open over the box: that is what it was for.
        if (covered && !stillCovered) return;
        const now = performance.now();
        if (now - lastLineAt < ONE_LINE_PER_MS) return;
        lastLineAt = now;
        recordProblem({
          kind: "page-error",
          message: `A press on the message box didn't put the cursor in it. Focus: ${whereFocusIs()}. Something over the box: ${stillCovered ? "yes" : "no"}. Box: ${stateOf(box)}.`,
        });
      }, LOOK_AFTER_MS);
    };
    // The person went on somewhere else before it was looked at.
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Tab" || event.key === "Escape") forget();
    };
    const onBlur = () => {
      // The window also loses the focus to a frame inside it, which is worth a line.
      if (!(document.activeElement instanceof HTMLIFrameElement)) forget();
    };
    // On the window, before anything else: what lies over the box, or stops the press, is seen too.
    window.addEventListener("pointerdown", onPress, {
      capture: true,
      passive: true,
    });
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onBlur);
    return () => {
      forget();
      window.removeEventListener("pointerdown", onPress, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [container, watching]);
}
