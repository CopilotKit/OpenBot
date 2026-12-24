import type { QueryClient } from "@tanstack/react-query";
import { clientRequest } from "@/lib/client";
import { type PendingWrite, pendingWriteBody } from "./renewal";
import { followUpReplayed } from "./replay-follow-ups";

/** What sending again came to, in the words the page says it in. */
export type ReplayOutcome = { done: true } | { done: false; said: string };

const FAILED = "What you were doing didn't finish. Try again.";

/**
 * Send again the write a renewal interrupted, once, exactly as it was sent: the same address,
 * method, body and Idempotency-Key. A write that did land the first time is answered as a repeat,
 * never done twice. The next step its screen promised is then taken with the answer
 * (replay-follow-ups.ts: a new organization is switched to), and everything the page holds is read
 * again, so it shows what the write changed. A refusal comes back in the server's own words.
 */
export async function replayPendingWrite(
  write: PendingWrite,
  queryClient: QueryClient,
): Promise<ReplayOutcome> {
  try {
    const response = await clientRequest(
      write.path,
      {
        method: write.method,
        headers: write.headers,
        ...(write.body === undefined && write.kept === undefined
          ? {}
          : { body: pendingWriteBody(write) }),
      },
      FAILED,
    );
    await followUpReplayed(write, response, queryClient);
    return { done: true };
  } catch (error) {
    return {
      done: false,
      said: error instanceof Error ? error.message : FAILED,
    };
  } finally {
    await readEverythingAgain(queryClient);
  }
}

/**
 * After a sign-in was renewed, everything the page holds is read again: what it read before may
 * have been refused for want of the renewal. The one blanket read in the app, kept here with the
 * replay (tests/narrow-invalidations.test.tsx).
 */
export function readEverythingAgain(queryClient: QueryClient): Promise<void> {
  return queryClient.invalidateQueries();
}
