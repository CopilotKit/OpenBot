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
 * So the app stops leaning on the pan. While a text field has the focus and the keyboard is up,
 * `<html>` carries `data-keyboard-open` and the size and place of what is visible (`--visible-top`,
 * `--visible-height`), and the frame, a dialog and a sheet from the bottom are drawn in it
 * (styles.css). That is the layout `interactive-widget=resizes-content` asks a browser for
 * (index.html), done here for the browsers that don't act on it.
 *
 * A browser makes room for the keyboard in one of two ways, and the keyboard is up in either:
 *
 * - It leaves the page its full height and only the visible part (the visual viewport) gets smaller,
 *   or is panned down the page. Safari on iOS 27.2 and older, whatever the page asks: measured in the
 *   Simulator on an iPhone 17, in the web app on the Home Screen the page stays 812px tall and 416px of
 *   it is visible, 396px down; in a Safari tab, 714px and 384px, 330px down.
 * - It acts on `resizes-content` and makes the page itself shorter: Chrome on Android, and Safari on
 *   iOS from 27.3 (released 14 Dec 2026). Measured in the 27.3 Simulator, in the web app on the Home
 *   Screen the page goes from 812px to 416px and all of it is visible, so nothing is covered and the
 *   page and the visible part are the same size. A test of "the visible part is smaller than the page"
 *   alone never saw that keyboard. So the page's height at rest is kept, and a page that is well under
 *   it while a text field has the focus is the keyboard too.
 *
 * Either way the visible part is kept inside the page: Safari 27.3 says once, as the page shrinks,
 * that 416px are visible 396px down a page now 416px tall, and the frame isn't sent there for that one
 * read. Of the leaders, Gemini and Grok ask for `resizes-content` and leave the rest to the browser;
 * ChatGPT asks for nothing on an iPhone, `overlays-content` on Android, and places its message box by
 * script (measured 31 Dec 2026).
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
 * How much shorter than at rest the page must be, with a text field focused, to be the keyboard (px).
 * The smallest keyboard measured, in a Safari tab, takes 330px; a browser's own bar coming and going
 * (Chrome's address bar, about 56px) or an iPad's bar of shortcuts above a hardware keyboard stays
 * under it.
 */
export const SHORTER_FOR_KEYBOARD = 100;

/**
 * The page's height at rest, by the size of the window it is in (`atRestKey`): a phone turned, or a
 * computer's window made another size, has another. A keyboard leaves the window its size (Safari on
 * iOS 27.3: `outerHeight` 874px with the keyboard up or down, measured) and makes only the page shorter.
 */
export type AtRest = ReadonlyMap<string, number>;

/** Which height at rest applies to the window as it is now. */
export function atRestKey(win: Window): string {
  return `${win.document.documentElement.clientWidth}x${win.outerHeight}`;
}

/**
 * Where the visible screen is while the keyboard is up, or null when the page is laid out as it is at
 * rest: no text field focused, the person zoomed in, or no keyboard.
 */
export function visibleWhileTyping(
  win: Window,
  atRest: AtRest = new Map(),
): Visible | null {
  const view = win.visualViewport;
  if (!view) return null;
  if (!typesWithKeyboard(win.document.activeElement)) return null;
  // Zoomed in with two fingers, the visible screen is a window onto the page, not the page's size.
  if (Math.abs(view.scale - 1) > 0.01) return null;
  const root = win.document.documentElement;
  // The page's own size (the layout viewport), which `resizes-content` makes shorter.
  const page = root.clientHeight;
  // The page left its height, the keyboard over part of it (Safari 27.2 and older).
  const covered = page - view.height > 1 || view.offsetTop > 0.5;
  // The page itself made shorter for the keyboard (Safari 27.3, Chrome on Android).
  const rest = atRest.get(atRestKey(win));
  const shortened = rest !== undefined && rest - page > SHORTER_FOR_KEYBOARD;
  if (!covered && !shortened) return null;
  // Never taller than the page, never above or below it.
  const height = Math.max(0, Math.min(view.height, page));
  const top = Math.min(Math.max(0, view.offsetTop), page - height);
  return { top, height };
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
  const atRest = new Map<string, number>();
  // Until then a keyboard may still be going down, the page still short for it.
  let closingUntil = 0;

  /**
   * The page's height at rest. With no text field focused it is the page's height now. With one
   * focused (the message box takes the focus as a conversation opens, before any keyboard) it can only
   * be taller than known: a keyboard only ever makes the page shorter. Nor is it lower while a
   * keyboard may still be going down.
   */
  const noteAtRest = () => {
    if (Math.abs(view.scale - 1) > 0.01) return;
    const key = atRestKey(win);
    const height = root.clientHeight;
    const known = atRest.get(key);
    const lower = known !== undefined && height < known;
    if (
      lower &&
      (typesWithKeyboard(win.document.activeElement) ||
        win.performance.now() < closingUntil)
    )
      return;
    atRest.set(key, height);
  };

  const apply = () => {
    frame = 0;
    noteAtRest();
    const visible = visibleWhileTyping(win, atRest);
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
  const onFocusOut = () => {
    closingUntil = win.performance.now() + SETTLE[SETTLE.length - 1];
    settle();
  };

  view.addEventListener("resize", read);
  view.addEventListener("scroll", read);
  win.addEventListener("resize", read);
  win.addEventListener("focusin", settle);
  win.addEventListener("focusout", onFocusOut);
  win.addEventListener("pageshow", settle);
  win.document.addEventListener("visibilitychange", onVisibility);
  settle();

  return () => {
    view.removeEventListener("resize", read);
    view.removeEventListener("scroll", read);
    win.removeEventListener("resize", read);
    win.removeEventListener("focusin", settle);
    win.removeEventListener("focusout", onFocusOut);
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
