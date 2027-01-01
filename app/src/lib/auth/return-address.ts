/**
 * THE PAGE TO COME BACK TO, SHORT ENOUGH TO TRAVEL.
 *
 * Signing in, and renewing a hosted sign-in, leave the app and come back to the page the person was
 * on. That page's address rides inside another address the whole way (`returnTo`, `?next=`, Better
 * Auth's `callbackURL`), and every hop has a cap: the server refuses a sign-out `returnTo` past 2,048
 * characters and a sign-in one past 16,384, and proxies refuse a request line past 8 KB. Some pages
 * are long: home with `?ask=` (2,000 characters of words, nine times that once non-Latin text is
 * percent-encoded) and the what-if page's `?action=` (an action as JSON, any length).
 *
 * One rule for all of them: a return address longer than {@link RETURN_ADDRESS_MAX} goes back to the
 * page's path alone, with a short handle ({@link PARKED_PARAM}) in place of its query. The query and
 * fragment (the words, the action) wait in this tab's sessionStorage under that handle, and
 * {@link restoreParkedReturn} puts them back on the address before the router reads it, so the page
 * opens exactly as it was. sessionStorage outlives a trip to another site in the same tab, which is
 * the trip sign-in makes. Where there is no storage, the page opens without its query rather than
 * not at all; a path that is itself too long falls back to home.
 *
 * Imports nothing of the app, so the transport (`lib/client.ts`) and the router can both use it.
 */

/**
 * The longest return address sent anywhere, origin, path, query and fragment, as the address is
 * written (percent-encoded). The smallest cap the server puts on a return address, and what fits
 * any proxy even once it is encoded again inside another address.
 */

import { sessionStore } from "@openbot/shared/browser-storage";

export const RETURN_ADDRESS_MAX = 2048;

/**
 * The longest page a sign-in carries back as `?next=` (path, query and fragment, as written): longer
 * than any page's path in this app once a long query is parked.
 */
export const MAX_RETURN_PATH_LENGTH = 2000;

/** The query parameter that names a parked query on the way back. */
export const PARKED_PARAM = "openbot-return";

/** How long a parked query waits: a sign-in can take a while, with an email code. */
const PARKED_TTL_MS = 60 * 60_000;

const PREFIX = "openbot-parked-return:";

type Parked = { path: string; rest: string; at: number };

/** What the page does, kept here so a test can stand in for the browser. */
export const returnAddressDeps = {
  now: () => Date.now(),
  handle: (): string => {
    const bytes = new Uint8Array(9);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
      "",
    );
  },
  storage: (): Storage | null => {
    try {
      return sessionStore();
    } catch {
      return null;
    }
  },
};

/** Parks `rest` (a query and fragment) for `path`, and answers the handle, or null with nowhere to keep it. */
function park(path: string, rest: string): string | null {
  const storage = returnAddressDeps.storage();
  if (!storage) return null;
  const handle = returnAddressDeps.handle();
  try {
    forgetExpired(storage);
    const parked: Parked = { path, rest, at: returnAddressDeps.now() };
    storage.setItem(`${PREFIX}${handle}`, JSON.stringify(parked));
    return handle;
  } catch {
    // Full, or refused: the page opens without its query.
    return null;
  }
}

function forgetExpired(storage: Storage) {
  const now = returnAddressDeps.now();
  const keys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key?.startsWith(PREFIX)) keys.push(key);
  }
  for (const key of keys) {
    const parked = read(storage.getItem(key));
    if (!parked || now - parked.at > PARKED_TTL_MS) storage.removeItem(key);
  }
}

function read(value: string | null): Parked | null {
  if (value === null) return null;
  try {
    const parked = JSON.parse(value) as Parked;
    return typeof parked?.path === "string" &&
      typeof parked.rest === "string" &&
      typeof parked.at === "number"
      ? parked
      : null;
  } catch {
    return null;
  }
}

/**
 * `href` (an absolute address on this app) as a return address no longer than
 * {@link RETURN_ADDRESS_MAX} less `reserve` (room the caller adds to it after, such as a marker):
 * `href` itself when it fits; else its path with its query and fragment parked
 * (`park`, the default) or dropped; else the origin's home.
 */
export function fittedReturn(
  href: string,
  options: { reserve?: number; park?: boolean } = {},
): string {
  const max = RETURN_ADDRESS_MAX - (options.reserve ?? 0);
  if (href.length <= max) return href;
  const url = new URL(href);
  const back = new URL(url.pathname, url.origin);
  const rest = `${url.search}${url.hash}`;
  if (options.park !== false && rest) {
    const handle = park(url.pathname, rest);
    if (handle) back.searchParams.set(PARKED_PARAM, handle);
  }
  return back.href.length <= max ? back.href : `${url.origin}/`;
}

/**
 * The same rule for a path on this app (path, query and fragment), as the signed-in gate carries
 * it in `/sign?next=`: fitted as it would be on `origin`, and answered as a path again. It fits
 * `?next=` too ({@link MAX_RETURN_PATH_LENGTH}): a page whose address fits with the origin but whose
 * path is longer than a `?next=` takes is parked, never dropped.
 */
export function fittedReturnPath(
  path: string,
  origin: string = window.location.origin,
): string {
  const reserve = Math.max(
    0,
    RETURN_ADDRESS_MAX - (MAX_RETURN_PATH_LENGTH + origin.length),
  );
  const fitted = new URL(fittedReturn(new URL(path, origin).href, { reserve }));
  return `${fitted.pathname}${fitted.search}${fitted.hash}`;
}

/**
 * Back from a trip with a parked query: puts the query and fragment back on this page's address,
 * and the handle off it, before anything reads the address. Any other parameter that came back
 * (a renewal's marker) stays. A handle that is unknown, spent, expired or for another path only
 * comes off. Run once, before the router is made.
 */
export function restoreParkedReturn(): void {
  if (typeof window === "undefined") return;
  const here = new URL(window.location.href);
  const handle = here.searchParams.get(PARKED_PARAM);
  if (handle === null) return;
  const storage = returnAddressDeps.storage();
  let parked: Parked | null = null;
  try {
    const key = `${PREFIX}${handle}`;
    parked = read(storage?.getItem(key) ?? null);
    storage?.removeItem(key);
  } catch {
    parked = null;
  }
  // The rest of what came back, written as it came (never re-serialized, which would turn `%20` into `+`).
  const others = window.location.search
    .slice(1)
    .split("&")
    .filter((pair) => pair !== "" && pair.split("=")[0] !== PARKED_PARAM);
  let address = `${here.pathname}${others.length ? `?${others.join("&")}` : ""}${here.hash}`;
  if (
    parked &&
    parked.path === here.pathname &&
    returnAddressDeps.now() - parked.at <= PARKED_TTL_MS
  ) {
    const hashAt = parked.rest.indexOf("#");
    const search = hashAt === -1 ? parked.rest : parked.rest.slice(0, hashAt);
    const hash = hashAt === -1 ? "" : parked.rest.slice(hashAt);
    const pairs = [search.replace(/^\?/, ""), ...others].filter(Boolean);
    address = `${parked.path}${pairs.length ? `?${pairs.join("&")}` : ""}${hash || here.hash}`;
  }
  window.history.replaceState(window.history.state, "", address);
}
