import { equalJitter } from "@openbot/shared/retry-wait";
import { refusedAsSignedOut } from "@/lib/auth/signed-out";
import { ClientError } from "@/lib/client";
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
 * Whether OpenBot itself gave a refusal: its own answer names the refusal (a problem's `code`) or
 * says it in its own words (`error`, or a problem's `detail`). A proxy's or a gateway's page in
 * between (an HTML sign-in page, a bare JSON `message`) carries neither, and says nothing about the
 * read itself.
 */
export function openBotsOwnRefusal(error: ClientError): boolean {
  return error.code !== undefined || error.said !== undefined;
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
