import { useRouterState } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { inSettings } from "@/components/settings-frame/places";

/**
 * FOCUS BACK TO WHAT OPENED SETTINGS, when Settings closes (the design's account rules, code-4-turns
 * §J "account"): the control the person pressed, or the keys' place they pressed ⌘, from, gets
 * focus again on the page they come back to, so a keyboard or screen reader user carries on where
 * they were. That page is drawn afresh, so the control is found again by what it is (its id, its
 * name, where it goes, its words); where it is gone, focus falls back through the page's own
 * landmarks, each only if it is shown and not inert, as the design's list does.
 *
 * Only when Settings closes back to the page it was opened from: a row in Settings that opens
 * somewhere else (Explore Bots, Inbox) leaves that page's own focus alone.
 */

const FOCUSABLE =
  'a[href], button, input, select, textarea, [tabindex], [role="button"], [role="link"], [role="menuitem"], [role="tab"]';

/** What identifies a control on a page drawn again, best first. */
const IDENTITY = [
  "id",
  "data-pref",
  "data-slot",
  "data-testid",
  "aria-label",
  "href",
  "name",
] as const;

/**
 * Where focus goes when the control is gone, in order: the page's title (a page drawn by
 * `PageShell` focuses it), a conversation's message box, the Bot rail's first control, the
 * sidebar's toggle.
 */
const FALLBACKS = [
  '[data-slot="page-title"]',
  "main textarea",
  'nav[aria-label="Bots"] :is(a[href], button)',
  '[data-sidebar="trigger"]',
] as const;

/** How many frames to wait for the page coming back to be drawn before falling back. */
const WAIT_FRAMES = 30;

type Launcher = {
  element: HTMLElement;
  selector: string | null;
  words: string;
  page: string;
};

let launcher: Launcher | null = null;

function wordsOf(element: Element): string {
  return (element.textContent ?? "").replace(/\s+/g, " ").trim();
}

function selectorFor(element: HTMLElement): string | null {
  const parts = IDENTITY.flatMap((name) => {
    const value = element.getAttribute(name);
    return value ? [`[${name}="${CSS.escape(value)}"]`] : [];
  });
  return parts.length > 0
    ? `${element.tagName.toLowerCase()}${parts.join("")}`
    : null;
}

/** Shown, not inert, not disabled, and able to take focus. */
function usable(
  element: HTMLElement | null | undefined,
): element is HTMLElement {
  return (
    !!element &&
    element.isConnected &&
    element.getClientRects().length > 0 &&
    !element.closest("[inert]") &&
    !element.matches(":disabled") &&
    (element.tabIndex >= 0 || element.hasAttribute("tabindex"))
  );
}

/** Notes the control a person used outside Settings: the one Settings may be opened from. */
export function rememberSettingsLauncher(target: EventTarget | null) {
  if (inSettings(window.location.pathname)) return;
  const element =
    target instanceof Element ? target.closest<HTMLElement>(FOCUSABLE) : null;
  if (!element) return;
  launcher = {
    element,
    selector: selectorFor(element),
    words: wordsOf(element),
    page: window.location.pathname,
  };
}

/** The control to focus now that `page` is back, or none yet. */
function launcherOn(page: string): HTMLElement | undefined {
  const kept = launcher;
  if (!kept || kept.page !== page) return undefined;
  if (usable(kept.element)) return kept.element;
  if (!kept.selector) return undefined;
  return [...document.querySelectorAll<HTMLElement>(kept.selector)].find(
    (element) => wordsOf(element) === kept.words && usable(element),
  );
}

function fallback(): HTMLElement | undefined {
  for (const selector of FALLBACKS) {
    const found = [...document.querySelectorAll<HTMLElement>(selector)].find(
      usable,
    );
    if (found) return found;
  }
  return undefined;
}

/**
 * Puts focus back on what opened Settings, on `page`, now Settings has closed to it: waits a few
 * frames for the page to be drawn, then takes the first of the control and the fallbacks that is
 * usable. Returns a cancel.
 */
export function returnFocusFromSettings(page: string): () => void {
  if (!launcher || launcher.page !== page) return () => {};
  let frames = 0;
  let handle = 0;
  const attempt = () => {
    // The new design's rule, read once the page is drawn: today's app is left as it is.
    if (!document.documentElement.hasAttribute("data-redesign")) return;
    const found = launcherOn(page);
    const target =
      found ?? (frames >= WAIT_FRAMES ? (fallback() ?? null) : undefined);
    if (target === undefined) {
      frames += 1;
      handle = requestAnimationFrame(attempt);
      return;
    }
    launcher = null;
    target?.focus({ preventScroll: true });
  };
  handle = requestAnimationFrame(attempt);
  return () => cancelAnimationFrame(handle);
}

/**
 * Watches for both halves, for the whole signed-in app: notes each control used outside Settings,
 * and puts focus back when Settings closes. Mounted once, beside the app's shortcuts.
 */
export function useSettingsLauncher() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const previous = useRef(pathname);

  useEffect(() => {
    const note = (event: Event) => rememberSettingsLauncher(event.target);
    document.addEventListener("focusin", note, true);
    document.addEventListener("pointerdown", note, true);
    return () => {
      document.removeEventListener("focusin", note, true);
      document.removeEventListener("pointerdown", note, true);
    };
  }, []);

  useEffect(() => {
    const was = previous.current;
    previous.current = pathname;
    if (inSettings(was) && !inSettings(pathname))
      return returnFocusFromSettings(pathname);
    return undefined;
  }, [pathname]);
}
