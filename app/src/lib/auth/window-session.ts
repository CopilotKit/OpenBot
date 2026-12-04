import { tryClient } from "@/lib/client";
import {
  tellDesktopSignedIn,
  type WindowSignInFailure,
} from "@/lib/desktop/window-sign-in";
import { signInReturnPath } from "./resume";

/**
 * OpenBot Desktop's window swapping a one-time code for its session cookie, at `/desktop/signed-in`.
 *
 * The person signed in in their own browser, and that browser handed Desktop a one-time code. Desktop
 * points the window at `/desktop/signed-in#code=…&code_verifier=…&next=…`. The fragment never
 * reaches a server or a log, and it is taken off the address at once, so neither the history nor a
 * reload has it. The page then asks this OpenBot, from its own origin, for a session in exchange
 * (`POST /api/auth/window/session`), and the answer sets the session cookie as any sign-in does.
 */

/** Where the window's code is swapped for a session. Sign-in's own, outside the API. */
export const WINDOW_SESSION_PATH = "/api/auth/window/session";

/** What Desktop put after `#`. */
export type WindowSignIn = {
  code: string | null;
  codeVerifier: string | null;
  /** A path on this app, or home. Never another origin. */
  next: string;
};

/**
 * Read the code, its verifier and where to go from the address's fragment, and take the fragment off
 * the address and out of the history at once.
 */
export function takeWindowSignIn(): WindowSignIn {
  const fragment = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  if (window.location.hash) {
    const clean = `${window.location.pathname}${window.location.search}`;
    window.history.replaceState(window.history.state, "", clean);
  }
  return {
    code: fragment.get("code") || null,
    codeVerifier: fragment.get("code_verifier") || null,
    next: signInReturnPath(fragment.get("next")) ?? "/",
  };
}

/** How the swap ended: signed in, or why not. */
export type WindowSessionAnswer =
  | { signedIn: true }
  | { signedIn: false; reason: WindowSignInFailure };

/**
 * Swap the code for a session. A refusal is an answer here, so nothing is thrown: a code that is
 * unknown, used, expired or doesn't match its verifier, or a window already signed in as somebody
 * else (`400 invalid_code`), any other refusal, and no answer at all.
 *
 * A request OpenBot refused for where it came from (`403 invalid_origin`, its Origin or
 * Sec-Fetch-Site) leaves the code unspent, so it is sent once more before it counts as refused.
 */
export async function redeemWindowSignIn(
  code: string,
  codeVerifier: string,
): Promise<WindowSessionAnswer> {
  const send = () =>
    tryClient(WINDOW_SESSION_PATH, {
      method: "POST",
      body: { code, code_verifier: codeVerifier },
    });
  try {
    let response = await send();
    if (response.status === 403) response = await send();
    if (response.ok) return { signedIn: true };
    return {
      signedIn: false,
      reason: response.status === 400 ? "invalid_code" : "refused",
    };
  } catch {
    return { signedIn: false, reason: "unreachable" };
  }
}

/** What the page does with the window, kept here so a test can stand in for it. */
export const windowSessionDeps = {
  go: (path: string) => window.location.replace(path),
};

let once: Promise<WindowSessionAnswer> | null = null;

/**
 * Take the fragment and swap its code, once per page however often the page is drawn: the code is
 * spent by the first try. Signed in, the page tells Desktop (`window_signed_in`), and the window
 * goes on to `next`, replacing this page in the history.
 */
export function finishWindowSignIn(): Promise<WindowSessionAnswer> {
  once ??= (async (): Promise<WindowSessionAnswer> => {
    const { code, codeVerifier, next } = takeWindowSignIn();
    if (!code || !codeVerifier)
      return { signedIn: false, reason: "invalid_code" };
    const answer = await redeemWindowSignIn(code, codeVerifier);
    if (answer.signedIn) {
      await tellDesktopSignedIn();
      windowSessionDeps.go(next);
    }
    return answer;
  })();
  return once;
}
