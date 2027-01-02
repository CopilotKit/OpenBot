import { equalJitter } from "@openbot/shared/retry-wait";
import { openBotsOwnRefusal, refusedAsSignedOut } from "@/lib/auth/signed-out";
import { ClientError, NoAnswerError } from "@/lib/client";
import { askAgainAfterMs } from "@/lib/load-failure";

/**
 * HOW LONG A READ THAT FAILED WAITS BEFORE IT ASKS AGAIN: the one rule for every read the app asks
 * again by itself outside TanStack Query (a store with a timer of its own), as the query client's
 * retry rule is for every query (`query-client.ts`).
 *
 * FOUND ON STAGING (build 333, 1 Jan 2027): the Bot's computer's "who has control" read answered
 * every failure by asking again a second later, for as long as the conversation stayed open. A
 * computer that could not be reached was asked 60 times a minute from one tab, and a 429 ("You're
 * sending more requests than OpenBot can take at once. Try again in a second.") was asked again
 * after a second whatever it said, so the refusals fed themselves and the rest of the page was
 * refused with them.
 *
 * As the leaders do (AWS Builders' Library, "Timeouts, retries and backoff with jitter"; TanStack
 * Query's own retry, which doubles each wait up to a ceiling; HTTP's `Retry-After`, RFC 9110): each
 * failure in a row doubles the wait, up to a ceiling, drawn at random so many pages don't come back
 * on the same beat (`equalJitter`, since a poll must not ask again at once); never sooner than the
 * server's `Retry-After`; and a refusal that asking again can't change (OpenBot's own 4xx, other
 * than 408, 429 or a renewable sign-in) is not asked again on a timer at all. A 4xx that is not OpenBot's own answer (a
 * company proxy's sign-in page, a gateway's refusal) says nothing about the read, so it is a missed
 * read and asked again later on the same rule. Found in review (1 Jan 2027): a proxy's 401 page
 * stopped the wheel's read for good.
 */

/** The longest a failed read waits before asking again, whatever failed. */
export const LONGEST_FAILURE_WAIT_MS = 60_000;

/**
 * Whether asking again later can change the answer: no answer at all, a timeout, a 429, a 5xx, or a
 * refusal OpenBot didn't give itself ({@link openBotsOwnRefusal}).
 */
export function passingFailure(error: unknown): boolean {
  if (!(error instanceof ClientError)) return true;
  // A proxy's sign-in page gives no answer about the OpenBot session. Keep
  // backing off on that read. Only OpenBot can say the person signed out.
  if (error.status === 401) return !refusedAsSignedOut(error);
  return (
    error.status === 0 ||
    error.status === 408 ||
    error.status === 429 ||
    error.status >= 500 ||
    !openBotsOwnRefusal(error)
  );
}

/**
 * The wait before asking again after the `failures`th failure in a row (from 1), or null when
 * `error` is a refusal that asking again can't change. `firstMs` is the wait after the first.
 * `random` is a draw in [0, 1); a test passes its own.
 */
export function waitAfterFailure(
  error: unknown,
  failures: number,
  firstMs: number,
  random: number = Math.random(),
): number | null {
  if (!passingFailure(error)) return null;
  const ceiling = Math.min(
    firstMs * 2 ** Math.max(failures - 1, 0),
    LONGEST_FAILURE_WAIT_MS,
  );
  const drawn = equalJitter(ceiling, random);
  const told = askAgainAfterMs(error);
  return told === undefined ? drawn : Math.max(drawn, told);
}

/**
 * Whether a REQUEST that failed can be made again later and work: OpenBot answered 429 ("try again
 * shortly"), broke (5xx), timed out, or gave no answer at all ({@link passingFailure}). Only a
 * request's answer: anything else that was thrown (a microphone, a browser that can't, a check of
 * the app's own) is not a reason to ask again.
 */
export function askAgainLater(error: unknown): boolean {
  return (
    error instanceof NoAnswerError ||
    (error instanceof ClientError && passingFailure(error))
  );
}

/** The longest a request is asked again for, by default, before its refusal is said. */
export const ASK_AGAIN_WITHIN_MS = 5 * LONGEST_FAILURE_WAIT_MS;

/** Resolves after `ms`, or rejects at once when `signal` is aborted. */
export function waitOut(ms: number, signal?: AbortSignal): Promise<void> {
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

/**
 * A REQUEST MADE OUTSIDE TANSTACK QUERY (a poll with its own loop, a call, a gate, a press that
 * carries on by itself) IS ASKED AGAIN ON THE SAME RULE AS EVERY READ. A refusal that says "not now"
 * ({@link askAgainLater}) waits {@link waitAfterFailure} (doubled, jittered, never sooner than
 * `Retry-After`) and `ask` is made again; anything else, or a wait that would go past `until`, is
 * thrown as it came, so the server's own sentence is what the person reads.
 *
 * FOUND IN AN AUDIT OF REFUSED REQUESTS (Jan 2027): a voice call, a move of Bots, a file export and
 * a computer handoff each ended for good on one 429, where every read waits it out. OpenAI's
 * rate-limit guide asks exactly this of a client: honour `Retry-After`, else back off exponentially
 * with jitter, and bound both the tries and the time spent.
 */
export async function askAgainWhileNotNow<T>(
  ask: () => Promise<T>,
  options: {
    /** The wait after the first refusal; each one in a row doubles it. */
    firstMs?: number;
    /** The time (ms since the epoch) no wait may pass, read afresh after each refusal. */
    until?: () => number;
    /** Aborts a wait at once: the flow was given up. */
    signal?: AbortSignal;
    /** Whether the answer is still wanted, checked before and after each wait. */
    wanted?: () => boolean;
    /** Told each refusal that is being waited out, before the wait. */
    onWait?: (error: unknown) => void;
  } = {},
): Promise<T> {
  const firstMs = options.firstMs ?? 1_000;
  const startedAt = Date.now();
  const until = options.until ?? (() => startedAt + ASK_AGAIN_WITHIN_MS);
  for (let failures = 1; ; failures++) {
    try {
      return await ask();
    } catch (error) {
      const wait = askAgainLater(error)
        ? waitAfterFailure(error, failures, firstMs)
        : null;
      if (
        wait === null ||
        options.wanted?.() === false ||
        Date.now() + wait > until()
      )
        throw error;
      options.onWait?.(error);
      await waitOut(wait, options.signal);
      if (options.wanted?.() === false) throw error;
    }
  }
}
