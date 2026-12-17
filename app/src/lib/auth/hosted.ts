/** A hosted OpenBot's sign-in: with the person's account with OpenBot by CopilotKit. */

import { sessionStore } from "@openbot/shared/browser-storage";
import { parseSearchText } from "@/lib/search-text";
import { MAX_RETURN_PATH_LENGTH } from "./resume";
import { RETURN_ADDRESS_MAX } from "./return-address";

/** Where a hosted OpenBot's sign-in starts: the server sends the browser on to that sign-in and back. */
export const HOSTED_SIGN_IN_PATH = "/api/auth/hosted/sign-in";

/**
 * Where a hosted OpenBot's sign-out ends: the server signs this browser out of OpenBot by CopilotKit too, then
 * sends it back. Without it, the next person to choose "Continue with OpenBot by CopilotKit" in this browser is
 * signed straight back in as the person who just signed out.
 */
export const HOSTED_SIGN_OUT_PATH = "/api/auth/hosted/sign-out";

/**
 * The address that signs somebody in through the hosted sign-in and brings them back to `returnTo`,
 * an address on this OpenBot. Opened as a page, not fetched: the browser leaves for the hosted
 * sign-in. The server sends a person back only to its own origin, whatever this says.
 */
export function hostedSignInAddress(
  returnTo: string,
  invitation?: HostedInvitation,
  attribution?: SignUpAttribution,
): string {
  const query = [`returnTo=${encodeURIComponent(returnTo)}`];
  const clickAt = query.length;
  if (invitation) {
    if (invitation.ticket)
      query.push(`invitationTicket=${encodeURIComponent(invitation.ticket)}`);
    if (invitation.ticket && invitation.signUp)
      query.push("invitationSignUp=true");
    if (invitation.organizationId)
      query.push(
        `organizationId=${encodeURIComponent(invitation.organizationId)}`,
      );
  }
  /*
   * The click in whatever room the rest leaves inside a request line, its own budget at most
   * (`fitted`): a long return address can't make the sign-in's request too long to be served.
   */
  if (attribution) {
    const rest = sentLength(`${HOSTED_SIGN_IN_PATH}?${query.join("&")}`);
    const room = REQUEST_LINE_MAX - REQUEST_LINE_FRAME - rest;
    const click = Object.entries(
      fitted(attribution, Math.min(SIGN_UP_ATTRIBUTION_BUDGET, room)),
    ).map(([name, value]) => `${name}=${encodeURIComponent(value ?? "")}`);
    query.splice(clickAt, 0, ...click);
  }
  return `${HOSTED_SIGN_IN_PATH}?${query.join("&")}`;
}

/** The smallest request line a proxy in front of the server takes (nginx's default buffer). */
export const REQUEST_LINE_MAX = 8192;
/** What a request line holds besides the address: `GET `, ` HTTP/1.1` and the line's end (CRLF). */
const REQUEST_LINE_FRAME = "GET  HTTP/1.1\r\n".length;

/**
 * An invitation to an organization on a hosted OpenBot, as its email's button carries it: the
 * one-time ticket from the hosted sign-in, and the OpenBot organization it invites to. The hosted
 * sign-in takes the ticket instead of asking the person to sign up again, and the server lands them
 * working in that organization. An invitation the hosted sign-in has already accepted has no ticket
 * left to carry, only the organization to land in.
 *
 * `signUp` is the hosted sign-in saying the invited address has no account there yet. The hosted
 * sign-in then opens its sign-up with the ticket, which takes the address from the invitation, in
 * place of a sign-in that can only say there is no such account.
 */
export type HostedInvitation =
  | { ticket: string; organizationId?: string; signUp?: boolean }
  | { ticket?: undefined; organizationId: string; signUp?: undefined };

/**
 * The address that signs this browser out of OpenBot by CopilotKit and brings it back to `returnTo`, an address
 * on this OpenBot. Opened as a page, like the sign-in. The server sends the browser back only to its own origin.
 */
export function hostedSignOutAddress(returnTo: string): string {
  return `${HOSTED_SIGN_OUT_PATH}?returnTo=${encodeURIComponent(returnTo)}`;
}

/**
 * The ad click open.bot hands OpenBot Cloud with its link, only after the visitor allowed tracking on
 * open.bot. Each field is named `ft_<field>` (`?ft_utm_source=…&ft_gclid=…&ft_download_id=…`): a link
 * inside OpenBot never carries a bare `utm_` or click id, which analytics would read as a new
 * campaign, so a bare one is not the click and stays where it is. The server keeps these through the
 * hosted sign-in under the same names, never sends them on to it, and tells them for a new account
 * only (docs/TELEMETRY.md). The app hands them on; it keeps them only while a landing too long to
 * carry waits for the sign-in screen (`keepSignUpClick`).
 */
export const SIGN_UP_ATTRIBUTION_FIELDS = [
  "ft_utm_source",
  "ft_utm_medium",
  "ft_utm_campaign",
  "ft_utm_term",
  "ft_utm_content",
  "ft_gclid",
  "ft_gbraid",
  "ft_wbraid",
  "ft_fbclid",
  "ft_li_fat_id",
  "ft_rdt_cid",
  "ft_landing_path",
  "ft_referrer_host",
  "ft_first_seen_at",
  "ft_download_id",
] as const;
/**
 * HubSpot's visitor cookie, if a link carries one: taken off the return address and never handed on,
 * since anybody can put one on a link.
 */
const VISITOR_COOKIE_FIELD = "ft_hutk";
/**
 * The longest value the server takes of each field other than a campaign tag: one longer is left
 * out, as the server would leave it.
 */
const SIGN_UP_ATTRIBUTION_MAX = {
  ft_download_id: 64,
  other: 512,
} as const;
/** A campaign tag (`ft_utm_*`) is cut to 150 characters, never left out: all the server keeps of one. */
const CAMPAIGN_TAG_MAX = 150;
/** A click id the server takes; any other is left out, as the server would leave it. */
const CLICK_ID = /^[A-Za-z0-9._~-]{1,256}$/;
const CLICK_ID_FIELDS: ReadonlySet<string> = new Set([
  "ft_gclid",
  "ft_gbraid",
  "ft_wbraid",
  "ft_fbclid",
  "ft_li_fat_id",
  "ft_rdt_cid",
]);
/**
 * The most the click may add to the hosted sign-in's address, as it is written there. open.bot's
 * own links stay under it whole (its cookie holds about 3,800 bytes); with the return address
 * (2,048 at most) and the browser's cookies it stays well inside an 8 KiB request line, the
 * smallest a proxy in front of the server takes.
 */
export const SIGN_UP_ATTRIBUTION_BUDGET = 4096;
/** The shortest a campaign tag is cut to while the click is fitted to its budget. */
const FITTED_TAG_FLOOR = 30;

/** `value` cut to at most `max` characters (code points), never splitting one. */
function cutTo(value: string, max: number): string {
  const characters = Array.from(value);
  return characters.length <= max ? value : characters.slice(0, max).join("");
}

/** How long `attribution` is on the hosted sign-in's address as sent: each `name=value`, with the `&` before it. */
function writtenLength(attribution: SignUpAttribution): number {
  return Object.entries(attribution).reduce(
    (length, [name, value]) =>
      length +
      1 +
      name.length +
      1 +
      sentLength(encodeURIComponent(value ?? "")),
    0,
  );
}

/**
 * How long `written` (as `encodeURIComponent` writes it) is once the browser sends it: a browser
 * escapes an apostrophe in a query again, as `%27`.
 */
export function sentLength(written: string): number {
  return written.length + 2 * (written.split("'").length - 1);
}

/**
 * `attribution` within {@link SIGN_UP_ATTRIBUTION_BUDGET}, as open.bot fits its own cookie: one
 * click id kept (the first, in the fields' order); then `ft_utm_term` and `ft_utm_content` cut to
 * the longest shared length that fits, no shorter than 30; then all five tags the same way; then
 * the landing path, the referrer, the first-visit time and the download id left out. A campaign
 * tag and the first valid click id are never left out while they fit at all. Within the budget, it is as it
 * was.
 */
function fitted(
  attribution: SignUpAttribution,
  budget: number = SIGN_UP_ATTRIBUTION_BUDGET,
): SignUpAttribution {
  if (writtenLength(attribution) <= budget) return attribution;
  const fit: SignUpAttribution = { ...attribution };
  let clickIdKept = false;
  for (const name of SIGN_UP_ATTRIBUTION_FIELDS) {
    if (!CLICK_ID_FIELDS.has(name) || fit[name] === undefined) continue;
    if (clickIdKept) delete fit[name];
    clickIdKept = true;
  }
  const cutTags = (names: readonly (keyof SignUpAttribution)[]) => {
    if (writtenLength(fit) <= budget) return;
    const at = (length: number) => {
      const tried: SignUpAttribution = { ...fit };
      for (const name of names) {
        const value = fit[name];
        if (value !== undefined) tried[name] = cutTo(value, length);
      }
      return tried;
    };
    // The longest shared length that fits, no shorter than the floor.
    let low = FITTED_TAG_FLOOR;
    let high = CAMPAIGN_TAG_MAX;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (writtenLength(at(middle)) <= budget) low = middle;
      else high = middle - 1;
    }
    Object.assign(fit, at(low));
  };
  cutTags(["ft_utm_term", "ft_utm_content"]);
  cutTags([
    "ft_utm_source",
    "ft_utm_medium",
    "ft_utm_campaign",
    "ft_utm_term",
    "ft_utm_content",
  ]);
  for (const name of [
    "ft_landing_path",
    "ft_referrer_host",
    "ft_first_seen_at",
  ] as const) {
    if (writtenLength(fit) <= budget) break;
    delete fit[name];
  }
  if (writtenLength(fit) <= budget) return fit;
  // A download id goes before the tags do: the tags at their floor and the click id may still fit.
  delete fit.ft_download_id;
  if (writtenLength(fit) <= budget) return fit;
  /*
   * Still over (only when the room left beside a long return address is small): the first valid
   * click id alone if it fits, else none of it, so the sign-in itself still goes.
   */
  const clickId = Object.entries(fit).find(([name]) =>
    CLICK_ID_FIELDS.has(name),
  );
  const alone: SignUpAttribution = clickId ? { [clickId[0]]: clickId[1] } : {};
  return writtenLength(alone) <= budget ? alone : {};
}
export type SignUpAttribution = Partial<
  Record<(typeof SIGN_UP_ATTRIBUTION_FIELDS)[number], string>
>;

/** Every name the click is under on an address: the 15 fields and the visitor cookie. */
const CLICK_NAMES: ReadonlySet<string> = new Set([
  ...SIGN_UP_ATTRIBUTION_FIELDS,
  VISITOR_COOKIE_FIELD,
]);

/** A query's pairs as they are written, each with its name decoded. */
function pairsOf(search: string): { pair: string; name: string }[] {
  return search
    .replace(/^\?/, "")
    .split("&")
    .filter(Boolean)
    .map((pair) => {
      const written = pair.split("=")[0] ?? "";
      try {
        return { pair, name: decodeURIComponent(written.replace(/\+/g, " ")) };
      } catch {
        return { pair, name: written };
      }
    });
}

const samePath = (a: string, b: string) => {
  try {
    return decodeURI(a) === decodeURI(b);
  } catch {
    return a === b;
  }
};

/**
 * `href`, a path on this app as the router wrote it, with the ad click's pairs exactly as the
 * browser's own address has them, when that address is the same page. The router reads every
 * search value as JSON and writes it back, so a click it passes on is not always the click that
 * came: an 18-digit campaign id comes back in quotes, a name given twice as a list. The signed-in
 * gate takes the click from the address the visitor landed on instead. Any other page, an
 * address with no click, or no browser address at all, gives `href` back as it is.
 */
export function withSignUpAttributionAsSent(
  href: string,
  address: { pathname: string; search: string } | undefined,
): string {
  // Nothing to take it from (no browser address), or no address to put it on: as it was.
  if (typeof href !== "string" || !address) return href;
  const hashAt = href.indexOf("#");
  const beforeHash = hashAt === -1 ? href : href.slice(0, hashAt);
  const hash = hashAt === -1 ? "" : href.slice(hashAt);
  const queryAt = beforeHash.indexOf("?");
  const path = queryAt === -1 ? beforeHash : beforeHash.slice(0, queryAt);
  if (!samePath(path, address.pathname)) return href;
  const fromAddress = pairsOf(address.search);
  const sent = fromAddress.filter(({ name }) => CLICK_NAMES.has(name));
  if (sent.length === 0) return href;
  const ours = pairsOf(queryAt === -1 ? "" : beforeHash.slice(queryAt));
  const kept = ours.filter(({ name }) => !CLICK_NAMES.has(name));
  /*
   * The same page only when the router's own query, click included, reads the same as the
   * address's does to the router (its rewrite reads back as what it read). An address that hasn't
   * caught up with a navigation to the same path with another query, or another click, is another
   * page, and its click is not this one's.
   */
  const read = (pairs: { pair: string }[]) =>
    JSON.stringify(
      parseSearchText(`?${pairs.map(({ pair }) => pair).join("&")}`),
    );
  if (read(ours) !== read(fromAddress)) return href;
  /*
   * Each click pair's value as the address carried it, written again percent-encoded: a browser
   * leaves some characters bare on its address (a backslash), which no return path may carry.
   */
  const written = sent.map(({ pair }) => {
    const [name = "", value = ""] = [...new URLSearchParams(pair)][0] ?? [];
    return `${encodeURIComponent(name)}=${encodeURIComponent(value)}`;
  });
  return `${path}?${[...kept.map(({ pair }) => pair), ...written].join("&")}${hash}`;
}

/**
 * The click's fields in `params`, each within the server's bound for it and all of them within the
 * address's budget (`fitted`), never a reason for the sign-in to fail: a campaign tag is cut to 150
 * characters, a click id the server wouldn't take or any other field over its bound is left out. A
 * name given twice: its first value. Undefined when none is left.
 */
function attributionIn(params: {
  get(name: string): string | null;
}): SignUpAttribution | undefined {
  const attribution: SignUpAttribution = {};
  for (const name of SIGN_UP_ATTRIBUTION_FIELDS) {
    const value = params.get(name);
    if (typeof value !== "string" || value.length === 0) continue;
    if (name.startsWith("ft_utm_"))
      attribution[name] = cutTo(value, CAMPAIGN_TAG_MAX);
    else if (CLICK_ID_FIELDS.has(name)) {
      if (CLICK_ID.test(value)) attribution[name] = value;
    } else if (
      value.length <=
      (name === "ft_download_id"
        ? SIGN_UP_ATTRIBUTION_MAX.ft_download_id
        : SIGN_UP_ATTRIBUTION_MAX.other)
    )
      attribution[name] = value;
  }
  return Object.keys(attribution).length > 0 ? fitted(attribution) : undefined;
}

/**
 * A LANDING TOO LONG TO CARRY. The signed-in gate carries the page a visitor opened to the sign-in
 * screen (`?next=`), and a page too long for that goes as its path, its query parked in this tab
 * until sign-in brings them back (`fittedReturnPath`). An ad click can make a landing that long on
 * its own: five campaign tags of 150 non-Latin characters are 6,845 characters once encoded. Parked
 * with the rest, the click would never reach the hosted sign-in, and would come back on the address
 * after it. So the gate takes the click off such a landing first (`signUpClickApart`), and it waits
 * in this tab (`keepSignUpClick`) for the sign-in screen, which hands it on as its own
 * (`keptSignUpClick`), until somebody is signed in (`forgetSignUpClick`) or an hour has passed. A
 * landing short enough to carry keeps its click on `?next=`, as before.
 */
const KEPT_CLICK_KEY = "openbot-sign-up-click";
/** How long a kept click waits: as long as a parked query (a sign-in can take a while, with an email code). */
const KEPT_CLICK_TTL_MS = 60 * 60_000;

type KeptClick = {
  returnTo: string;
  attribution: SignUpAttribution;
  at: number;
};

/** What the page does, kept here so a test can stand in for the browser. */
export const keptClickDeps = {
  now: () => Date.now(),
  storage: (): Storage | null => {
    try {
      return sessionStore();
    } catch {
      return null;
    }
  },
};

/**
 * `path` (a page on this app, path, query and fragment, as the gate has it) without the ad click,
 * and the click apart within the server's bounds, when `path` is too long to carry to the sign-in
 * screen whole (longer than `RETURN_ADDRESS_MAX` on `origin`, or than a `?next=` takes). Any other
 * path comes back as it was, its click on it. The visitor cookie (`ft_hutk`) comes off with the
 * rest and is never kept.
 */
export function signUpClickApart(
  path: string,
  origin: string,
): { path: string; attribution?: SignUpAttribution } {
  // Not a path (a gate run with no address): as it was, for the gate's own rules to judge.
  if (typeof path !== "string") return { path };
  let url: URL;
  try {
    url = new URL(path, origin);
  } catch {
    return { path };
  }
  if (
    path.length <= MAX_RETURN_PATH_LENGTH &&
    url.href.length <= RETURN_ADDRESS_MAX
  )
    return { path };
  const pairs = pairsOf(url.search);
  if (!pairs.some(({ name }) => CLICK_NAMES.has(name))) return { path };
  // The rest of the query as it was written, never re-encoded.
  const rest = pairs
    .filter(({ name }) => !CLICK_NAMES.has(name))
    .map(({ pair }) => pair);
  const without = `${url.pathname}${rest.length > 0 ? `?${rest.join("&")}` : ""}${url.hash}`;
  const attribution = attributionIn(url.searchParams);
  return attribution ? { path: without, attribution } : { path: without };
}

/**
 * Keeps `attribution` in this tab for the sign-in screen whose return address is `returnTo`, or,
 * with none, forgets any click kept before: the gate calls it on every visit it sends to sign in, so
 * a click never outlives the landing it came with. Where there is no storage, the click is lost,
 * never the sign-in.
 */
export function keepSignUpClick(
  returnTo: string,
  attribution: SignUpAttribution | undefined,
): void {
  const storage = keptClickDeps.storage();
  if (!storage) return;
  try {
    // Gone first, so a click that can't be kept never leaves an older one in its place.
    storage.removeItem(KEPT_CLICK_KEY);
    if (!attribution) return;
    const kept: KeptClick = { returnTo, attribution, at: keptClickDeps.now() };
    storage.setItem(KEPT_CLICK_KEY, JSON.stringify(kept));
  } catch {
    // Full, or refused: the click is lost, the sign-in is not.
  }
}

/**
 * The click the gate kept for a sign-in screen returning to `returnTo`, or undefined: none, another
 * return address, or older than an hour. Only reads, so a screen drawn twice, or opened again with
 * Back, reads it again.
 */
export function keptSignUpClick(
  returnTo: string,
): SignUpAttribution | undefined {
  return keptSignUpClickUntil(returnTo)?.attribution;
}

/** {@link keptSignUpClick}, with the moment it ends (ms since the epoch, as `keptClickDeps.now`). */
export function keptSignUpClickUntil(
  returnTo: string,
): { attribution: SignUpAttribution; until: number } | undefined {
  let kept: Partial<KeptClick> | null = null;
  try {
    const value = keptClickDeps.storage()?.getItem(KEPT_CLICK_KEY) ?? null;
    kept = value === null ? null : (JSON.parse(value) as Partial<KeptClick>);
  } catch {
    return undefined;
  }
  if (
    !kept ||
    kept.returnTo !== returnTo ||
    typeof kept.at !== "number" ||
    keptClickDeps.now() - kept.at > KEPT_CLICK_TTL_MS ||
    typeof kept.attribution !== "object" ||
    kept.attribution === null
  )
    return undefined;
  // Only the 15 fields, within their bounds, whatever else the tab's storage holds.
  const stored = kept.attribution as Record<string, unknown>;
  const attribution = attributionIn({
    get: (name) => {
      const value = Object.hasOwn(stored, name) ? stored[name] : undefined;
      // A half of a character pair alone can't be written on an address.
      return typeof value === "string" && !LONE_SURROGATE.test(value)
        ? value
        : null;
    },
  });
  return attribution
    ? { attribution, until: kept.at + KEPT_CLICK_TTL_MS }
    : undefined;
}

// No lookbehind: Safari before 16.4 can't compile one, and the whole chunk would fail to load
// (app/tests/older-safari-build.test.ts).
const LONE_SURROGATE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/**
 * Whether this OpenBot signs people in through OpenBot Cloud's hosted sign-in, as `read` answers
 * it (the sign-in screen's own answer, `authProvidersQueryOptions().hosted`). Only there does the
 * signed-in gate read an ad click. A read that fails is tried once more, so a moment's network
 * trouble doesn't send OpenBot Cloud's visitor the other way; two failures read as not.
 */
export async function signsInThroughCloud(
  read: () => Promise<boolean | undefined>,
): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return (await read()) === true;
    } catch {
      // Tried again once, then read as not.
    }
  }
  return false;
}

/** Forgets the click kept in this tab: somebody is signed in, so it has gone with the sign-in. */
export function forgetSignUpClick(): void {
  try {
    keptClickDeps.storage()?.removeItem(KEPT_CLICK_KEY);
  } catch {
    // Refused: it ends with its hour.
  }
}

/**
 * The page sign-in brings the person back to, without the ad click its query carried, and the click
 * apart, for `hostedSignInAddress`. A visitor from an ad lands on this OpenBot with the click on the
 * address, and the signed-in gate carries that address to the sign-in screen (`?next=`): so the click
 * goes to the sign-in as its own, and the person lands back on the page without it. An address with
 * no click, or one that isn't an address, comes back as it was.
 */
export function withoutSignUpAttribution(resumeUrl: string): {
  returnTo: string;
  attribution?: SignUpAttribution;
} {
  let url: URL;
  try {
    url = new URL(resumeUrl);
  } catch {
    return { returnTo: resumeUrl };
  }
  const pairs = pairsOf(url.search);
  // Nothing of the click on it: the address exactly as it was.
  if (!pairs.some(({ name }) => CLICK_NAMES.has(name)))
    return { returnTo: resumeUrl };
  const attribution = attributionIn(url.searchParams);
  // HubSpot's visitor cookie is taken off with the rest and never handed on: anybody can put one on
  // a link. The rest of the query stays as it was written, never re-encoded (as `restoreParkedReturn`).
  const rest = pairs
    .filter(({ name }) => !CLICK_NAMES.has(name))
    .map(({ pair }) => pair);
  const search = rest.length > 0 ? `?${rest.join("&")}` : "";
  // Home with nothing left on it is the origin, as every other way home is (`resumeUrlFor`).
  const returnTo =
    url.pathname === "/" && !search && !url.hash
      ? url.origin
      : `${url.origin}${url.pathname}${search}${url.hash}`;
  // Taken off even when none of it is handed on (only a visitor cookie, say, or only values too long).
  return attribution ? { returnTo, attribution } : { returnTo };
}
