/**
 * The one place the browser talks to the API server.
 *
 * WHAT THIS REPLACES. Every read opened with the same four lines — fetch with `credentials`, check
 * `ok`, throw a sentence, unwrap the envelope — and every entity that wrote more than once grew its
 * own private copy of the same request helper: `agentRequest`, `componentRequest`, and two others,
 * identical apart from the fallback sentence. Four copies of one function is four places for the
 * `body.error` extraction to be forgotten, and it had been, in more than one of them.
 *
 * WHAT IT DOES NOT DO. It owns the transport and nothing about meaning. The envelope key and the
 * sentence a person reads are per-endpoint facts, so they stay at the call site — a client that
 * guessed the envelope would be a client that had to be argued with.
 */

import {
  ARTIFACT_ACTIVITY,
  CAPABILITIES_HEADER,
  COMPUTER_STEP_TAKEN,
  CONVERSATION_WORK_TURN,
  capabilitiesValue,
  DATA_CHANGED,
  REQUEST_HELD,
  RESUME_CURSOR,
  SHARED_CONVERSATIONS,
} from "@openbot/shared/client-capabilities";
import { CLIENT_HEADER, clientToken } from "@openbot/shared/client-version";
import {
  deviceTimeZone,
  TIME_ZONE_HEADER,
} from "@openbot/shared/person-time-zone";
import pLimit from "p-limit";
import {
  ANOTHER_PERSON_SAID,
  keepPendingWrite,
  RENEWAL_ANOTHER_PERSON,
  type RenewalEnd,
  renewalRequired,
  renewHostedSignIn,
  SIGN_IN_HEADER,
  waitForRenewal,
} from "@/lib/auth/renewal";
import {
  givenUpRequest,
  leftWithThePage,
  pageGone,
} from "@/lib/cancelled-reads";
import { noteRefusal } from "@/lib/client-version/refusal";
import { watchRequest } from "@/lib/desktop/problems";
import {
  isReachabilityCheck,
  noteAnswer,
  noteNoAnswer,
  noteUnreachable,
} from "@/lib/desktop/reachability";
import { desktopShell } from "@/lib/desktop/shell";
import { inDesktopCookieMode } from "@/lib/desktop/window-sign-in";
import { PLAN_REQUIRED, showCardNeeded } from "@/lib/plan/card-needed";
import {
  type Lane,
  laneLimit,
  laneNow,
  laneOfRequest,
  onPromoted,
} from "@/lib/request-lanes";
import {
  countTabs,
  countTabsForTests,
  hiddenRead,
  onShareChange,
  READS_UNCOUNTED,
  readsForThisTab,
} from "@/lib/tab-share";
import { apiUrl, embedConfig } from "./embed/config";
import {
  EMBED_SESSION_PATH,
  EMBED_UNCONFIRMED,
  embedRenewalAllowed,
  renewEmbedSession,
} from "./embed/session";
import {
  clearToSend,
  isCheckingWho,
  NotSentError,
  pageEra,
  resetPagePersonForTests,
} from "./page-person";

/**
 * This app as it names itself to its OpenBot: `web/<release>`, the release it was built from
 * (shared/client-version.ts). The server refuses an app older than the oldest it serves.
 */
export const CLIENT_NAME = clientToken("web");

/**
 * The newer answers this app understands, as it lists them to its OpenBot (shared/
 * client-capabilities.ts): a server sends a newer shape only to an app that names it.
 *
 * - `computer-step-taken`: a computer step the server already ran, or is running, is answered as
 *   such, and never run here a second time (`approval-tools.tsx`, `lib/computers/call.ts`).
 * - `conversation-work-turn`: a conversation's work names the person's own turn the server is
 *   carrying on, and the conversation reads as working and follows it (`carriedByServer` in
 *   channel-chat.tsx); its work rows draw nothing for it.
 * - `artifact-activity`: the conversation events socket says what changes on an artifact the person
 *   has open (its comments, who else has it open, a page's shared data), and the socket hands it to
 *   whoever shows that artifact (lib/artifacts/activity.ts). No REST answer reads it.
 * - `data-changed`: the conversation events socket says when something the person sees outside their
 *   conversations changed (`dataChanged`), and the reads of that kind are read again
 *   (lib/live/apply-hints.ts) instead of on a timer. No REST answer reads it.
 * - `shared-conversations`: shared conversations are listed and opened, on the group screen whatever
 *   their number of Bots (lib/channels/kind.ts), and the conversation events socket tells about them.
 * - `request-held`: a message that only agrees, sent while a request waits on the person, is held for
 *   it and never sent; the request comes forward in the dock and the words stay in the box
 *   (lib/requests/held-for.ts).
 * - `resume-cursor`: the conversation events socket that drops picks up where it left off, and a short
 *   drop reads nothing afresh (lib/live/resume-cursor.ts). No REST answer reads it.
 */
export const PAGE_CAPABILITIES: readonly string[] = [
  COMPUTER_STEP_TAKEN,
  CONVERSATION_WORK_TURN,
  ARTIFACT_ACTIVITY,
  DATA_CHANGED,
  SHARED_CONVERSATIONS,
  REQUEST_HELD,
  RESUME_CURSOR,
];

/** {@link PAGE_CAPABILITIES} as the header and the conversation events socket carry it. */
export const CAPABILITIES = capabilitiesValue(PAGE_CAPABILITIES);

/**
 * `headers` with this app named in them, and what it understands ({@link CAPABILITIES}), in the same
 * shape they were given: a record, a `Headers`, or a list of pairs. For the few requests the app
 * makes to OpenBot without the client: the runtime's, sign-in's and finishing a consent. A file's
 * own address is read like a picture's, which carries no header either, and can be sent on to
 * wherever the file is kept.
 */
export function withClientName(
  headers: Record<string, string>,
): Record<string, string>;
export function withClientName(headers?: HeadersInit): HeadersInit;
export function withClientName(headers?: HeadersInit): HeadersInit {
  const zone = sentTimeZone();
  const own = new Set([
    CLIENT_HEADER.toLowerCase(),
    CAPABILITIES_HEADER.toLowerCase(),
    TIME_ZONE_HEADER.toLowerCase(),
  ]);
  if (headers instanceof Headers) {
    const named = new Headers(headers);
    named.set(CLIENT_HEADER, CLIENT_NAME);
    named.set(CAPABILITIES_HEADER, CAPABILITIES);
    if (zone) named.set(TIME_ZONE_HEADER, zone);
    return named;
  }
  if (Array.isArray(headers)) {
    return [
      ...headers.filter(([name]) => !own.has(name.toLowerCase())),
      [CLIENT_HEADER, CLIENT_NAME],
      [CAPABILITIES_HEADER, CAPABILITIES],
      ...(zone ? [[TIME_ZONE_HEADER, zone] as [string, string]] : []),
    ];
  }
  const named: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (!own.has(name.toLowerCase())) named[name] = value;
  }
  named[CLIENT_HEADER] = CLIENT_NAME;
  named[CAPABILITIES_HEADER] = CAPABILITIES;
  if (zone) named[TIME_ZONE_HEADER] = zone;
  return named;
}

/**
 * The device's zone, named on every request this app sends its own OpenBot (`TIME_ZONE_HEADER`), so
 * the person's zone is kept from whatever screen they open first, not only from a chat; their
 * morning brief waits for it. Not when embedded: the page then talks to an OpenBot on another origin,
 * which may be older and would refuse a header its CORS doesn't list. An embedded person's zone comes
 * with their chat's runs, as before.
 */
function sentTimeZone(): string | undefined {
  return embedConfig() ? undefined : deviceTimeZone();
}

export type ClientOptions = {
  /** Absent means GET. */
  method?: string;
  /** Serialised as JSON, which is also what sets the content type. */
  body?: unknown;
  /**
   * What a person reads when the server sent no message of its own.
   *
   * Name the entity in it — "Couldn't load your Bots." rather than "Request failed" — because this
   * is the sentence that reaches the screen when the server is the one that broke.
   */
  fallback?: string;
  /** For the calls a Bot makes on a person's behalf, which are abandoned when the turn is. */
  signal?: AbortSignal;
  /**
   * Headers a request carries beside the content type: the organization a tab works in, for the
   * runtime's addresses (lib/organizations/current.ts, `organizationHeaders`).
   */
  headers?: Record<string, string>;
};

/** What a person reads when a request got no answer at all. */
export const NO_ANSWER =
  "Couldn't reach OpenBot. Check your connection and try again.";

/**
 * A request that got no answer: the network failed, or OpenBot wasn't there. The browser's own
 * error says so in its words ("Load failed" in Safari and the Mac window, "Failed to fetch" in
 * Chromium), which a screen would show as they are. This carries OpenBot's sentence instead, and
 * the browser's error as its cause.
 *
 * Still a TypeError, as `fetch`'s own is, so whatever tells a lost connection by that
 * (`lib/desktop/reachability.ts`) keeps telling it.
 */
export class NoAnswerError extends TypeError {
  constructor(cause: unknown) {
    super(NO_ANSWER, { cause });
    this.name = "NoAnswerError";
  }
}

/**
 * Whether an API request was answered with a web page. OpenBot's API never answers HTML, so this is
 * something between the browser and OpenBot answering in its place: a captive portal's sign-in page
 * (often a 200, or a redirect followed to one), or a proxy's or gateway's error page. That is no
 * answer from OpenBot, and certainly never a sign-in refused. Every request here is the API's.
 */
function answeredByAPage(response: Response): boolean {
  /*
   * In a browser, and in OpenBot Desktop's window on the OpenBot's own address, which talks to it as
   * a browser does (`inDesktopCookieMode`). On the relay the desktop app carries every request and
   * says itself when OpenBot did not answer (`reachability.ts`); a page passed on from beyond it is
   * that address's own gateway answering, and the line is not shown for it.
   */
  if (desktopShell() !== null && !inDesktopCookieMode()) return false;
  const type = response.headers.get("content-type") ?? "";
  return /^\s*(text\/html|application\/xhtml\+xml)\b/i.test(type);
}

/**
 * The most requests this page has in flight to its OpenBot at once. One more waits its turn here,
 * in the order it was asked, rather than going out.
 *
 * WHY. OpenBot answers a person's requests only so many at once, and refuses one more with a 429.
 * A screen that asks one request per item it shows (every Bot's skills on the home page, every team
 * on a list) used to send them all together: in an organization
 * of 50 Bots the home page had 50 in flight and was refused (2026-12-09). Browsers used to hold a
 * page to 6 connections per server, which held such a burst for us; over HTTP/2 a page may have a
 * hundred streams at once, and nothing did. This holds every request the app sends through this
 * file, so no screen, today's or one written later, can burst past the server's limit.
 *
 * HOW MANY. This tab's share of one budget this browser's OpenBot tabs split between them, by which
 * are in use (`readsForThisTab`, lib/tab-share.ts): 8 for a tab alone, 6 for the one in use beside
 * hidden ones. This number, 4, is a tab's share where it can't count its tabs (no Web Locks): as if one
 * more tab were open, so two tabs together stay well inside what a server takes from one person at
 * once, and OpenBot Desktop beside them still fits.
 *
 * SEEN IN REAL USE (1 Jan 2027): at 12 each, with two tabs a Bot's chat and its computer page were
 * refused on reads at random ("Try again in a second"), with 30 in flight at once across the two. At 4
 * each, a tab alone read its screen 4 at a time, and on a cold load its list of chats waited seconds
 * behind the open chat's reads.
 *
 * WHAT IT COUNTS. A request from the moment it is sent until its answer's status and headers
 * arrive: the moment the server gives its place back too, since a streamed answer holds none while
 * it streams (an artifact's page asking its model). The conversation's runtime and the sockets do
 * not come through here, and the server does not count them either.
 *
 * WHICH GOES FIRST. What a screen shows goes ahead of what nobody looks at yet, whatever was asked
 * first, and a conversation's messages ahead of the rest of what it shows (`lib/request-lanes.ts`): at
 * 4, a Bot's chat opened cold had its messages wait behind about 35 reads of panels that were closed
 * (seen in real use). What the person presses never waits for these at all ({@link ACTIONS_AT_ONCE}).
 */
export const REQUESTS_AT_ONCE = READS_UNCOUNTED;

/**
 * The most of the person's writes (a send, Stop, Take over, Hand back, Allow, an answer) in flight at
 * once, in places of their own beside the {@link REQUESTS_AT_ONCE} reads' (`act`,
 * lib/request-lanes.ts).
 *
 * WHY. A press used to wait its turn behind every read asked before it, and a screen opening asks for
 * about 35: reproduced locally, with four reads held by a slow server, a Stop, a send, a Take over and
 * an Allow each waited for one of them to be answered before it left the page. Controls never wait.
 *
 * WHY 2, BESIDE THE READS' 4. The reads keep the number that keeps two tabs well inside what a server
 * takes from one person at once (12 on OpenBot Cloud), so a screen opening is never refused. A press
 * adds to that only while it is in flight, and a person presses one thing at a time: a second place
 * covers a send's two steps, or a Stop pressed while a send is still on its way. A third press waits
 * for one of those, never for a read.
 */
export const ACTIONS_AT_ONCE = 2;

/**
 * The most of the page's {@link REQUESTS_AT_ONCE} places that requests sending a file may hold.
 *
 * WHY. A place is held until the answer's headers arrive, and a file's answer comes only once the
 * whole file has gone out: on a slow connection, a few uploads held every place for minutes, and no
 * read could start (the chat, the list, a Bot's answer waited behind them). At most half of the
 * places go to files; the rest are always there for everything else.
 */
export const UPLOADS_AT_ONCE = REQUESTS_AT_ONCE / 2;

let inFlight = laneLimit(readsForThisTab, ACTIONS_AT_ONCE);
let uploadsInFlight = pLimit(UPLOADS_AT_ONCE);

// This tab's share of the reads grows or shrinks as tabs open, close, hide and show.
countTabs();
onShareChange(() => inFlight.wake());

/**
 * Every place free again, as on a page just loaded: what is in flight goes on, uncounted, and what
 * was still waiting its turn is never sent. For the tests, where every file is one page: a fake
 * server that never answers would otherwise hold its places for every test after it, and a request
 * one test made would go out in the next, to that test's server (app/tests/preload.ts).
 */
export function freeEveryPlace(): void {
  resetPagePersonForTests();
  inFlight.clearQueue();
  inFlight = laneLimit(readsForThisTab, ACTIONS_AT_ONCE);
  countTabsForTests();
  uploadsInFlight.clearQueue();
  uploadsInFlight = pLimit(UPLOADS_AT_ONCE);
}

/**
 * `send` through `run`, failing at once, unsent, when its caller gives up while it waits. Nor is it
 * sent once its place is free if the page is no longer the person's who asked for it (`askedIn`,
 * lib/page-person.ts), and it waits while whose the session is is being found out.
 */
function within<T>(
  run: (send: () => Promise<T>) => Promise<T>,
  send: () => Promise<T>,
  signal?: AbortSignal | null,
  askedIn = pageEra(),
): Promise<T> {
  // The one read a hold waits on, of whose a renewed session is: it waits for nothing.
  if (isCheckingWho(signal)) return send();
  const cleared = async () => {
    await clearToSend(askedIn);
    return send();
  };
  if (!signal) return run(cleared);
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const gaveUp = () => reject(signal.reason);
    signal.addEventListener("abort", gaveUp, { once: true });
    run(async () => {
      if (signal.aborted) throw signal.reason;
      return cleared();
    })
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", gaveUp));
  });
}

/**
 * `send` when one of this page's {@link REQUESTS_AT_ONCE} places is free, in its `lane`
 * (`lib/request-lanes.ts`): by default its read's, or `first`. A request its caller gives up on while
 * it waits fails at once with the signal's reason, and is never sent: its place goes to the next.
 *
 * For the few requests the app makes to its OpenBot without `client` (a file's bodyless probe), so
 * they wait their turn with everything else.
 */
export function whenFree<T>(
  send: () => Promise<T>,
  signal?: AbortSignal | null,
  lane: Lane = laneNow(signal),
  askedIn = pageEra(),
): Promise<T> {
  return within(
    // A read from a hidden tab also takes its turn among the hidden tabs' few (lib/tab-share.ts).
    (go) => inFlight(lane === "act" ? go : () => hiddenRead(go), lane, signal),
    send,
    signal,
    askedIn,
  );
}

// A read a press waits on moves from the reads' places to the press's (`forThePress`).
onPromoted((signal) => inFlight.promote(signal));

/**
 * `send`, a request sending a file, when it may have a place ({@link UPLOADS_AT_ONCE}), and then in
 * the `later` lane: a file's part holds its place until the whole part has gone out, so it never goes
 * ahead of the reads a screen shows, which are answered in a moment (`lib/request-lanes.ts`).
 */
function whenFreeForFile<T>(
  send: () => Promise<T>,
  signal?: AbortSignal | null,
  askedIn = pageEra(),
): Promise<T> {
  return within(
    (go) => uploadsInFlight(go),
    () => whenFree(send, signal, "later", askedIn),
    signal,
    askedIn,
  );
}

/** Whether a request sends a file: a body that isn't JSON's text, or one whose progress is followed. */
function sendsFile(init: RequestInit, onUploadProgress?: UploadProgress) {
  return (
    onUploadProgress !== undefined ||
    (init.body !== undefined &&
      init.body !== null &&
      typeof init.body !== "string")
  );
}

/** How many bytes of a request's body have gone out so far. */
export type UploadProgress = (sentBytes: number) => void;

/**
 * A request whose caller follows its body going out, for a file's part on a slow connection.
 *
 * XMLHttpRequest, because `fetch` says nothing while a body is being sent: no browser reports a
 * `fetch` upload's progress. `upload.onprogress` is the one way every browser reports it. Everything else is
 * what `fetch` would do: the same method, headers, body and cookie, a `Response` with the status,
 * headers and body the server sent, a TypeError when there is no answer at all, and an
 * AbortError when the caller gives up.
 */
function sendFollowingUpload(
  url: string,
  init: RequestInit,
  onUploadProgress: UploadProgress,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const { signal } = init;
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const xhr = new XMLHttpRequest();
    xhr.open(init.method ?? "GET", url);
    xhr.withCredentials = init.credentials === "include";
    xhr.responseType = "blob";
    for (const [name, value] of new Headers(init.headers))
      xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (event) => onUploadProgress(event.loaded);
    const abort = () => xhr.abort();
    signal?.addEventListener("abort", abort, { once: true });
    const settle = () => signal?.removeEventListener("abort", abort);
    xhr.onload = () => {
      settle();
      // A status that has no body may not be given one (the Fetch standard's null body statuses).
      const empty = [101, 103, 204, 205, 304].includes(xhr.status);
      resolve(
        new Response(empty ? null : (xhr.response as Blob), {
          status: xhr.status,
          statusText: xhr.statusText,
          headers: headersOf(xhr.getAllResponseHeaders()),
        }),
      );
    };
    xhr.onerror = xhr.ontimeout = () => {
      settle();
      reject(new TypeError("Network request failed"));
    };
    xhr.onabort = () => {
      settle();
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    xhr.send((init.body ?? null) as XMLHttpRequestBodyInit | null);
  });
}

/** The headers `getAllResponseHeaders` lists, one `name: value` to a line. */
function headersOf(raw: string): Headers {
  const headers = new Headers();
  for (const line of raw.trim().split(/[\r\n]+/)) {
    const colon = line.indexOf(":");
    if (colon > 0)
      headers.append(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
  }
  return headers;
}

/**
 * The one `fetch`. Each outcome is reported to `lib/desktop/reachability.ts`, which is how the app
 * knows the OpenBot it talks to stopped answering, and answers again. A web page answering an API
 * request in OpenBot's place (`answeredByAPage`) shows the line, as a lost network does.
 *
 * A 502 is read before it is handed back, so a read failing on the relay's own answer fails with
 * the connection already known to be lost, and waits for OpenBot (`connection-lost.ts`).
 *
 * Every request names this app ({@link CLIENT_NAME}). A 400 is read before it is handed back too, so
 * a refusal for being too old an app is known before the request fails, and the update screen shows
 * in place of whatever failed (`lib/client-version/refusal.ts`).
 *
 * A request answered with a failure, one that got no answer, and one with no answer yet after 30
 * seconds are each kept for the troubleshooting logs, and inside OpenBot Desktop handed to its log
 * (`lib/desktop/problems.ts`): its method, its path without the query, and the server's request id.
 */
async function attempt(
  path: string,
  init: RequestInit,
  onUploadProgress: UploadProgress | undefined,
  /** The page's era the request was asked for in (lib/page-person.ts): sent only while it lasts. */
  askedIn: number,
): Promise<Response> {
  /*
   * A request that fails, gets no answer, or is slow is kept for the troubleshooting logs: timed
   * from when it goes out, not from when it was asked, so waiting its turn is not "slow".
   */
  let watch = undefined as ReturnType<typeof watchRequest> | undefined;
  let response: Response;
  /*
   * A page hidden for going sends nothing it can't be answered to: WebKit refuses such a request and
   * logs it as an access control failure. Only what is marked to outlive the page goes (`keepalive`,
   * a last report or "I closed it"). Given up as a cancelled read is (`lib/cancelled-reads.ts`).
   */
  if (pageGone() && !init.keepalive) throw leftWithThePage();
  /*
   * Its lane, known now, before anything here waits (`lib/request-lanes.ts`): a file's is `later`, a
   * write the person pressed is `act`, in places of its own, and never waits behind a read.
   */
  const file = sendsFile(init, onUploadProgress);
  const lane = file ? "later" : laneOfRequest(init.method, path, init.signal);
  try {
    const sent: RequestInit = {
      ...init,
      headers: withClientName(init.headers),
      // The session's cookie, unless the caller asks as nobody (`readDeployment` for somebody in no organization).
      credentials: init.credentials ?? "include",
      // What can wait goes after the page's own at the browser too, and what the screen is there to
      // show, or the person pressed, ahead of it (the Fetch Priority API).
      ...(lane === "later"
        ? { priority: "low" as const }
        : lane === "now" || lane === "act"
          ? { priority: "high" as const }
          : {}),
    };
    /*
     * One of the page's places in flight, held until the answer's headers arrive (`REQUESTS_AT_ONCE`),
     * in its lane; a file only among the few places files may hold (`UPLOADS_AT_ONCE`).
     */
    const go = () => {
      // OpenBot's own check is not a failed request of the person's (`checkSignal`).
      if (!isReachabilityCheck(init.signal))
        watch = watchRequest(path, init.method);
      return onUploadProgress
        ? sendFollowingUpload(apiUrl(path), sent, onUploadProgress)
        : fetch(apiUrl(path), sent);
    };
    response = await (file
      ? whenFreeForFile(go, init.signal, askedIn)
      : whenFree(go, init.signal, lane, askedIn));
  } catch (error) {
    // Never sent: nothing was asked of OpenBot, and nothing is known of it.
    if (error instanceof NotSentError) throw error;
    /*
     * A request given up, by its own signal or by the page leaving, got no answer because nobody
     * waits for one: it says nothing about whether OpenBot answers, and fails as given up, with the
     * signal's own reason, whatever words the browser rejected it with (`givenUpRequest`).
     */
    const gaveUp = givenUpRequest(error, init.signal);
    if (gaveUp !== undefined) {
      watch?.rejected(gaveUp);
      throw gaveUp;
    }
    watch?.rejected(error);
    noteNoAnswer(error);
    // A request the page gave up on (an AbortError) is not this, and is handed back as it is.
    if (error instanceof TypeError) throw new NoAnswerError(error);
    throw error;
  }
  watch?.answered(response);
  /*
   * A web page in OpenBot's place is no answer from OpenBot: the line shows and reads wait for it.
   * The request still fails as it always did, in the caller's words, and never as a sign-out: it
   * carries no answer of OpenBot's (`lib/auth/signed-out.ts`).
   */
  if (answeredByAPage(response)) {
    noteUnreachable();
    return response;
  }
  const noted = noteAnswer(response);
  if (response.status === 502) await noted;
  if (response.status === 400) await noteRefusal(response);
  return response;
}

/**
 * Embedded, a request refused for want of a session (401) renews it from the host's assertion
 * (`lib/embed/session.ts`) and is sent once more: once, never in a loop, and never for the renewal's
 * own request. A second 401, or a renewal the host refuses, is the answer as it came. The retry sends
 * `init` as it was, which is only the same body for a string (JSON); a stream is spent by the first
 * send. A hosted sign-in's own renewal (`OpenBot-Sign-In`, `lib/auth/renewal.ts`) is left to that,
 * and nothing renews while a hover's preload reads (`withoutEmbedRenewal`).
 *
 * WHOSE REQUEST IT IS. A request notes the page's era when it is asked for (lib/page-person.ts), and
 * is sent only while it lasts: not once its place is free, nor again after the renewal, if the page
 * has been another person's since. A renewal is the same person's only when OpenBot says so; when it
 * can't be told, the request is not sent again ({@link NotSentError}), and its caller keeps it.
 */
async function request(
  path: string,
  init: RequestInit,
  onUploadProgress?: UploadProgress,
): Promise<Response> {
  const askedIn = pageEra();
  const response = await attempt(path, init, onUploadProgress, askedIn);
  if (
    response.status !== 401 ||
    !embedConfig() ||
    path === EMBED_SESSION_PATH ||
    response.headers.has(SIGN_IN_HEADER) ||
    !embedRenewalAllowed()
  )
    return response;
  // Refused late, after the page was another person's: it is not theirs to renew, nor to send.
  if (pageEra() !== askedIn) return response;
  const renewed = await renewEmbedSession();
  if (renewed !== "ok") {
    if (renewed.code === EMBED_UNCONFIRMED)
      throw new NotSentError(renewed.message);
    return response;
  }
  // Renewed as the same person, but perhaps after the page was another's: a late refusal.
  if (pageEra() !== askedIn) return response;
  return attempt(path, init, onUploadProgress, askedIn);
}

/** Every request in this app is authenticated, and every one of them is JSON or nothing. */
function initOf(options: ClientOptions): RequestInit {
  const headers = {
    ...options.headers,
    ...(options.body === undefined
      ? {}
      : { "content-type": "application/json" }),
  };
  return {
    method: options.method,
    headers: Object.keys(headers).length === 0 ? undefined : headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    ...(options.signal ? { signal: options.signal } : {}),
  };
}

async function send(path: string, options: ClientOptions): Promise<Response> {
  return request(path, initOf(options));
}

/**
 * A request whose failure is a value rather than a throw.
 *
 * For the endpoints where a refusal is the answer: the gateway declining a component call, or the
 * catalogue announcement that is allowed to come back empty. Those callers read the status
 * themselves, and turning a refusal into an exception would make the boundary working look like the
 * boundary breaking.
 */
export function tryClient(
  path: string,
  options: ClientOptions = {},
): Promise<Response> {
  return send(path, options);
}

/** The server answered, and said no. `status` tells a refusal (4xx) from a server that broke (5xx). */
export class ClientError extends Error {
  readonly status: number;
  /**
   * The refusal's stable name, when the server gave one: the API's problem `code`
   * (`LINKED_ACCOUNTS_UNAVAILABLE`), or the `code` a few of today's routes answer beside `error`.
   */
  readonly code: string | undefined;
  /**
   * What else the refusal said, when it was JSON: the members a problem carries beside its sentence,
   * such as the rule that refused a Bot's action on its computer.
   */
  readonly body: Record<string, unknown> | undefined;
  /**
   * The server's own sentence, when it sent one: `error` today, `detail` in problem details. Undefined
   * when the message is the caller's fallback.
   */
  readonly said: string | undefined;
  /** How long the server asked to be left before it is asked again (`Retry-After`), when it said. */
  readonly retryAfterMs: number | undefined;
  /**
   * How the server said to authenticate (`WWW-Authenticate`), when it said: a bearer refusal names
   * its `error` there, such as `insufficient_scope` (RFC 6750).
   */
  readonly authenticate: string | undefined;
  /**
   * The request's own sentence for its failure, when the caller gave one (`fallback`): what a screen
   * says when OpenBot failed itself, whatever text the server sent with it (lib/load-failure.tsx).
   */
  readonly fallback: string | undefined;
  constructor(
    message: string,
    status: number,
    code?: string,
    body?: Record<string, unknown>,
    retryAfterMs?: number,
    authenticate?: string,
    fallback?: string,
  ) {
    super(message);
    this.name = "ClientError";
    this.status = status;
    this.code = code;
    this.body = body;
    this.said =
      typeof body?.error === "string"
        ? body.error
        : typeof body?.detail === "string"
          ? body.detail
          : undefined;
    this.retryAfterMs = retryAfterMs;
    this.authenticate = authenticate;
    this.fallback = fallback;
  }
}

/**
 * `Retry-After` as milliseconds from now: a number of seconds, or a date (RFC 9110). Undefined when
 * there is none, or it is neither.
 */
export function retryAfterOf(response: Response): number | undefined {
  const value = response.headers.get("Retry-After")?.trim();
  if (!value) return undefined;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
}

/**
 * The error a refusal becomes, carrying the server's own sentence.
 *
 * The server's message is the useful one: it names the field or the permission that failed. Today's
 * routes put it in `error`; the API's problem details (RFC 9457) put it in `detail`. The fallback is
 * only for the cases where it sent neither, or sent something that is not JSON.
 */
async function refusal(
  response: Response,
  fallback: string | undefined,
  /** The request that was refused, as it was sent, for a write a renewal sends again. */
  sent?: { path: string; init: RequestInit },
  /** `false`: a refusal that asks for a renewal starts none (`ApiRequestOptions.renew`). */
  renew?: false,
): Promise<ClientError> {
  const body = (await response.json().catch(() => null)) as {
    error?: unknown;
    detail?: unknown;
    code?: unknown;
    appId?: unknown;
  } | null;
  // Even a body already on its way can finish after the screen (or organization) gave up the
  // request. Its refusal must not open a plan dialog or renew and replay the write on the next one.
  sent?.init.signal?.throwIfAborted();
  const message =
    typeof body?.error === "string"
      ? body.error
      : typeof body?.detail === "string"
        ? body.detail
        : undefined;
  const error = new ClientError(
    message ?? fallback ?? "That request failed.",
    response.status,
    typeof body?.code === "string" ? body.code : undefined,
    body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : undefined,
    retryAfterOf(response),
    response.headers.get("WWW-Authenticate") ?? undefined,
    fallback,
  );
  /*
   * A run refused for want of a plan, from whichever screen asked for it: the one dialog that says
   * why opens, so an action no screen checked first still tells the person (`lib/plan/card-needed.ts`).
   */
  if (error.code === PLAN_REQUIRED) showCardNeeded(error.body ?? {});
  /*
   * A hosted OpenBot's sign-in needing renewal, which is never being signed out: offered in place,
   * and the write it interrupted is kept, to be sent again once renewed (lib/auth/renewal.ts).
   */
  if (renew !== false && renewalRequired(error))
    renewHostedSignIn(
      response.headers.get(SIGN_IN_HEADER),
      sent ? await keepPendingWrite(sent.path, sent.init) : null,
    );
  return error;
}

/**
 * A write that waited for a renewal and is never sent (lib/auth/renewal.ts): the window finished as
 * another person, or as someone OpenBot couldn't name. Another person is not a 401, which reads as
 * being signed out: the new person is signed in. Undefined for an end that keeps the refusal.
 */
function notSentAfter(ended: RenewalEnd | null): Error | undefined {
  if (ended === "another person")
    return new ClientError(ANOTHER_PERSON_SAID, 409, RENEWAL_ANOTHER_PERSON);
  if (ended === "not known") return new NotSentError();
  return undefined;
}

/**
 * A request the generated API client has already shaped: its method, headers and serialised body.
 *
 * For `lib/api/request.ts` only, which is how every operation in api/openapi.yaml reaches the server.
 * It adds what every request here carries, the session cookie, and turns a refusal into the same
 * `ClientError` with the same sentence `client` gives, so a screen cannot tell which one it called.
 */
export async function clientRequest(
  path: string,
  init: RequestInit,
  fallback?: string,
  /** `false`: a refusal that asks for a renewal starts none, and nothing is kept to send again. */
  renew?: false,
  /** Told how much of the body has gone out, as it goes (`sendFollowingUpload`). */
  onUploadProgress?: UploadProgress,
): Promise<Response> {
  const response = await request(path, init, onUploadProgress);
  // A 304 is an answer only to a request that named the copy it holds (`If-None-Match`).
  if (response.status === 304 && new Headers(init.headers).has("If-None-Match"))
    return response;
  if (!response.ok) {
    const error = await refusal(
      response,
      fallback,
      renew === false ? undefined : { path, init },
      renew,
    );
    /*
     * A write refused for renewal waits where it was made while the person confirms it's them in the
     * renewal's own window, and is then sent again, once, with its own Idempotency-Key, so its screen
     * shows the answer (an invitation sent) rather than a sign-in page (lib/auth/renewal.ts).
     */
    const renewal =
      renew !== false && renewalRequired(error)
        ? waitForRenewal(init.method)
        : null;
    const ended = renewal ? await renewal : null;
    if (ended === "renewed")
      return clientRequest(path, init, fallback, renew, onUploadProgress);
    throw notSentAfter(ended) ?? error;
  }
  return response;
}

/**
 * A request that throws when the server says no, carrying the server's own message.
 *
 * With a `key`, the JSON body is parsed and that key unwrapped, so a caller receives the payload
 * rather than the envelope it arrived in. Without one, the `Response` is returned for a caller that
 * only needed to know it worked.
 */
export async function client<T>(
  path: string,
  key: string,
  options?: ClientOptions,
): Promise<T>;
export async function client(
  path: string,
  options?: ClientOptions,
): Promise<Response>;
export async function client<T>(
  path: string,
  keyOrOptions?: string | ClientOptions,
  maybeOptions?: ClientOptions,
): Promise<T | Response> {
  const key = typeof keyOrOptions === "string" ? keyOrOptions : undefined;
  const options =
    (typeof keyOrOptions === "string" ? maybeOptions : keyOrOptions) ?? {};

  const response = await send(path, options);

  if (!response.ok) {
    const init = initOf(options);
    const error = await refusal(response, options.fallback, { path, init });
    // A write refused for renewal waits for it, then is sent again, as in `clientRequest`.
    const renewal = renewalRequired(error) ? waitForRenewal(init.method) : null;
    const ended = renewal ? await renewal : null;
    if (ended === "renewed")
      return typeof keyOrOptions === "string"
        ? client<T>(path, keyOrOptions, maybeOptions)
        : client(path, keyOrOptions);
    throw notSentAfter(ended) ?? error;
  }

  if (key === undefined) return response;

  // A 204 or a non-JSON body used to throw a bare SyntaxError, and `null` or an array body threw
  // a TypeError on property access. Malformed success is a failed request with the fallback.
  const body = (await response.json().catch(() => null)) as unknown;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error(options.fallback ?? "That request failed.");
  }
  return (body as Record<string, T>)[key];
}
