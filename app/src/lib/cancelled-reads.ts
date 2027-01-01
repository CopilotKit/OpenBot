/**
 * A READ OPENBOT CANCELLED ON PURPOSE IS NOT AN ERROR.
 *
 * TanStack Query hands every read an `AbortSignal` and aborts it when the read is no longer wanted:
 * asked again while still loading (`refetchQueries` and `invalidateQueries` cancel the read in
 * flight first), its screen closed, or its key changed under it. "When a query becomes out-of-date
 * or inactive, this `signal` will become aborted"
 * (https://tanstack.com/query/v5/docs/framework/react/guides/query-cancellation, read 23 December
 * 2026). It aborts with no reason of its own, so the browser makes one: a DOMException named
 * `AbortError`, "signal is aborted without reason", and every request made with that signal is
 * rejected with that same object.
 *
 * TanStack Query itself drops that rejection. But any other promise holding it, left without a
 * handler, reached the page as an unhandled rejection and was reported as a crash: 19 an hour on
 * OpenBot Cloud on 23 December 2026, from a Bot's Setup page, conversations and the Bots list,
 * hiding the real errors in the same report.
 *
 * So the reason of every signal TanStack Query aborts is noted here as it aborts, and the error
 * reporting leaves out exactly those objects (`lib/error-reporting.tsx`). An `AbortError` from
 * anywhere else (a request OpenBot gave up on for its own reasons, a time limit, the browser) is
 * still reported: nothing is left out by its name or its words. Sentry's JavaScript SDK, whose
 * default filters the reporting already takes whole, leaves no `AbortError` out by default either
 * (`DEFAULT_IGNORE_ERRORS`, packages/core/src/integrations/eventFilters.ts, read 23 December 2026).
 */

import { isCancelledError } from "@tanstack/react-query";

/** The reasons of the read signals TanStack Query aborted, as the browser made them. */
const cancelledOnPurpose = new WeakSet<object>();

/** Notes `signal`'s reason once it is aborted, before any promise rejected with it is reported. */
function watch(signal: AbortSignal): void {
  const note = () => {
    const reason: unknown = signal.reason;
    if (typeof reason === "object" && reason !== null)
      cancelledOnPurpose.add(reason);
  };
  if (signal.aborted) note();
  // The `abort` event is dispatched inside `abort()`, before any rejection it caused is handled or
  // reported (both wait for the microtasks after it).
  else signal.addEventListener("abort", note, { once: true });
}

/**
 * The context a query function is called with, whose `signal` is noted when it is read.
 *
 * Read lazily, as TanStack Query's own getter is: a query function that never reads `signal` is not
 * cancelled when its screen closes (it runs on and fills the cache), and one that does is. Reading
 * it here only when the query function does keeps that difference.
 */
export function withCancellationNoted<Context extends object>(
  context: Context,
): Context {
  const descriptors: PropertyDescriptorMap =
    Object.getOwnPropertyDescriptors(context);
  const signal = descriptors.signal;
  if (!signal) return context;
  // TanStack Query defines `signal` as not configurable, so it is replaced before it is defined.
  return Object.defineProperties(
    {},
    {
      ...descriptors,
      signal: {
        enumerable: true,
        get: () => {
          const read: unknown = signal.get
            ? signal.get.call(context)
            : signal.value;
          if (read instanceof AbortSignal) watch(read);
          return read;
        },
      },
    },
  ) as Context;
}

/**
 * Whether `error` is what a read TanStack Query cancelled on purpose was rejected with, itself or
 * as the `cause` of an error made from it, TanStack Query's own `CancelledError`, or a request the
 * page leaving gave up (`givenUpRequest`).
 */
export function cancelledRead(error: unknown): boolean {
  let at: unknown = error;
  for (let depth = 0; depth < 5; depth += 1) {
    if (typeof at !== "object" || at === null) return false;
    if (cancelledOnPurpose.has(at) || isCancelledError(at)) return true;
    at = (at as { cause?: unknown }).cause;
  }
  return false;
}

/*
 * A REQUEST THE PAGE LEAVING GAVE UP IS NOT AN ERROR EITHER.
 *
 * Leaving the page (a reload, a link to another site, closing the tab) stops every request it still
 * has in flight. WebKit may stop them before the page is hidden, and rejects each with the TypeError
 * it gives any request that got no answer ("Load failed"); a request sent after that fails at once,
 * and WebKit logs it as "Fetch API cannot load <address> due to access control checks."
 * (`ThreadableLoader::logError`, WebKit's Source/WebCore/loader/ThreadableLoader.cpp, read 1 January
 * 2027: a cancelled load logs nothing; any other failed load is logged, and one refused before it
 * went out is told as an access control failure). Read as OpenBot not answering, such a request
 * showed the connection line, could be asked again (which draws that log line for the same address)
 * and, left unhandled, was reported as a crash: the Chief of Staff's, the Bots' attention and the
 * Tasks list's reads on pages left while they loaded (staging, WebKit, 1 January 2027).
 *
 * So from the moment the page may be leaving (`beforeunload`) a request that got no answer is a
 * request given up, as a read TanStack Query cancelled is; once the page is hidden for going
 * (`pagehide`), nothing new is sent but what was marked to outlive it (`keepalive`). A page kept
 * after all (the back-forward cache's `pageshow`, a navigation that turned into a download) is
 * itself again: a request that gets no answer LEAVING_HINT_MS after `beforeunload` is OpenBot not
 * answering, as before.
 */

/** How long after `beforeunload` a request that got no answer is put down to the page leaving. */
export const LEAVING_HINT_MS = 10_000;

/** When `beforeunload` was last seen, while the page has not been shown again since. */
let leavingSince: number | undefined;
/** Hidden for going (`pagehide`), and not shown again since. */
let gone = false;

/**
 * The page listened on, once, known by its document: the page's own, or a test's page made after
 * this module loaded. Not by `window`: a test's page is put on the same global object each time
 * (happy-dom's `GlobalRegistrator.register` sets `window` to `globalThis`), so the window a listener
 * was added on looks the same as the next test's, whose events never reach it; each page has a
 * document of its own.
 */
let listening: object | undefined;

/** Listens for the page leaving, on the page there is now: at load, and again before each ask. */
function listenForLeaving(): void {
  if (typeof window === "undefined" || !window.addEventListener) return;
  if (typeof document === "undefined" || listening === document) return;
  listening = document;
  window.addEventListener("beforeunload", () => {
    leavingSince = Date.now();
  });
  window.addEventListener("pagehide", () => {
    gone = true;
  });
  window.addEventListener("pageshow", () => {
    gone = false;
    leavingSince = undefined;
  });
}
listenForLeaving();

/** Whether the page is leaving, or may be: hidden for going, or just asked to unload. */
export function pageLeaving(now: number = Date.now()): boolean {
  listenForLeaving();
  return (
    gone || (leavingSince !== undefined && now - leavingSince < LEAVING_HINT_MS)
  );
}

/** Whether the page is hidden for going: nothing it sends now can be answered to it. */
export function pageGone(): boolean {
  listenForLeaving();
  return gone;
}

/** For a test: the page as it is when it loads, neither leaving nor gone, and listened on. */
export function forgetLeaving(): void {
  gone = false;
  leavingSince = undefined;
  listenForLeaving();
}

/** A request given up because the page is leaving, noted as cancelled on purpose. */
export function leftWithThePage(): DOMException {
  const error = new DOMException(
    "The request was given up as the page left.",
    "AbortError",
  );
  cancelledOnPurpose.add(error);
  return error;
}

/** Whether `error` is how a request that got no answer fails: a TypeError, or an abort. */
function unanswered(error: unknown): boolean {
  return (
    error instanceof TypeError ||
    (typeof error === "object" &&
      error !== null &&
      (error as { name?: unknown }).name === "AbortError")
  );
}

/**
 * What a request that failed before it was answered should fail with, when it was given up rather
 * than unanswered; undefined when it is OpenBot not answering.
 *
 * - Its own signal aborted: the signal's reason, whatever the browser rejected it with (WebKit's
 *   "Load failed", its own AbortError), as the Fetch standard has it reject ("abort the fetch() call
 *   with p, request, responseObject, and requestObject's signal's abort reason",
 *   https://fetch.spec.whatwg.org/#dom-global-fetch). A read TanStack Query cancelled is then known by
 *   that reason, as `withCancellationNoted` noted it; an app's own signal keeps its own reason.
 * - The page leaving: a noted AbortError (`leftWithThePage`).
 */
export function givenUpRequest(
  error: unknown,
  signal: AbortSignal | null | undefined,
): unknown {
  if (signal?.aborted)
    return signal.reason ?? new DOMException("Aborted", "AbortError");
  if (pageLeaving() && unanswered(error)) return leftWithThePage();
  return undefined;
}
