/**
 * Account access on the phone, in the new design: what its rows and screens say, read from the API's own answers.
 * Where the web app already says it (app/src/components/settings/sessions.tsx and api-keys.tsx), the phone says the
 * same words. This file imports nothing that needs a phone, so its rules are tested on their own
 * (mobile/tests/account-access.test.ts), and the device names are held to the web app's
 * (app/src/lib/sessions/device.ts).
 */
import type { ApiKey, Session } from "../api/generated/model";
import type { RedesignOffer } from "../redesign";
import { formatDate, sayMoment } from "../shared-copy/tool-name";

/**
 * Whether Account offers Account access: only in the new design (`redesign` on getDeployment, ../redesign.ts). It
 * needs nothing more of the server: the operations it calls are older than the switch, and an OpenBot that keeps them
 * from the phone says so on the screen. Off, Account is today's, unchanged.
 */
export function accountAccessOffered(offer: RedesignOffer): boolean {
  return offer.on;
}

/** The API's code for "this OpenBot signs nobody in", which is OpenBot on one computer for one person. */
export const SIGN_IN_UNAVAILABLE = "SIGN_IN_UNAVAILABLE";
/** The API's code for a refusal by who is asking. */
export const PERMISSION_DENIED = "PERMISSION_DENIED";
/** The API's code for "no such session": it ended, or it was never the person's. */
export const SESSION_NOT_FOUND = "SESSION_NOT_FOUND";
/** The API's code for "no such key": it was revoked already. */
export const API_KEY_NOT_FOUND = "API_KEY_NOT_FOUND";

/** A refusal as the phone's client throws it (src/api/request.ts `ApiError`): a status and the API's code. */
type Refusal = { status: number; code?: string };

function refusal(error: unknown): Refusal | null {
  if (!(error instanceof Error)) return null;
  const { status, code } = error as Error & Partial<Refusal>;
  return typeof status === "number"
    ? { status, ...(typeof code === "string" ? { code } : {}) }
    : null;
}

/**
 * Whether a refusal is this OpenBot saying it has no sign-in, so no sessions and no keys: the API's 503 with
 * `SIGN_IN_UNAVAILABLE`. Any other 503, a proxy's included, is a failure.
 */
export function signsNobodyIn(error: unknown): boolean {
  const answer = refusal(error);
  return answer?.status === 503 && answer.code === SIGN_IN_UNAVAILABLE;
}

/**
 * Whether a refusal is the API saying only a person signed in to OpenBot in a browser may do this: its 403 with
 * `PERMISSION_DENIED` (`SignedInOwnOnly`). The list is always the person's own (`me`), so the only way to be refused
 * is to have signed in as an app, which is how the phone signs in. The web app reads OpenBot Desktop's the same way.
 */
export function needsBrowser(error: unknown): boolean {
  const answer = refusal(error);
  return answer?.status === 403 && answer.code === PERMISSION_DENIED;
}

/**
 * Whether a refusal says what the person asked to end has already ended: the API's own 404 with `code`. Signed out on
 * another device, or revoked in a browser, which is what they asked for, so it is success. Any other 404 (a proxy, a
 * missing route) says nothing about it, and is a failure.
 */
export function alreadyGone(error: unknown, code: string): boolean {
  const answer = refusal(error);
  return answer?.status === 404 && answer.code === code;
}

/** What a list on Account access has to show: its items, or one of the API's two reasons there is no list. */
export type AccessList<T> =
  | { state: "ready"; items: T[] }
  /** This OpenBot signs nobody in (the API's 503 `SIGN_IN_UNAVAILABLE`). */
  | { state: "unavailable" }
  /** Signed in as an app: only OpenBot in a browser may do this (the API's 403 `PERMISSION_DENIED`). */
  | { state: "browser-only" };

/** Read a list, with the API's two answers that are not failures read as what they say. */
export async function accessList<T>(
  read: () => Promise<T[]>,
): Promise<AccessList<T>> {
  try {
    return { state: "ready", items: await read() };
  } catch (error) {
    if (signsNobodyIn(error)) return { state: "unavailable" };
    if (needsBrowser(error)) return { state: "browser-only" };
    throw error;
  }
}

/** The current session first, then the rest as the API orders them, newest sign-in first, as the web app lists them. */
export function currentFirst(sessions: readonly Session[]): Session[] {
  return [
    ...sessions.filter((session) => session.current),
    ...sessions.filter((session) => !session.current),
  ];
}

/** The kind of device a sign-in came from, for its row's glyph. */
export type DeviceKind = "computer" | "phone" | "unknown";
/** What a session's row calls where it signed in, and the kind of device that is. */
export type SessionDevice = { name: string; kind: DeviceKind };

/** The systems a user agent names, in the order they are looked for, by the names the web app gives them. */
const SYSTEMS: [RegExp, string][] = [
  [/\b(iPhone|iPad|iPod)\b/, "iOS"],
  [/\bAndroid\b/, "Android"],
  [/\bCrOS\b/, "Chrome OS"],
  [/\bWindows\b/, "Windows"],
  [/\b(Macintosh|Mac OS X)\b/, "macOS"],
  [/\bLinux\b/, "Linux"],
];

/** The browsers a user agent names, in the order they are looked for: each later one's mark is in the earlier ones'. */
const BROWSERS: [RegExp, string][] = [
  [/\bEdg(e|A|iOS)?\//, "Microsoft Edge"],
  [/\b(OPR|Opera)\//, "Opera"],
  [/\b(Firefox|FxiOS)\//, "Firefox"],
  [/\b(Chrome|CriOS|Chromium)\//, "Chrome"],
  [/\bVersion\/[\d.]+.*\bSafari\//, "Safari"],
];

/**
 * Where a session signed in, in words, from the user agent the API keeps for it: "Chrome on macOS", "OpenBot Mobile
 * on iOS", as the web app names it (app/src/lib/sessions/device.ts, which reads it with Bowser, a library the phone
 * doesn't carry). Nothing is guessed past what the agent says: none, or one nothing can be read from, is "Unknown
 * device". OpenBot's own apps name themselves `OpenBot/<version> (<device>; <system>)` and `OpenBot/desktop`.
 */
export function sessionDevice(userAgent: string | null): SessionDevice {
  const agent = userAgent?.trim() ?? "";
  if (!agent) return { name: "Unknown device", kind: "unknown" };
  const system = SYSTEMS.find(([mark]) => mark.test(agent))?.[1];
  // A phone or a tablet takes a phone's glyph, as the web app marks one.
  const phone = system === "iOS" || system === "Android";
  const kind: DeviceKind = phone
    ? "phone"
    : system === "macOS" ||
        system === "Windows" ||
        system === "Linux" ||
        system === "Chrome OS"
      ? "computer"
      : "unknown";
  if (/^OpenBot\/desktop\b/i.test(agent))
    return { name: "OpenBot Desktop", kind: "computer" };
  if (/^OpenBot\//i.test(agent))
    return {
      name: system ? `OpenBot Mobile on ${system}` : "OpenBot Mobile",
      kind: "phone",
    };
  const browser = BROWSERS.find(([mark]) => mark.test(agent))?.[1];
  if (!browser)
    return system
      ? { name: `Browser on ${system}`, kind }
      : { name: "Unknown device", kind: "unknown" };
  return { name: system ? `${browser} on ${system}` : browser, kind };
}

/** A day as a row says when something was made: "Dec 31, 2026". */
const day = (iso: string) =>
  formatDate(new Date(iso), {
    month: "short",
    day: "numeric",
    year: "numeric",
  });

/**
 * A session's second line, as the web app writes it: when it was last used, when it signed in, and the address it
 * signed in from where the API knows it. The current one is this phone, in use now, so it is "Active now". The phone
 * says a moment as its lists do ("Today, 8:42 AM").
 */
export function sessionDescription(session: Session, now = new Date()): string {
  return [
    session.current
      ? "Active now"
      : `Last active ${sayMoment(session.lastActiveAt, { now })}`,
    `Signed in ${day(session.createdAt)}`,
    ...(session.ipAddress ? [session.ipAddress] : []),
  ].join(" · ");
}

/** What a key is called on screen. The API allows a key with no name; no screen makes one. */
export function keyName(apiKey: ApiKey): string {
  return apiKey.name?.trim() || "Unnamed key";
}

/** A key's row, under its name, as the web app writes it: how it starts, when it was made, its last use, its end. */
export function apiKeyDescription(apiKey: ApiKey, now = new Date()): string {
  const parts = [
    ...(apiKey.start ? [`${apiKey.start}…`] : []),
    `Created ${day(apiKey.createdAt)}`,
    apiKey.lastUsedAt
      ? `Last used ${sayMoment(apiKey.lastUsedAt, { now })}`
      : "Never used",
  ];
  if (apiKey.expiresAt) {
    const ended = new Date(apiKey.expiresAt).getTime() <= now.getTime();
    parts.push(`${ended ? "Expired" : "Expires"} ${day(apiKey.expiresAt)}`);
  }
  return parts.join(" · ");
}

/** How many are in a ready list, for its row on Account access; nothing when the list isn't the phone's to count. */
export function accessCount<T>(
  list: AccessList<T> | undefined,
  noun?: [string, string],
): string | undefined {
  if (list?.state !== "ready") return undefined;
  const count = list.items.length;
  if (!noun) return String(count);
  return `${count} ${count === 1 ? noun[0] : noun[1]}`;
}

/** What signing every other device out asks, as the web app asks it. */
export function signOutOthersAsk(others: number): string {
  const count =
    others === 1
      ? "1 other browser or device"
      : `${others} other browsers and devices`;
  return `${count} ${others === 1 ? "is" : "are"} signed out right away. You stay signed in here.`;
}

/** The web app's address for each of Account access's screens, where OpenBot in a browser does what the phone can't. */
export const WEB_PATHS = {
  sessions: "/settings/sessions",
  apiKeys: "/settings/api-keys",
} as const;

/** The web app's page at `path` on the OpenBot this phone is signed in to, for the phone's browser. */
export function webPage(serverUrl: string, path: string): string {
  return `${serverUrl.replace(/\/+$/, "")}${path}`;
}
