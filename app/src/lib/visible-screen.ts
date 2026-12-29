import { useEffect } from "react";

/**
 * WHILE THE ON-SCREEN KEYBOARD IS UP, THE APP IS THE PART OF THE SCREEN ABOVE IT.
 *
 * The app is one screen tall (`screen-frame`) and the message box sits at its foot. A phone's keyboard
 * covers the bottom of the screen, and Safari on an iPhone leaves the page its full height under it:
 * it pans the whole page up to show the field instead. That pan is all that kept the message box in
 * view, and in the web app added to the Home Screen it goes wrong. Reported dogfooding on OpenBot Cloud
 * in the Home Screen app on an iPhone, 25 Dec 2026 (Atai): back in OpenBot from another app, a tap on
 * the message box raised the keyboard and typing reached it, but the page never moved and the box stayed
 * under the keyboard; only quitting the app and opening it again brought it back. Even when the pan
 * works there, it slips as soon as anything is typed: measured in the iOS 27.2 Simulator, the page
 * falls 90px and Send goes under the keyboard's bar.
 *
 * So the app stops leaning on the pan. While a text field has the focus and the screen the person can
 * see (the visual viewport) is smaller than the page, `<html>` carries `data-keyboard-open` and the
 * size and place of what is visible (`--visible-top`, `--visible-height`), and the frame, a dialog and
 * a sheet from the bottom are drawn in it (styles.css). That is the layout `interactive-widget=
 * resizes-content` asks a browser for (index.html), as ChatGPT and Gemini ask too, done here for the
 * browsers that don't act on it yet, Safari on iOS among them.
 *
 * The keyboard is read again on every sign it may have changed, not once: the visual viewport's own
 * resize and scroll, the focus moving, the page shown again (`pageshow`, `visibilitychange`), and a
 * few times more while the keyboard settles, because Safari can send the last of those late, or not at
 * all, when the app comes back from the background. With no text field focused it is nothing at all:
 * the page is laid out by CSS alone, so a stale reading can never strand it short.
 */

/** Input types that raise a keyboard to type in. */
const TYPED = new Set([
  "text",
  "search",
  "email",
  "url",
  "tel",
  "password",
  "number",
]);

/** Whether this element raises the on-screen keyboard to type in when it has the focus. */
export function typesWithKeyboard(element: Element | null): boolean {
  if (!(element instanceof HTMLElement)) return false;
  if (element.isContentEditable) return true;
  if (element instanceof HTMLTextAreaElement) return !element.readOnly;
  if (element instanceof HTMLInputElement)
    return !element.readOnly && TYPED.has(element.type);
  return false;
}

/** After a sign the keyboard may be moving: read it again while it settles (ms). */
const SETTLE = [50, 150, 300, 600, 1000];

/** The part of the screen the keyboard and Safari's bar leave, in the page's CSS pixels. */
export type Visible = { top: number; height: number };

/**
 * Where the visible screen is while the keyboard is up, or null when the page is laid out as it is at
 * rest: no text field focused, the person zoomed in, or nothing covering the page.
 */
export function visibleWhileTyping(win: Window): Visible | null {
  const view = win.visualViewport;
  if (!view) return null;
  if (!typesWithKeyboard(win.document.activeElement)) return null;
  // Zoomed in with two fingers, the visible screen is a window onto the page, not the page's size.
  if (Math.abs(view.scale - 1) > 0.01) return null;
  const covered = win.innerHeight - view.height > 1 || view.offsetTop > 0.5;
  if (!covered) return null;
  return { top: view.offsetTop, height: view.height };
}

const PAGE_TOP = "--visible-top";
const PAGE_HEIGHT = "--visible-height";
const OPEN = "data-keyboard-open";

/**
 * Keeps `<html>` told where the visible screen is while the keyboard is up. Returns the function that
 * stops it.
 */
export function followTheKeyboard(win: Window = window): () => void {
  const view = win.visualViewport;
  if (!view) return () => {};
  const root = win.document.documentElement;
  let frame = 0;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let shown: Visible | null = null;

  const apply = () => {
    frame = 0;
    const visible = visibleWhileTyping(win);
    if (!visible) {
      if (!shown) return;
      shown = null;
      root.removeAttribute(OPEN);
      root.style.removeProperty(PAGE_TOP);
      root.style.removeProperty(PAGE_HEIGHT);
      // The keyboard went down: a page Safari left panned is put back at its top (one screen tall,
      // it has nowhere else to be).
      if (win.scrollY !== 0) win.scrollTo(0, 0);
      return;
    }
    const changed =
      !shown ||
      Math.abs(shown.top - visible.top) > 0.5 ||
      Math.abs(shown.height - visible.height) > 0.5;
    if (!changed) return;
    shown = visible;
    root.style.setProperty(PAGE_TOP, `${visible.top}px`);
    root.style.setProperty(PAGE_HEIGHT, `${visible.height}px`);
    root.setAttribute(OPEN, "");
  };
  const read = () => {
    if (!frame) frame = win.requestAnimationFrame(apply);
  };
  const settle = () => {
    read();
    for (const after of SETTLE) {
      const timer = setTimeout(() => {
        timers.delete(timer);
        read();
      }, after);
      timers.add(timer);
    }
  };
  const onVisibility = () => {
    if (win.document.visibilityState === "visible") settle();
  };

  view.addEventListener("resize", read);
  view.addEventListener("scroll", read);
  win.addEventListener("resize", read);
  win.addEventListener("focusin", settle);
  win.addEventListener("focusout", settle);
  win.addEventListener("pageshow", settle);
  win.document.addEventListener("visibilitychange", onVisibility);
  settle();

  return () => {
    view.removeEventListener("resize", read);
    view.removeEventListener("scroll", read);
    win.removeEventListener("resize", read);
    win.removeEventListener("focusin", settle);
    win.removeEventListener("focusout", settle);
    win.removeEventListener("pageshow", settle);
    win.document.removeEventListener("visibilitychange", onVisibility);
    for (const timer of timers) clearTimeout(timer);
    if (frame) win.cancelAnimationFrame(frame);
    root.removeAttribute(OPEN);
    root.style.removeProperty(PAGE_TOP);
    root.style.removeProperty(PAGE_HEIGHT);
  };
}

let users = 0;
let stop: (() => void) | null = null;

/**
 * For a frame one screen tall (`screen-frame`): while it is drawn, the keyboard is followed. However
 * many frames are drawn at once, it is followed once.
 */
export function useFollowTheKeyboard(): void {
  useEffect(() => {
    users += 1;
    if (users === 1) stop = followTheKeyboard();
    return () => {
      users -= 1;
      if (users === 0) {
        stop?.();
        stop = null;
      }
    };
  }, []);
}
