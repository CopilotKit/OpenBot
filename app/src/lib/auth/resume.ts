/**
 * Where somebody goes once they are signed in, when they were sent to sign-in carrying a handle.
 *
 * This is the return half of the decision `signInUrlFor` makes on the way out (server/src/plugins/
 * routes.ts): the verifier sends a browser with no session here carrying its `flow_id`, and this is
 * what lets signing back in as the same person pick that flow up where it was left.
 *
 * THE HANDLE IS A VALUE, NEVER A DESTINATION. `flow_id` arrives in a URL and is therefore somebody
 * else's input. It is encoded into a path this code builds, on an origin this code was given. It is
 * never used as a redirect target, never concatenated into one: a handle that can only ever be a
 * query value on this deployment's own verifier cannot be pointed anywhere else.
 *
 * `/sign?next=` is the one return address sign-in takes: the page a signed-out person opened, which
 * the signed-in gate (`routes/_authed.tsx`) sends along so they land back on it. It is somebody
 * else's input too, so only a path on this app's own origin is followed ({@link signInReturnPath}),
 * joined to the origin this code was given. Anything else is no return address at all, and the
 * person lands on home as they always did.
 */
import { fittedReturn } from "./return-address";

/**
 * The route that resumes a flow. This deployment's own, on its own origin. OpenBot Desktop's window
 * opens it with no handle to finish the one its person's browser brought back
 * (`lib/plugins/finish-on-return.ts`).
 */
export const VERIFIER_PATH = "/api/plugins/arcade/verify";

/**
 * Longer than any handle the server issues, short enough that a crafted link cannot make the
 * callback URL arbitrarily large. Over the cap the value is not truncated: a truncated handle is a
 * different handle, so it is treated as no handle at all.
 */
const MAX_FLOW_ID_LENGTH = 256;

function usable(flowId: string | undefined): flowId is string {
  return (
    typeof flowId === "string" &&
    flowId.length > 0 &&
    flowId.length <= MAX_FLOW_ID_LENGTH
  );
}

/** The verifier's path with the handle as a query value, or null when there is no usable handle. */
export function verifierPathFor(flowId: string | undefined): string | null {
  return usable(flowId)
    ? `${VERIFIER_PATH}?flow_id=${encodeURIComponent(flowId)}`
    : null;
}

/**
 * Longer than any page's path in this app once a long query is parked (`fittedReturn`). Whether it
 * fits with the origin in front is {@link resumeUrlFor}'s to decide.
 */
const MAX_RETURN_PATH_LENGTH = 2000;

/** A character a browser drops or rewrites inside an address: `/\t/evil.test` opens `//evil.test`. */
function unsafeInPath(path: string): boolean {
  for (let index = 0; index < path.length; index += 1) {
    const code = path.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f || code === 0x5c) return true;
  }
  return false;
}

/** Stands in for this app's origin while a path is read, so nothing about the real one matters. */
const PROBE_ORIGIN = "http://openbot.invalid";

/**
 * The page somebody was on when they were sent to sign in, as a path on this app (path, query and
 * fragment), or undefined when `next` is not one.
 *
 * Only a path that starts with a single `/` is one: never an address with a scheme or a host, never
 * `//host` (another origin, to a browser), never a backslash or a control character a browser
 * would read its way to another origin through. Home (`/`) and the sign-in screen itself are no
 * return address either: home is where sign-in lands anyway, and sign-in returning to sign-in
 * would go round. Home with a query (`/?ask=`) is one: what the query holds would be lost.
 */
export function signInReturnPath(next: unknown): string | undefined {
  if (typeof next !== "string") return undefined;
  if (next.length === 0 || next.length > MAX_RETURN_PATH_LENGTH)
    return undefined;
  if (!next.startsWith("/") || next.startsWith("//")) return undefined;
  if (unsafeInPath(next)) return undefined;
  let url: URL;
  try {
    url = new URL(next, PROBE_ORIGIN);
  } catch {
    return undefined;
  }
  if (url.origin !== PROBE_ORIGIN) return undefined;
  // Home with a query is a page of its own: `/?ask=` starts the box with words.
  if ((url.pathname === "/" && !url.search) || url.pathname === "/sign")
    return undefined;
  return `${url.pathname}${url.search}${url.hash}`;
}

/**
 * Where sign-in should send the browser back to: the verifier carrying the handle; else the page
 * the person was on (`next`, when {@link signInReturnPath} takes it), on this origin; else the
 * origin itself. Never longer than the longest return address (`RETURN_ADDRESS_MAX`) with the origin: past it, the page's
 * path alone, else the origin (`fittedReturn`; the signed-in gate parked the query already).
 * Pure, so the resume is pinned without a DOM, a router or Better Auth.
 */
export function resumeUrlFor(
  origin: string,
  flowId: string | undefined,
  next?: string,
): string {
  const path = verifierPathFor(flowId) ?? signInReturnPath(next);
  if (path === undefined || path === null) return origin;
  const fitted = fittedReturn(`${origin}${path}`, { park: false });
  // Home without the query it was too long to keep is just the origin, as any other way home is.
  return fitted === `${origin}/` ? origin : fitted;
}

/**
 * The phone app's sign-in hand-off, on this origin (the server's hand-off contract, "Returning
 * through /sign"). On a self-hosted OpenBot a signed-out sign-in sheet lands on `/sign` carrying
 * `shell_challenge`, `shell_platform` and `shell_callback`; once signed in, the sheet goes on to the
 * hand-off, which shows "Continue to the OpenBot app", rather than into the web app inside the sheet.
 */
export const SHELL_HANDOFF_PATH = "/api/auth/shell/handoff";

/** What `/sign` was handed for the sheet, as its search names it. */
export type ShellReturnSearch = {
  shell_challenge?: string;
  shell_platform?: string;
  shell_callback?: string;
};

/** A PKCE S256 challenge: 43 characters of base64url, nothing else. */
const SHELL_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;

/**
 * The hand-off's path, built here from the 3 values once each checks out: the challenge exactly 43
 * base64url characters, the platform absent, `ios` or `android`, the callback absent or `https`.
 * Anything else and all 3 are ignored (null). Values, never an address: as with `flow_id`, nothing
 * taken from the query is ever a place to go.
 */
export function shellHandoffPathFor(search: ShellReturnSearch): string | null {
  const challenge = search.shell_challenge;
  const platform = search.shell_platform;
  const callback = search.shell_callback;
  if (typeof challenge !== "string" || !SHELL_CHALLENGE.test(challenge))
    return null;
  if (platform !== undefined && platform !== "ios" && platform !== "android")
    return null;
  if (callback !== undefined && callback !== "https") return null;
  return [
    `${SHELL_HANDOFF_PATH}?challenge=${challenge}`,
    platform ? `&platform=${platform}` : "",
    callback ? `&callback=${callback}` : "",
  ].join("");
}

/**
 * Where sign-in on `/sign` sends the browser back to: the phone app's hand-off when the sheet's
 * values check out (they win over `flow_id` and `next`: the sheet is the app's), else as
 * `resumeUrlFor` says.
 */
export function signInReturnUrlFor(
  origin: string,
  search: ShellReturnSearch & { flow_id?: string; next?: string },
): string {
  const handoff = shellHandoffPathFor(search);
  return handoff === null
    ? resumeUrlFor(origin, search.flow_id, search.next)
    : `${origin}${handoff}`;
}
