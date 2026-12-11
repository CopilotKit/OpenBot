import type { QueryClient } from "@tanstack/react-query";
import { renewalsAsked, takePendingWrite } from "./renewal";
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
 * the write is kept for the next try). Otherwise the kept write's outcome, sent once, or null when
 * no write was kept and the page was only read again.
 */
export type AskedAgain =
  | { renewed: false }
  | { renewed: true; outcome: ReplayOutcome | null };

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
