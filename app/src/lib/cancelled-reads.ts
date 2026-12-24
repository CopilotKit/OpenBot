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
 * as the `cause` of an error made from it.
 */
export function cancelledRead(error: unknown): boolean {
  let at: unknown = error;
  for (let depth = 0; depth < 5; depth += 1) {
    if (typeof at !== "object" || at === null) return false;
    if (cancelledOnPurpose.has(at)) return true;
    at = (at as { cause?: unknown }).cause;
  }
  return false;
}
