/**
 * A screen's read of OpenBot, from what the phone holds (./query-client.ts): read when the screen first shows it, and
 * again only when something says it changed (an event on the socket, the person's own change, a pull), never on a
 * timer. Screens that show the same key share one copy and one read.
 *
 * `pending` is true while it reads, including a read an event started: give a pull's spinner `usePull` (./use-pull.ts),
 * which spins only for the person's own pull. `error` is the last read's failure in the server's words, until a read
 * succeeds; what was read before stays meanwhile. `refresh` reads again now, and never throws.
 * `updatedAt` changes with each answer, read or kept by the screen, even one that says what the
 * last did.
 */
import {
  type QueryFunctionContext,
  type QueryKey,
  useQuery,
} from "@tanstack/react-query";
import { useCallback } from "react";

export type Load<T> = {
  queryKey: QueryKey;
  /** The read; given the query's own context (its signal, its key, the query client) where it needs them. */
  queryFn: (context: QueryFunctionContext) => Promise<T>;
  /** How long an answer is shown as it is when a screen opens on it; ./query-client.ts says the usual. */
  staleTime?: number;
};

export function useLoad<T>(load: Load<T>, enabled = true) {
  const query = useQuery({
    queryKey: load.queryKey,
    queryFn: load.queryFn,
    ...(load.staleTime !== undefined ? { staleTime: load.staleTime } : {}),
    enabled,
  });
  const { refetch } = query;
  const refresh = useCallback(async () => {
    await refetch();
  }, [refetch]);
  return {
    // Turned off, a screen shows nothing of it, as when nobody is signed in.
    data: enabled ? query.data : undefined,
    error:
      enabled && query.error
        ? query.error instanceof Error
          ? query.error.message
          : "Could not load this screen."
        : undefined,
    pending: query.isFetching,
    updatedAt: query.dataUpdatedAt,
    refresh,
  };
}
