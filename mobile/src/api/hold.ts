/**
 * The phone's wait after OpenBot refused it as too many (429): nothing more is sent until the wait is over.
 *
 * A limit on the phone is on all of it. OpenBot Cloud's edge (Cloudflare) counts requests by the phone's address and,
 * past its limit, refuses every request from it for a minute: the terms, sign-in, everything. Sending more in that
 * minute is refused too, and each one counts against the phone again. On 4 December 2026, build 7's push loop sent
 * some 35,000 a minute, so the phone was refused for as long as the app was open, and the terms couldn't load.
 *
 * So, as the leading clients do (GitHub's and Stripe's guidance, Google Cloud's and AWS's retry strategies): the
 * server's Retry-After is waited out to the end; with none, the wait doubles with each refusal in a row, from one
 * second to a minute, half of it at random so phones refused together don't come back together. A request asked for
 * while the phone waits is refused here, at once, with the server's sentence and the time left, and never sent.
 *
 * It imports nothing, so it is tested without a phone.
 */

/** The first wait with no Retry-After, and the longest. */
export const FIRST_WAIT_MS = 1_000;
export const LONGEST_WAIT_MS = 60_000;
/** The longest Retry-After honoured: a date or a number past this is read as this. */
export const LONGEST_RETRY_AFTER_MS = 10 * 60_000;

export type RequestHold = {
  /** How long the phone still waits, in milliseconds: 0 when it may send. */
  left(): number;
  /** What the server said when it refused, for a request refused here while the phone waits. */
  said(): string | undefined;
  /** The server refused a request as too many, with its Retry-After in milliseconds when it sent one. */
  refused(retryAfterMs: number | undefined, said: string | undefined): void;
  /** The server answered a request without refusing it as too many: the next refusal starts from the first wait. */
  answered(): void;
};

export function createRequestHold(
  now: () => number = Date.now,
  random: () => number = Math.random,
): RequestHold {
  let until = 0;
  let refusals = 0;
  let sentence: string | undefined;
  return {
    left: () => Math.max(0, until - now()),
    said: () => sentence,
    refused(retryAfterMs, said) {
      const at = now();
      sentence = said ?? sentence;
      // Requests already on their way when the first refusal came are refused for the same reason: one refusal.
      const waiting = until > at;
      if (!waiting) refusals += 1;
      const wait =
        retryAfterMs !== undefined
          ? Math.min(Math.max(0, retryAfterMs), LONGEST_RETRY_AFTER_MS)
          : (() => {
              const full = Math.min(
                FIRST_WAIT_MS * 2 ** (refusals - 1),
                LONGEST_WAIT_MS,
              );
              return full / 2 + (full / 2) * random();
            })();
      until = Math.max(until, at + wait);
    },
    answered() {
      refusals = 0;
    },
  };
}
