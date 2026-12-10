import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { tabbedPageOf } from "@/lib/history-trail";
import { type NativeTab, shellListens, tabForPath } from "./bridge";
import { tellShell } from "./route-reports";
import { nativeShell } from "./shell";
import {
  canGoBack,
  cleared,
  goBack,
  pathOf,
  pushLocation,
  replaceLocation,
  rootTabOf,
  stacksFor,
  TAB_ROOTS,
  type TabStacks,
  type TabStep,
  tapTab,
} from "./tab-stacks";

/**
 * THE PHONE APP'S TABS, APPLIED (`tab-stacks.ts` is the model). Inside the native shell the web app
 * keeps one stack of locations per tab and shows the current tab's top:
 *
 * - Every navigation the page makes (a row, a link, `navigate`) goes onto the current tab's stack,
 *   and is written to the browser as a REPLACE, never a push: the web view's own back and forward
 *   list stays one entry long, so nothing native (Android's Back, iOS's edge swipe) can walk a
 *   history that mixes tabs. The stacks are the only history.
 * - A tab tap arrives as `openbot:open` with the tab's root (`useDesktopOpenRequests` hands it
 *   here): another tab's root switches to that tab where it was left, the current tab's pops it to
 *   its root, or scrolls its list to the top at the root.
 * - Back is `openbot:back` from native, or the page's own back control (`goBackInShell`): the
 *   current tab's stack popped once, never into another tab; nothing at a root. A navigation to the
 *   page just under the one on screen (a Cancel that is a link) is Back too, and said as Back.
 * - The tabs of one page (`tabbedPageOf`) change in place: a tab pressed replaces the tab on top.
 * - The `route` message says which tab's stack the page is in and whether Back can go anywhere
 *   (`shellTabState`, read by `route-reports.ts`).
 * - A list keeps its scroll: the panel's is saved as the page is left and put back when it is shown
 *   again, and its data comes from the query cache, so a tab comes back without a skeleton.
 * - Reaching the sign-in page (signing out, a session that ran out) clears every stack.
 *
 * Outside the shell none of this is installed: the browser's history is the history.
 */

/** The custom event native sends on `window` for Back, when the last `route` said `canGoBack`. */
export const BACK_REQUEST = "openbot:back";

/** The tabs' stacks for this page load, once the shell's navigation has started. */
let stacks: TabStacks | null = null;
/** Shows a step, announced to the app as `direction` when given (set while mounted). */
let apply: ((next: TabStep, direction?: Direction) => void) | null = null;

type Direction = "push" | "back" | "replace";

/**
 * How many page changes have been said to the app (`will-navigate`) and not yet made: while there
 * is one, the page on screen is being left, and what it does to its own address is no step of the
 * tab's stack.
 *
 * FOUND ON THE MOCK STACK: Open, under a Bot's name in a conversation's Details sheet. The sheet is
 * closed for the app's picture (`withoutOverlays`), its close is a navigation (the sheet is open
 * while the address says so), and that landed on the stack above the Bot's page being opened. Back
 * on the Bot's page then did nothing, and Back from a page under it showed the conversation.
 */
let leaving = 0;

/** Whether the page on screen is being left: `route-reports.ts` says nothing more of it. */
export function leavingPage(): boolean {
  return leaving > 0;
}

/** For tests: forget the stacks, as a new page load does. */
export function forgetTabStacksForTests(): void {
  stacks = null;
  apply = null;
  leaving = 0;
  scrolls.clear();
  restoring = null;
}

/**
 * The tab the page is in, whether Back can go anywhere, and how deep its stack is (1 at its root),
 * inside the shell; null outside it.
 */
export function shellTabState(): {
  tab: NativeTab;
  canGoBack: boolean;
  depth: number;
} | null {
  return stacks
    ? {
        tab: stacks.current,
        canGoBack: canGoBack(stacks),
        depth: stacks.stacks[stacks.current].length,
      }
    : null;
}

/** The root of the tab the page is in, inside the shell: where a back control falls back to. */
export function currentTabRoot(): string | null {
  return stacks ? TAB_ROOTS[stacks.current] : null;
}

/**
 * Back from the page's own control: the current tab's stack popped once. False where there is
 * nowhere to go in it (or outside the shell), and the control then follows its own link.
 */
export function goBackInShell(): boolean {
  if (!stacks || !apply || !canGoBack(stacks)) return false;
  apply(goBack(stacks), "back");
  return true;
}

/**
 * What the shell asked for with `openbot:open`: a tab's root is a tab tap; any other page (a
 * notification's) opens in the tab that owns it, on top of where that tab was. False outside the
 * shell's navigation, where the caller opens it as before.
 */
export function openFromShell(location: string): boolean {
  if (!stacks || !apply) return false;
  if (rootTabOf(location)) {
    apply(tapTab(stacks, location));
    return true;
  }
  const owner = tabForPath(pathOf(location)) ?? stacks.current;
  apply(pushLocation({ ...stacks, current: owner }, location));
  return true;
}

/** Where each list was scrolled, by location, while the person was elsewhere. */
const scrolls = new Map<string, number>();

/** The scrolling part of a list the shell shows as a tab: a sidebar panel's content. */
const LIST = '[data-slot="section-panel"] [data-slot="sidebar-content"]';

function saveScroll(location: string) {
  const list = document.querySelector(LIST);
  if (list) scrolls.set(location, list.scrollTop);
}

/**
 * A list being put back where it was, while it is: the `route` for its page waits for it
 * (`whenScrollRestored`), so the app drops its snapshot only once nothing will jump.
 */
let restoring: { done: Promise<void>; finish: () => void } | null = null;

/**
 * Ends a list's restore that is still under way: the page is moving on (a tab tap, another page),
 * so whatever waits for it (the route of the page being left) is released, not held behind a list
 * that is no longer on screen.
 */
function stopRestoring() {
  restoring?.finish();
}

/** Puts `location`'s list back where it was, once it has drawn enough to scroll that far. */
function restoreScroll(location: string) {
  const saved = scrolls.get(location);
  if (!saved) return;
  let frames = 0;
  let settle = () => {};
  const done = new Promise<void>((resolve) => {
    settle = resolve;
  });
  const finish = () => {
    if (restoring === current) restoring = null;
    settle();
  };
  const current = { done, finish };
  restoring = current;
  const tick = () => {
    if (restoring !== current) return;
    const list = document.querySelector(LIST);
    if (list) {
      list.scrollTop = saved;
      if (Math.abs(list.scrollTop - saved) < 2) return finish();
    }
    // About a second at most: a list that can no longer scroll that far is shown where it can.
    if (++frames < 60) requestAnimationFrame(tick);
    else finish();
  };
  requestAnimationFrame(tick);
}

/** Runs `then` once no list is being put back (at once, mostly). */
export function whenScrollRestored(then: () => void): () => void {
  let live = true;
  const pending = restoring;
  if (!pending) then();
  else void pending.done.then(() => live && then());
  return () => {
    live = false;
  };
}

/** The app's answer to `will-navigate`: it holds its snapshot, so the page may change. */
export const NAVIGATE_OK = "openbot:navigate-ok";
/** How long the page waits for that answer before it goes ahead anyway. */
export const NAVIGATE_OK_MS = 120;

/**
 * What is drawn over the page for a moment: a menu, a select's list, a popover, a tooltip, a sheet
 * or a dialog, as the primitives portal them (Base UI). The toasts' region, always there, is not.
 */
const OVERLAY =
  '[data-base-ui-portal] :is([role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"], [role="tooltip"], [data-slot$="-content"], [data-slot$="-popup"])';

function overlayOnScreen(): Element | null {
  for (const element of document.querySelectorAll(OVERLAY))
    if (!element.closest('[data-slot="toast-viewport"]')) return element;
  return null;
}

/** How long a navigation may be held for an overlay to go, at most, and in frames. */
const OVERLAY_MS = 100;
const OVERLAY_FRAMES = 2;

/**
 * Runs `then` once no overlay is on screen and that has been drawn, so the app's picture of the page
 * at `will-navigate` has no menu open in it. With none, at once. An item's own press usually closes
 * its menu by the next frame; one still open then is sent Escape, as a person would close it.
 * Never more than `OVERLAY_FRAMES` frames and the frame that draws its going, and never more than
 * `OVERLAY_MS`. Its exit animation is off in the shell (styles.css), so it goes at once.
 */
function withoutOverlays(then: () => void): void {
  if (!overlayOnScreen()) {
    then();
    return;
  }
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    clearTimeout(cap);
    then();
  };
  const cap = setTimeout(finish, OVERLAY_MS);
  let frames = 0;
  const tick = () => {
    if (done) return;
    const open = overlayOnScreen();
    // Gone: one more frame, so its going is drawn before the app takes its picture.
    if (!open) return void requestAnimationFrame(finish);
    frames += 1;
    if (frames === 1)
      open.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          code: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
    if (frames > OVERLAY_FRAMES) return finish();
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/**
 * Tells the app a navigation the page started is coming (`will-navigate`), then runs `go`: at once,
 * or on iOS, where the app takes a snapshot of the page for its swipe back, once the app answers
 * `openbot:navigate-ok` or after `NAVIGATE_OK_MS`, whichever is first. Never waits where nothing
 * received the message, nor on Android, which does not answer.
 */
function announce(direction: Direction, next: TabStacks, go: () => void): void {
  leaving += 1;
  withoutOverlays(() =>
    say(direction, next, () => {
      leaving = Math.max(0, leaving - 1);
      go();
    }),
  );
}

/** `announce`, once nothing is drawn over the page. */
function say(direction: Direction, next: TabStacks, go: () => void): void {
  const message = {
    type: "will-navigate",
    tab: next.current,
    direction,
    depth: next.stacks[next.current].length,
  } as const;
  if (nativeShell()?.platform !== "ios" || !shellListens()) {
    tellShell(message);
    go();
    return;
  }
  // Listening before it is said, so an answer given at once is not missed.
  let gone = false;
  const once = () => {
    if (gone) return;
    gone = true;
    clearTimeout(timer);
    window.removeEventListener(NAVIGATE_OK, once);
    go();
  };
  const timer = setTimeout(once, NAVIGATE_OK_MS);
  window.addEventListener(NAVIGATE_OK, once);
  tellShell(message);
}

function scrollListToTop() {
  document.querySelector(LIST)?.scrollTo({ top: 0, behavior: "smooth" });
}

/** Mounted once, at the root, next to the reports and Desktop's open requests. */
export function useTabNavigation(): void {
  const router = useRouter();
  useEffect(() => {
    if (!nativeShell()) return;
    const history = router.history;
    const here = () =>
      `${history.location.pathname}${history.location.search}${history.location.hash}`;
    /** Signing out, or a session that ran out, ends on the sign-in page: no stack survives it. */
    const signedOut = (location: string) => pathOf(location) === "/sign";
    stacks ??= signedOut(here()) ? cleared() : stacksFor(here());
    const push = history.push;
    const replace = history.replace;

    /** Whether going from `from` to `to` changes the page, as opposed to its search or fragment. */
    const changesPage = (from: string, to: string) =>
      pathOf(from) !== pathOf(to);
    /**
     * The page being left changing its own address (a sheet closed for the app's picture, whose
     * close is a navigation): written to the address, and no step of the stack, which already has
     * the page being opened on top. Back from that page returns to this one as it was left.
     */
    const withinPageBeingLeft = (from: string, to: string) =>
      leaving > 0 && !signedOut(to) && !changesPage(from, to);

    /**
     * From one tab of a page to another (a Bot's Overview, Proactivity and Settings, which are
     * links): the page changes in place, as a native app's tabs do. One step of the stack, so Back
     * leaves the page, and a screen opened from a tab goes back to that tab.
     *
     * FOUND ON THE MOCK STACK when a Bot's page got its tabs: each tab pressed was a page pushed,
     * so Back on a Bot's page walked back through every tab looked at before it reached Bots.
     */
    const betweenTabsOfOnePage = (from: string, to: string) => {
      const page = tabbedPageOf(pathOf(from));
      return (
        page !== null &&
        page === tabbedPageOf(pathOf(to)) &&
        changesPage(from, to)
      );
    };

    history.push = (path, state, options) => {
      stopRestoring();
      const from = here();
      if (withinPageBeingLeft(from, path)) return replace(path, state, options);
      if (!signedOut(path) && betweenTabsOfOnePage(from, path))
        return history.replace(path, state, options);
      saveScroll(from);
      const next = signedOut(path)
        ? null
        : pushLocation(stacks ?? stacksFor(from), path);
      stacks = next ? next.state : cleared();
      if (signedOut(path) || !changesPage(from, path))
        replace(path, state, options);
      else
        announce(next?.back ? "back" : "push", stacks, () =>
          replace(path, state, options),
        );
    };
    history.replace = (path, state, options) => {
      stopRestoring();
      const from = here();
      if (withinPageBeingLeft(from, path)) return replace(path, state, options);
      const next = signedOut(path)
        ? null
        : replaceLocation(stacks ?? stacksFor(from), path);
      stacks = next ? next.state : cleared();
      if (signedOut(path) || !changesPage(from, path))
        replace(path, state, options);
      else
        announce(next?.back ? "back" : "replace", stacks, () =>
          replace(path, state, options),
        );
    };
    apply = (next, direction) => {
      if (next.show !== here()) stopRestoring();
      const from = here();
      if (next.show !== from) saveScroll(from);
      stacks = next.state;
      if (next.scrollToTop) scrollListToTop();
      if (next.show === from) return;
      const go = () => {
        replace(next.show);
        restoreScroll(next.show);
      };
      if (direction && changesPage(from, next.show))
        announce(direction, next.state, go);
      else go();
    };
    // Back the app asked for: popped as the page's own Back is, but not announced, since the app
    // started it and already knows.
    const onBack = () => {
      if (stacks && apply && canGoBack(stacks)) apply(goBack(stacks));
    };
    window.addEventListener(BACK_REQUEST, onBack);
    return () => {
      history.push = push;
      history.replace = replace;
      apply = null;
      leaving = 0;
      window.removeEventListener(BACK_REQUEST, onBack);
    };
  }, [router]);
}
