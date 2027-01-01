import { flushSync } from "react-dom";

/**
 * Every view transition in the app starts here (view-transition-guard.test.ts holds every other
 * file to it), so none can end in an error on a slow page.
 *
 * FOUND ON STAGING, 1 JAN 2027: making a Bot threw "Transition was aborted because of timeout in DOM
 * update" into the page. The transition's update waited for the new Bot's first view with
 * requestAnimationFrame. While a view transition's update runs, the page's rendering is suppressed,
 * and a document whose rendering is suppressed runs no animation frame callbacks (HTML, "update the
 * rendering", step 3), so the wait never ended. The browser gave up after its own timeout and
 * rejected the transition's `ready` with a TimeoutError, which nothing handled.
 *
 * So, as the platform's guidance says (developer.chrome.com, "Same-document view transitions":
 * the page is frozen while the update runs, so keep it short, and wait for anything with an
 * aggressive timeout; catch `ready` so a transition that can't start doesn't break the app):
 *
 * - The update commits the change at once (`flushSync`), and never waits on the network, a frame or
 *   a timer of its own. What it may wait for is `drawn`: something already on its way into the
 *   page, watched without animation frames, for at most `withinMs`.
 * - A new view that isn't drawn in that time isn't animated to: the transition is skipped, and the
 *   change stands as it was made.
 * - Every promise the transition has is handled, so a transition the browser skips, aborts or times
 *   out is never an error.
 * - Without the API, with reduced motion, or in a hidden tab, the change is made with no transition.
 *
 * `commit` runs exactly once, whatever happens. `ended` runs once, after the transition (or at once
 * when there is none).
 */
export function changeView({
  commit,
  drawn,
  withinMs = DRAWN_WITHIN_MS,
  notDrawn,
  ended,
}: {
  /** The change itself: made at once, with or without a transition. */
  commit: () => void;
  /** Whether the new view is drawn yet, asked as the page changes. */
  drawn?: () => boolean;
  /** How long the update may wait for `drawn`. */
  withinMs?: number;
  /** When the new view wasn't drawn in time and the transition is skipped: a motion of its own instead. */
  notDrawn?: () => void;
  /** After the transition, or at once when there is none. */
  ended?: () => void;
}): "transition" | "none" {
  const start = (
    document as Document & {
      startViewTransition?: (update: () => Promise<void> | void) => {
        ready: Promise<void>;
        finished: Promise<void>;
        updateCallbackDone: Promise<void>;
        skipTransition: () => void;
      };
    }
  ).startViewTransition?.bind(document);
  if (!start || motionQuiet()) {
    commit();
    ended?.();
    return "none";
  }
  let committed = false;
  let transition: ReturnType<typeof start> | undefined;
  try {
    transition = start(async () => {
      committed = true;
      flushSync(commit);
      if (drawn && !(await appeared(drawn, withinMs))) {
        notDrawn?.();
        transition?.skipTransition();
      }
    });
  } catch {
    // A browser that refuses to start one (a hidden document, another in the way) still changes.
    if (!committed) commit();
    ended?.();
    return "none";
  }
  const ignore = () => {};
  // Skipped, aborted or timed out, a transition is not an error: the change is made either way.
  transition.ready.catch(ignore);
  transition.updateCallbackDone.catch(ignore);
  void transition.finished.catch(ignore).finally(() => ended?.());
  return "transition";
}

/** Whether this browser has view transitions at all. */
export function viewTransitions(): boolean {
  return "startViewTransition" in document;
}

/** The longest an update waits for its new view: the page is frozen meanwhile. */
export const DRAWN_WITHIN_MS = 200;

/** Whether motion should be left out: reduced motion, a hidden tab, or a person using the keyboard. */
export function motionQuiet(): boolean {
  return (
    document.hidden ||
    document.documentElement.hasAttribute("data-keys") ||
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true
  );
}

/**
 * Resolves true once `drawn` says so, false after `withinMs`. Watched with a MutationObserver and a
 * timer, which run while rendering is suppressed; never with animation frames, which don't.
 */
export function appeared(
  drawn: () => boolean,
  withinMs: number,
): Promise<boolean> {
  if (drawn()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const watch = new MutationObserver(() => {
      if (drawn()) done(true);
    });
    const timer = window.setTimeout(() => done(drawn()), withinMs);
    function done(seen: boolean) {
      watch.disconnect();
      window.clearTimeout(timer);
      resolve(seen);
    }
    watch.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
    });
  });
}
