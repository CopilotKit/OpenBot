import { recordDesktopInstallation } from "@/lib/api/generated/product-events/product-events";
import { idempotencyKey } from "@/lib/api/request";
import { ClientError, retryAfterOf, tryClient } from "@/lib/client";
import {
  tellDesktopSignedIn,
  type WindowSignInFailure,
} from "@/lib/desktop/window-sign-in";
import { waitAfterFailure, waitOut } from "@/lib/failure-wait";
import { BUSY, TOO_MANY_REQUESTS } from "@/lib/load-failure";
import { signInReturnPath } from "./resume";

/** How long a window's code refused 429 is sent again for: a one-time code is short-lived. */
const SEND_AGAIN_WITHIN_MS = 30_000;

/**
 * OpenBot Desktop's window swapping a one-time code for its session cookie, at `/desktop/signed-in`.
 *
 * The person signed in in their own browser, and that browser handed Desktop a one-time code. Desktop
 * points the window at `/desktop/signed-in#code=…&code_verifier=…&next=…`. The fragment never
 * reaches a server or a log, and it is taken off the address at once, so neither the history nor a
 * reload has it. The page then asks this OpenBot, from its own origin, for a session in exchange
 * (`POST /api/auth/window/session`), and the answer sets the session cookie as any sign-in does.
 *
 * On OpenBot Cloud, while the person shares usage data, Desktop also puts its installation's
 * usage-data id in the fragment (`&installation_id=…`). Once the code is traded, the page tells
 * OpenBot Cloud which installation signed in (`recordDesktopInstallation`), so usage data can join
 * what the installation did before the sign-in with what the person does after it. Desktop decides:
 * it never puts the id in the fragment for a company's OpenBot, its staging copy, or with usage data
 * off, and the page sends only what it was given.
 */

/** Where the window's code is swapped for a session. Sign-in's own, outside the API. */
export const WINDOW_SESSION_PATH = "/api/auth/window/session";

/** What Desktop put after `#`. */
export type WindowSignIn = {
  code: string | null;
  codeVerifier: string | null;
  /** A path on this app, or home. Never another origin. */
  next: string;
  /**
   * The OpenBot Desktop installation's usage-data id, a random (version 4) UUID, when Desktop put one
   * in. Null when it didn't (another OpenBot than Cloud, usage data off, an older Desktop) or when
   * what it put is not one.
   */
  installationId: string | null;
};

/** The fragment's key for the installation's id, as Desktop writes it (connected/window.rs). */
export const INSTALLATION_ID_KEY = "installation_id";

/** A random (version 4) UUID, in either case: the only id the operation takes. */
const VERSION_4_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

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
    installationId: onlyInstallationId(fragment.getAll(INSTALLATION_ID_KEY)),
  };
}

/** The one id Desktop put in, when it is one: none, two or a malformed one is no id at all. */
function onlyInstallationId(given: string[]): string | null {
  const [id] = given;
  return given.length === 1 && VERSION_4_UUID.test(id) ? id : null;
}

/**
 * Tell OpenBot which Desktop installation the person just signed in from. Best effort, once per
 * sign-in: a new Idempotency-Key, no retry, and with keepalive, so it still leaves as the page goes
 * on. Never throws. Only a 204 counts: anything else is logged by its status alone, never with the
 * id or what came back. An OpenBot without the operation answers 404, which changes nothing.
 */
export async function recordInstallation(
  installationId: string,
): Promise<void> {
  let status = 0;
  try {
    await recordDesktopInstallation(
      { installationId },
      { "Idempotency-Key": idempotencyKey() },
      {
        keepalive: true,
        // A refusal asking for the hosted sign-in to be renewed starts no renewal here, and the
        // report is not kept to be sent again: it is sent once, and the window goes on.
        renew: false,
        onResponse: (response) => {
          status = response.status;
        },
      },
    );
  } catch (error) {
    if (error instanceof ClientError) status = error.status;
    if (status) console.warn(NOT_RECORDED, status);
    else console.warn("The Desktop installation could not be recorded.");
    return;
  }
  if (status !== 204) console.warn(NOT_RECORDED, status);
}

const NOT_RECORDED = "The Desktop installation was not recorded.";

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
    const started = Date.now();
    let response = await send();
    if (response.status === 403) response = await send();
    /*
     * Refused 429 ("try again shortly"), the code is not spent: it is sent again on the app's one
     * rule for asking again (doubled, jittered, never sooner than Retry-After, lib/failure-wait.ts),
     * while the code is young. It was taken as a refusal, and the window stayed signed out.
     */
    for (let refused = 1; response.status === TOO_MANY_REQUESTS; refused++) {
      const busy = new ClientError(
        BUSY,
        TOO_MANY_REQUESTS,
        undefined,
        undefined,
        retryAfterOf(response),
      );
      const wait = waitAfterFailure(busy, refused, 1_000) ?? 1_000;
      if (Date.now() + wait > started + SEND_AGAIN_WITHIN_MS) break;
      await waitOut(wait);
      response = await send();
    }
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
  record: recordInstallation,
};

let once: Promise<WindowSessionAnswer> | null = null;

/**
 * Take the fragment and swap its code, once per page however often the page is drawn: the code is
 * spent by the first try. Signed in, the page records the installation when Desktop gave its id,
 * without waiting for the answer, tells Desktop (`window_signed_in`), and the window goes on to
 * `next`, replacing this page in the history. A failed swap records nothing.
 */
export function finishWindowSignIn(): Promise<WindowSessionAnswer> {
  once ??= (async (): Promise<WindowSessionAnswer> => {
    const { code, codeVerifier, next, installationId } = takeWindowSignIn();
    if (!code || !codeVerifier)
      return { signedIn: false, reason: "invalid_code" };
    const answer = await redeemWindowSignIn(code, codeVerifier);
    if (answer.signedIn) {
      if (installationId) void windowSessionDeps.record(installationId);
      await tellDesktopSignedIn();
      windowSessionDeps.go(next);
    }
    return answer;
  })();
  return once;
}
