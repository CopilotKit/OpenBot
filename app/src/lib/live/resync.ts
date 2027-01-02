import { equalJitter } from "@openbot/shared/retry-wait";
import {
  partialMatchKey,
  type Query,
  type QueryClient,
  type RefetchOptions,
} from "@tanstack/react-query";
import { channelKeys } from "@/lib/channels/queries";
import { refreshRoster } from "@/lib/channels/roster-head";
import { ROW_LISTS } from "@/lib/channels/row-lists";
import { taskKeys } from "@/lib/tasks/queries";
import { missedHintKinds, readsFor } from "./apply-hints";
import { fedBy, tellHint } from "./hinted";

/*
 * WHAT THE SOCKET KEEPS CURRENT IS READ AGAIN, ONCE, AFTER IT COMES BACK.
 *
 * Every list and read the conversation events socket keeps current (a row's driver, archive, name or
 * deletion; a new line; a task's card; each kind a `dataChanged` hint names) goes stale by whatever was
 * said while the socket was down. The server replays nothing (api/asyncapi.yaml: "Nothing is replayed:
 * on opening the socket, and again on a resync message, a client reads its conversations afresh over
 * REST, and whatever else it shows"), and no frame carries a sequence a client could resume from.
 *
 * FOUND IN REVIEW (1 Jan 2027): a reconnect read again the roster, the Bots' lists, the lists of
 * subthreads, each conversation read by its id and the hint-fed reads, a list kept by hand. The
 * searches (the request dock's list of what waits on the person among them) and the task cards were
 * not on it, so a take over or an archive missed while the socket was down stayed wrong there until a
 * reload.
 *
 * As the leaders do (read 1 Jan 2027):
 * - Socket.IO ("Connection state recovery", updated 5 Nov 2026): missed events come back only where the
 *   server keeps a session and an offset to resume from; otherwise "you will still need to handle the
 *   case where the states of the client and the server must be synchronized".
 * - TanStack Query ("Important defaults"; `QueryClient.invalidateQueries`): a stale query is read
 *   again when the network reconnects; invalidating reads again only what is on screen (`refetchType`
 *   "active") and marks the rest stale, read when next shown; `cancelRefetch: false` keeps a read under
 *   way rather than starting it over.
 * - TkDodo, "Using WebSockets with React Query" (6 Jun 2021): what the socket feeds is kept with a high
 *   `staleTime` and invalidated on the socket's word, so the socket's silence must be answered by an
 *   invalidation too.
 * - Linear's sync engine catches a client up from its last sync id (per a reverse-engineering study;
 *   Linear's own "Rebuilding the delta sync read path" says only that a client coming back online
 *   catches up). That needs the server to keep a cursor; here it keeps none.
 *
 * So, in one place: every query the socket's handler patches or invalidates is marked stale, by the
 * same keys the handler uses (`ROW_LISTS`, each read by its id, the shared transcripts, the task reads,
 * and `readsFor` of every hint kind), never a list of its own. Only what is on screen is read, in the
 * background lane (`RESYNC_READ`), once per reconnect, a random moment after it (`resyncDelayMs`), since
 * a deploy brings every tab back at once.
 */

/** Marks a read asked for by a resync: it goes out after what the screen asks for itself. */
export const RESYNC_READ = { readLane: "later" } as const;

/**
 * The longest a socket that came back waits, at random, before it reads again what it keeps current:
 * a reconnect, or the server's word that it may have missed something (`resync`), which every open tab
 * hears at once. Drawn between half of it and all of it (`equalJitter`), so those reads are spread
 * over a second and a half and none goes out the moment the socket opens.
 */
export const RESYNC_SPREAD_MS = 3_000;

/** A random moment before a resync's reads, within {@link RESYNC_SPREAD_MS}. */
export function resyncDelayMs(random: number = Math.random()): number {
  return equalJitter(RESYNC_SPREAD_MS, random);
}

/** The roster itself, whose first page alone is read again (`refreshRoster`), never every page held. */
const ROSTER = channelKeys.list();

/** Every read the conversation events socket keeps current, by the keys its handler patches. */
export function keptBySocket(query: Pick<Query, "queryKey" | "meta">): boolean {
  const key = query.queryKey;
  if (partialMatchKey(key, ROSTER) && key.length === ROSTER.length)
    return false;
  if (ROW_LISTS.some((list) => partialMatchKey(key, list))) return true;
  if (partialMatchKey(key, channelKeys.details())) return true;
  // A shared conversation's transcript, read again on each of its turn frames.
  if (key[0] === "groups") return true;
  // A task's card and the task lists (lib/tasks/live.ts).
  if (partialMatchKey(key, taskKeys.all)) return true;
  const kinds = missedHintKinds();
  if (fedBy(query.meta).some((kind) => kinds.includes(kind))) return true;
  return kinds.some((kind) =>
    readsFor(kind).some(
      (reads) =>
        partialMatchKey(key, reads.queryKey) &&
        (reads.predicate === undefined || reads.predicate(query)),
    ),
  );
}

/**
 * Read again what the socket keeps current, since anything said while it was down was never heard.
 * What is on screen is read once, in the background lane, a read already under way kept; the rest is
 * marked stale and read when it is next shown. The roster reads its first page alone, settling the
 * rows it said were busy. Whatever listens for hints is told every kind was missed.
 */
export function resync(queryClient: QueryClient): Promise<unknown> {
  // The read's lane rides with the fetch it asks for (`fetchMeta`), as a next page's `fetchMore` does.
  const options = {
    cancelRefetch: false,
    meta: RESYNC_READ,
  } as RefetchOptions;
  const read = Promise.all([
    refreshRoster(queryClient, { settleBusy: true }),
    queryClient.invalidateQueries(
      { predicate: keptBySocket, refetchType: "active" },
      options,
    ),
  ]);
  tellHint({ changed: missedHintKinds() });
  return read;
}
