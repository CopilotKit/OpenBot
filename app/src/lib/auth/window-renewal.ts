import type { QueryClient } from "@tanstack/react-query";
import {
  keepPendingWriteAgain,
  renewalsAsked,
  takePendingWrite,
  windowAskedAgain,
} from "./renewal";
import {
  type ReplayOutcome,
  readEverythingAgain,
  replayPendingWrite,
} from "./renewal-replay";

/**
 * Asking again after a hosted sign-in renewal OpenBot Desktop's window sent to the person's browser
 * (lib/auth/renewal.ts). The window never left, so nothing brings it back: it asks again when it has
 * the focus again, or on Try again.
 */

/**
 * `renewed: false` when OpenBot still asks for the renewal (it was asked for again meanwhile, and
 * the write is kept for the next try). `another: true` when another person is signed in now: the
 * write is not sent, and the window opens afresh. Otherwise the kept write's outcome, sent once, or
 * null when no write was kept and the page was only read again.
 */
export type AskedAgain =
  | { renewed: false }
  | { renewed: true; another: true }
  | { renewed: true; another?: false; outcome: ReplayOutcome | null };

let asking: Promise<AskedAgain> | null = null;

/**
 * Send the kept write once, or read the page again when none was kept, and say whether OpenBot took
 * it. One at a time: a focus and a press together ask once.
 */
export function askAgainAfterRenewal(
  queryClient: QueryClient,
): Promise<AskedAgain> {
  asking ??= (async (): Promise<AskedAgain> => {
    const before = renewalsAsked();
    const write = takePendingWrite();
    // Sent only as the person it was theirs: the browser may have signed in another account.
    const who = write ? await windowAskedAgain() : "same";
    if (who === "another") return { renewed: true, another: true };
    if (write && who === "unknown") {
      // OpenBot couldn't say who: kept for the next try, as a renewal still asked for keeps it.
      keepPendingWriteAgain(write);
      return { renewed: false };
    }
    let outcome: ReplayOutcome | null = null;
    if (write) outcome = await replayPendingWrite(write, queryClient);
    else await readEverythingAgain(queryClient);
    if (renewalsAsked() !== before) return { renewed: false };
    return { renewed: true, outcome };
  })().finally(() => {
    asking = null;
  });
  return asking;
}
