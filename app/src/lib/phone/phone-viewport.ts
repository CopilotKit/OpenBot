import { PHONE } from "@openbot/tokens/redesign";
import { useCallback, useEffect, useState } from "react";
import { typesWithKeyboard } from "@/lib/visible-screen";

/**
 * THE PHONE'S KEYBOARD STATES, on `<html>`, for every part of the new design to read:
 *
 * - `data-typing`: the keyboard is up, or the window is under 490px tall with a text field focused.
 *   The tab bar steps aside and the message box takes the foot of the screen.
 * - `data-short`: the window is under 360px tall (a phone on its side). The header is 44px, and
 *   while typing it goes altogether.
 * - `data-one-line`: on its side with the message box focused, under 115px is left: the box is one
 *   line.
 *
 * And the recovery: when a phone on its side leaves the message box under 24px, which Safari can do
 * after a rotation, and that lasts 630ms, the box lets go of the focus and the person is told "Turn
 * your phone upright to keep typing."
 *
 * The values are the design's (prototype trackViewport and tooSmall, 20097-20136). Where the keyboard
 * is comes from lib/visible-screen.ts (`data-keyboard-open`), not from `innerHeight - visualViewport
 * .height`, which Safari 27.3 no longer reports. The message box is the element marked
 * `data-phone-composer` (or inside one).
 */

export const UPRIGHT_NOTICE = "Turn your phone upright to keep typing.";
export const UPRIGHT_AFTER_MS = 630;

export type ViewportFacts = {
  phone: boolean;
  /** visualViewport's scale, height and the layout viewport's size. */
  scale: number;
  visibleHeight: number;
  innerWidth: number;
  innerHeight: number;
  /** lib/visible-screen.ts says the keyboard covers part of the page. */
  keyboardOpen: boolean;
  composerFocused: boolean;
  /** A field that raises the keyboard has the focus (the message box or any other). */
  fieldFocused: boolean;
  composing: boolean;
  hidden: boolean;
  coarse: boolean;
};

export type ViewportState = {
  typing: boolean;
  short: boolean;
  oneLine: boolean;
  /** The message box is left too little room to type in; held 630ms, the recovery runs. */
  tooSmall: boolean;
};

const unzoomed = (scale: number) => Math.abs(scale - 1) < 0.02;

/** The design's rules, from what the window says. */
export function viewportState(facts: ViewportFacts): ViewportState {
  const { phone, scale, visibleHeight, innerWidth, innerHeight } = facts;
  const oneLine =
    phone &&
    unzoomed(scale) &&
    visibleHeight < 115 &&
    innerWidth >= 480 &&
    facts.composerFocused;
  const reduced = oneLine || (phone && unzoomed(scale) && facts.keyboardOpen);
  const height = Math.max(
    44,
    reduced ? Math.round(visibleHeight) : innerHeight,
  );
  const typing = reduced || (phone && height < 490 && facts.fieldFocused);
  const tooSmall =
    phone &&
    facts.composerFocused &&
    !facts.composing &&
    !facts.hidden &&
    unzoomed(scale) &&
    innerWidth >= 480 &&
    innerWidth > innerHeight &&
    visibleHeight < 24 &&
    facts.coarse;
  return { typing, short: phone && height < 360, oneLine, tooSmall };
}

const composerOf = (element: Element | null) =>
  element?.closest("[data-phone-composer]") ?? null;

/**
 * Keeps `<html>` told, and runs the recovery. `notify` shows the notice. Returns the function that
 * stops it.
 */
export function followPhoneViewport(
  notify: (text: string) => void,
  win: Window = window,
): () => void {
  const doc = win.document;
  const root = doc.documentElement;
  const phone = win.matchMedia(PHONE);
  const coarse = win.matchMedia("(pointer: coarse)");
  let composing = false;
  let frame = 0;
  let recover: ReturnType<typeof setTimeout> | 0 = 0;

  const facts = (): ViewportFacts => {
    const view = win.visualViewport;
    const active = doc.activeElement;
    return {
      phone: phone.matches,
      scale: view?.scale ?? 1,
      visibleHeight: view?.height ?? win.innerHeight,
      innerWidth: win.innerWidth,
      innerHeight: win.innerHeight,
      keyboardOpen: root.hasAttribute("data-keyboard-open"),
      composerFocused: composerOf(active) !== null && typesWithKeyboard(active),
      fieldFocused: typesWithKeyboard(active),
      composing,
      hidden: doc.hidden,
      coarse: coarse.matches,
    };
  };

  const apply = () => {
    frame = 0;
    const state = viewportState(facts());
    root.toggleAttribute("data-typing", state.typing);
    root.toggleAttribute("data-short", state.short);
    root.toggleAttribute("data-one-line", state.oneLine);
    if (!state.tooSmall) {
      if (recover) clearTimeout(recover);
      recover = 0;
    } else if (!recover) {
      recover = setTimeout(() => {
        recover = 0;
        if (!viewportState(facts()).tooSmall) return;
        (doc.activeElement as HTMLElement | null)?.blur();
        notify(UPRIGHT_NOTICE);
      }, UPRIGHT_AFTER_MS);
    }
  };
  // One read per burst of events.
  const read = () => {
    if (!frame) frame = win.requestAnimationFrame(apply);
  };
  const onCompositionStart = () => {
    composing = true;
    read();
  };
  const onCompositionEnd = () => {
    composing = false;
    read();
  };

  const abort = new AbortController();
  const signal = abort.signal;
  win.visualViewport?.addEventListener("resize", read, { signal });
  win.visualViewport?.addEventListener("scroll", read, { signal });
  win.addEventListener("resize", read, { signal });
  win.addEventListener("focusin", read, { signal });
  win.addEventListener("focusout", read, { signal });
  win.addEventListener("pageshow", read, { signal });
  doc.addEventListener("compositionstart", onCompositionStart, {
    capture: true,
    signal,
  });
  doc.addEventListener("compositionend", onCompositionEnd, {
    capture: true,
    signal,
  });
  doc.addEventListener("visibilitychange", read, { signal });
  phone.addEventListener("change", read, { signal });
  // visible-screen.ts decides the keyboard in its own frame: follow its answer.
  const watch = new MutationObserver(read);
  watch.observe(root, { attributeFilter: ["data-keyboard-open"] });
  read();

  return () => {
    abort.abort();
    watch.disconnect();
    if (frame) win.cancelAnimationFrame(frame);
    if (recover) clearTimeout(recover);
    root.removeAttribute("data-typing");
    root.removeAttribute("data-short");
    root.removeAttribute("data-one-line");
  };
}

/** While the new design is drawn: follows the phone's keyboard and returns the notice to show. */
export function usePhoneViewport(enabled: boolean): {
  notice: string | null;
  dismiss: () => void;
} {
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    return followPhoneViewport(setNotice);
  }, [enabled]);
  const dismiss = useCallback(() => setNotice(null), []);
  return { notice, dismiss };
}
