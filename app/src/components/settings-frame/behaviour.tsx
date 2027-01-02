import { useRouter, useRouterState } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { goBackIfFrom, goBackToApp } from "@/lib/history-trail";
import { windowTitle } from "@/lib/window-title";
import { inSettings, settingsParent } from "./places";

/**
 * HOW SETTINGS BEHAVES in the new design, as the design's account scene does it:
 *
 * - the window's title is "{Page} · Settings · OpenBot" ("Settings · OpenBot" on General), and goes
 *   back to what it was on leaving;
 * - each page opens with focus on its title, so a screen reader starts there and Tab goes on into
 *   the page;
 * - Escape clears a search with words in it first, then goes up one level (an Admin page to Admin
 *   settings), then leaves Settings, back to where the person was; never while a dialog is open or
 *   a word is being composed;
 * - a page left and come back to (Back, or Escape up to it) opens where it was left: its scroll, the
 *   row that had focus, and its search.
 *
 * Drawn once by Settings' frame; it draws nothing.
 */
export function SettingsBehaviour() {
  const router = useRouter();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  // A lazy route changes the address while the outgoing page still owns the heading.
  const arrived = useRouterState({
    select: (s) => s.resolvedLocation?.pathname === s.location.pathname,
  });

  // The window's title, put back as it was on leaving Settings.
  useEffect(() => {
    const before = document.title;
    return () => {
      document.title = before;
    };
  }, []);

  // Each page: its title in the window, focus on its title, and where it was left, if it was.
  useLayoutEffect(() => {
    if (!arrived) return;
    const frame = requestAnimationFrame(() => {
      const title = pageTitle();
      const general = pathname === "/settings" || pathname === "/settings/";
      // The name the page declares (`RedesignPage`'s `data-title`), never the heading's words: a
      // heading with a phone's title beside the wide one reads "OrganizationOrganization".
      document.title = windowTitle(
        general ? null : title?.dataset.title,
        "Settings",
      );
      const kept = positions.get(pathname);
      const scroller = pageScroller();
      if (kept && scroller) scroller.scrollTop = kept.scroll;
      const row = kept?.focus
        ? document.querySelector<HTMLElement>(
            `[data-slot="page-body"] [data-pref="${CSS.escape(kept.focus)}"], [data-slot="page-body"] a[href="${CSS.escape(kept.focus)}"]`,
          )
        : null;
      (row ?? title)?.focus({ preventScroll: true });
    });
    return () => {
      cancelAnimationFrame(frame);
      // Where this page was left, for coming back to it.
      const active = document.activeElement as HTMLElement | null;
      const inPage = active?.closest('[data-slot="page-body"]') ? active : null;
      positions.set(pathname, {
        scroll: pageScroller()?.scrollTop ?? 0,
        focus:
          inPage?.dataset.pref ?? inPage?.getAttribute("href") ?? undefined,
      });
    };
  }, [pathname, arrived]);

  // Escape: a search's words, then up a level, then out of Settings.
  const latest = useRef({ pathname, router });
  latest.current = { pathname, router };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (event.isComposing) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]'))
        return;
      const target = event.target as HTMLElement | null;
      if (
        target instanceof HTMLInputElement &&
        (target.type === "search" ||
          target.closest('[data-slot="page-search"]'))
      ) {
        if (target.value !== "") return clearField(target, event);
      } else if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target?.isContentEditable
      ) {
        return;
      }
      const { pathname, router } = latest.current;
      event.preventDefault();
      const parent = settingsParent(pathname);
      if (parent) {
        // Back through the history when the parent is the page before, as Back does.
        const to = router.buildLocation(parent.linkProps as never).pathname;
        if (!goBackIfFrom(router, to)) void router.navigate(parent.linkProps);
        return;
      }
      if (!goBackToApp(router, undefined, inSettings))
        void router.navigate({ to: "/" });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return null;
}

/** A page's search, kept while the page is left and given back on coming back to it. */
export function useKeptFilter(): [string, (value: string) => void] {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const [filter, setFilter] = useState(() => filters.get(pathname) ?? "");
  return [
    filter,
    (value: string) => {
      filters.set(pathname, value);
      setFilter(value);
    },
  ];
}

const positions = new Map<string, { scroll: number; focus?: string }>();
const filters = new Map<string, string>();

function pageTitle(): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    '.redesign-page [data-slot="page-title"]',
  );
}

function pageScroller(): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    '.redesign-page [data-slot="page-scroll"]',
  );
}

/** Empty a search field the way typing would, so the page's own state follows. */
function clearField(field: HTMLInputElement, event: KeyboardEvent) {
  event.preventDefault();
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set;
  setter?.call(field, "");
  field.dispatchEvent(new Event("input", { bubbles: true }));
}
