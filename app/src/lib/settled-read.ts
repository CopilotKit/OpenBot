import type { QueryStatus } from "@tanstack/react-query";

/**
 * THE ONE WAY A GATE READS A QUERY: whether its read has settled, and whether it failed. Every gate,
 * guard and "ready" helper that waits on a read before it draws, goes somewhere or reads something
 * else reads it here, never from `isPending` or `status` (app/tests/gate-reads-settled.test.ts).
 *
 * WHY. TanStack Query's `status` says whether there is data, not whether the read is done: a read
 * with nothing to show goes back to `pending` each time it is asked again, its error cleared, for as
 * long as the new request is on its way (query-core `fetchState`; "a query can be in `pending` state
 * without actually fetching data", and `isFetched` "will be true if the query has been fetched", in
 * its guide and `useQuery` reference). So a gate on `!isPending` closed again whenever a failed read
 * was asked again, took down what it had drawn, and what it drew next asked the failed read again as
 * it mounted. SEEN ON THE 1.5 TIP: with the coordinator's state failing, the Routines list never drew
 * and the page asked the server again about every 10 ms.
 *
 * Settled once answered or failed, and settled from then on: asking again (a retry, a refresh, a
 * reconnect) never closes a gate that opened. A read that failed stays failed while it is asked
 * again, until it is answered. When a failed read is asked again at all is the query client's one
 * rule (query-client.ts `retryOnMount`, `retry`), never a gate's: a gate never asks for a read
 * because it is not ready.
 *
 * FOR A GATE, NOT A PAGE'S PLACEHOLDER. A gate decides from the data, with a default for a read that
 * failed. A page that draws its placeholder until a read is in, and its failure from `.error`, keeps
 * `isPending`: while a failed read is asked again TanStack clears `error`, so on `readSettled` that
 * page would draw neither for the moment. A gate that tells failure apart reads `readFailed`, never
 * `.error`, for the same reason.
 */
export type GateRead = {
  status: QueryStatus;
  /** Answered or failed at least once (TanStack Query counts both). */
  isFetched: boolean;
  data?: unknown;
};

/** The read is in: answered, or failed, now or before this request. */
export function readSettled(read: GateRead): boolean {
  return read.status !== "pending" || read.isFetched;
}

/**
 * The read failed and nothing is there to show: settled with no answer. It stays so while the read
 * is asked again, until an answer comes.
 */
export function readFailed(read: GateRead): boolean {
  return (
    readSettled(read) && read.status !== "success" && read.data === undefined
  );
}
