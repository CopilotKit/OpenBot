import { ClientError } from "@/lib/client";
import { mayPass } from "./may-pass";

/**
 * SENDING A REQUEST AGAIN BY ITSELF WHILE ITS FAILURE MAY PASS, AS THE LEADERS' CLIENTS DO.
 *
 * Up to {@link MOST_TRIES} tries. Before each try after the first the wait is drawn at random
 * between nothing and a ceiling that doubles from 1 second to at most 30 ("full jitter", AWS's
 * guidance for backoff: tabs that failed together don't all come back at once). A server that
 * said how long to leave it (`Retry-After`) is left at least that long, up to a minute. Only a
 * failure that may pass is tried again (`mayPass`): no answer, a timeout, too many requests, a
 * server that is busy or broken, or a refusal OpenBot marks retryable. Any other refusal is the
 * answer at once. The caller sends the same request each time, its Idempotency-Key included.
 */
export const MOST_TRIES = 8;

const FIRST_CEILING_MS = 1000;
const LONGEST_CEILING_MS = 30_000;
/** The longest a server's `Retry-After` is waited out before the next try. */
const LONGEST_RETRY_AFTER_MS = 60_000;

/**
 * How long to wait after the `failed`th try failed, before the next: a random share of a ceiling
 * that doubles each time (1s, 2s, 4s … at most 30s), or the server's `Retry-After` if that is
 * longer (at most a minute). `random` is `Math.random`'s shape, for a test to pick the share.
 */
export function waitBefore(
  failed: number,
  failure: unknown,
  random: () => number = Math.random,
): number {
  const ceiling = Math.min(
    LONGEST_CEILING_MS,
    FIRST_CEILING_MS * 2 ** (failed - 1),
  );
  const backoff = random() * ceiling;
  const asked =
    failure instanceof ClientError ? failure.retryAfterMs : undefined;
  return asked === undefined
    ? backoff
    : Math.max(backoff, Math.min(asked, LONGEST_RETRY_AFTER_MS));
}

export type RetryOptions = {
  /** Stops the tries, and any wait between them, with the signal's reason. */
  signal?: AbortSignal;
  /** At most this many tries in all; {@link MOST_TRIES} unless said. */
  tries?: number;
  /** For a test: the share of each ceiling to wait (`Math.random` unless said). */
  random?: () => number;
};

/** A wait that the signal ends early, rejecting with its reason. */
function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const stop = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal?.addEventListener("abort", stop, { once: true });
  });
}

/** Send a request, and again while its failure may pass. Throws the last failure as it came. */
export async function sendRetrying<T>(
  send: () => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const { signal, tries = MOST_TRIES, random = Math.random } = options;
  for (let failed = 0; ; ) {
    signal?.throwIfAborted();
    try {
      return await send();
    } catch (error) {
      failed += 1;
      // Given up on by the caller: that is the answer, whatever the try said.
      if (signal?.aborted) throw signal.reason;
      if (failed >= tries || !mayPass(error)) throw error;
      await pause(waitBefore(failed, error, random), signal);
    }
  }
}
