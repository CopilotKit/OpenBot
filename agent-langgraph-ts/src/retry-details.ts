/**
 * What this engine says about retrying on the RUN_ERROR a failed run ends with, in the fields any
 * AG-UI Bot may send OpenBot (docs/agent-frameworks.md, "Errors and retries"), named after the
 * providers' own headers:
 *  - `retryCount`: the retries this engine made for the failure (the SDKs' `X-Stainless-Retry-Count`).
 *    OpenBot then never runs the turn again on top for a rate limit or an outage while a person
 *    watches, as Claude Code shows the error once its own retries are spent.
 *  - `retryAfterMs`: the wait the provider asked for (`retry-after-ms`, `retry-after`), where it asked
 *    for one, so OpenBot can wait it out, or say it, rather than guess.
 *
 * The built-in engine uses the public channel, as every Bot a person connects does: nothing here is
 * private to OpenBot's own engines.
 */

export type RetryDetails = { retryCount?: number; retryAfterMs?: number };

const noted = new WeakMap<object, RetryDetails>();

/** Notes on an error a model call gave up on what it retried first. Returns the error. */
export function noteRetried<T>(error: T, details: RetryDetails): T {
  if (error && typeof error === "object") noted.set(error, details);
  return error;
}

/** The details noted on a thrown error, or on anything it wraps (`cause`), as RUN_ERROR metadata. */
export function retryMetadataOf(error: unknown): RetryDetails {
  const seen = new Set<unknown>();
  for (
    let link = error;
    link && typeof link === "object" && !seen.has(link) && seen.size < 16;
    link = (link as { cause?: unknown }).cause
  ) {
    seen.add(link);
    const details = noted.get(link);
    if (details)
      return {
        ...(details.retryCount !== undefined
          ? { retryCount: details.retryCount }
          : {}),
        ...(details.retryAfterMs !== undefined
          ? { retryAfterMs: details.retryAfterMs }
          : {}),
      };
  }
  return {};
}
