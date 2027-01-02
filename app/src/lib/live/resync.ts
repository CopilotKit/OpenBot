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
import { everyGroupMissedMembers } from "@/lib/groups";
import { isTaskCard, isTaskList, listFeedsCards } from "@/lib/tasks/live";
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
 *
 * FOUND IN REVIEW (1 Jan 2027): the socket's first opening is a window too. A read answered before the
 * socket was live, or under way as it opened, may hold what changed before it and was never told. The
 * first opening reads again, the same way, only what was asked before the socket was live
 * (`askedBefore`), and of that only the conversations and their lists (`FIRST_OPENING`), as it always
 * has: on a cold load every list the socket keeps current was read moments before, and reading them
 * all again cost more reads than a whole load is allowed. The rest of that window (the request dock's
 * lists, the task lists and cards, the hint-fed reads) closes by opening the socket before the page's
 * first reads (lib/channels/early-socket.ts): the sign-in gate notes reads from the socket's opening on,
 * and lets the page's reads go once it is live, so on a load none is asked before and the first opening
 * reads nothing again. Where it wasn't live in time, this reads again what was asked before, as here.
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
  if (isRoster(query)) return false;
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

/*
 * WHEN EACH READ WAS ASKED, AGAINST WHEN THE SOCKET WAS LIVE.
 *
 * A read's answer holds what the server knew as it answered, and the socket tells only what changes
 * after it is live (its `open`: this socket has no ready message). So a read asked before the socket
 * was live may hold a picture older than the first thing the socket tells, with what changed between
 * never told at all; a read asked after it can't. That is so even for a read answered after the
 * socket opened: it may have been answered from before. TanStack Query keeps only when a read was
 * answered (`dataUpdatedAt`), so when each was asked is noted here, from the cache's own word that a
 * read started (its `fetch` action), counted in order rather than timed.
 */

/** Reads started so far, in every cache watched: the order, never a clock. */
let readsStarted = 0;
/** Where in that order each read's latest whole read started. */
const startedAt = new WeakMap<Query, number>();

/** Each cache noted now, and by how many holders (the sign-in gate's early socket, the screen's). */
const noting = new Map<
  ReturnType<QueryClient["getQueryCache"]>,
  { holders: number; stop: () => void }
>();

/**
 * Notes where in the order each of this cache's reads starts, from now until the returned function is
 * called. A next page's read (`fetchMore`) reads only that page, so it is not noted: the pages held
 * before it are as old as they were. Held by more than one at a time (the socket the gate opens early,
 * then the screen that takes it), each read is still noted once.
 */
export function noteReadStarts(queryClient: QueryClient): () => void {
  const cache = queryClient.getQueryCache();
  const held = noting.get(cache);
  if (held) held.holders += 1;
  else
    noting.set(cache, {
      holders: 1,
      stop: cache.subscribe((event) => {
        if (event.type !== "updated" || event.action.type !== "fetch") return;
        const meta = event.action.meta as { fetchMore?: unknown } | undefined;
        if (meta?.fetchMore !== undefined) return;
        readsStarted += 1;
        startedAt.set(event.query, readsStarted);
      }),
    });
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const now = noting.get(cache);
    if (!now) return;
    now.holders -= 1;
    if (now.holders > 0) return;
    now.stop();
    noting.delete(cache);
  };
}

/** Where in the order of reads started the socket is live now. */
export function liveNow(): number {
  return readsStarted;
}

/**
 * Whether a read the socket keeps current may hold what is older than the socket being live (`live`):
 * its latest whole read started no later than that, or started where it wasn't watched.
 */
function askedBefore(query: Query, live: number): boolean {
  // A read never asked (one waiting to be enabled) holds nothing that could be old.
  const holds =
    query.state.dataUpdatedAt > 0 || query.state.fetchStatus === "fetching";
  return holds && (startedAt.get(query) ?? 0) <= live;
}

/**
 * What the first opening reads again besides the roster's first page: each conversation read by its
 * id, the Bots' lists and the lists of subthreads. Nothing more.
 */
const FIRST_OPENING = [
  channelKeys.details(),
  channelKeys.byBots(),
  channelKeys.subthreadLists(),
];

function readOnFirstOpening(query: Pick<Query, "queryKey">): boolean {
  return FIRST_OPENING.some((key) => partialMatchKey(query.queryKey, key));
}

/** The roster itself, or what else the first opening reads again, read before the socket was live. */
function staleSince(live: number) {
  return (query: Query) =>
    (isRoster(query) || readOnFirstOpening(query)) && askedBefore(query, live);
}

function isRoster(query: Pick<Query, "queryKey">): boolean {
  const key = query.queryKey;
  return partialMatchKey(key, ROSTER) && key.length === ROSTER.length;
}

/** Whether anything the first opening reads again was read before the socket was live (`live`). */
export function readBeforeLive(
  queryClient: QueryClient,
  live: number,
): boolean {
  return (
    queryClient.getQueryCache().findAll({ predicate: staleSince(live) })
      .length > 0
  );
}

/**
 * Read again what the socket keeps current and was read before it was live (`live`: `liveNow` as it
 * opened, or as the server said it may have missed something), since what changed before then was
 * never heard. A read asked after is left alone: it already holds what the socket was live for.
 *
 * What is on screen is read once, in the background lane; the rest is marked stale and read when it
 * is next shown. A read still under way, asked before, is read again once it is answered, as its
 * answer may be as old as its asking. The roster reads its first page alone, settling the rows it
 * said were busy. After a reconnect or the server's resync (`missed`), whatever listens for hints is
 * told every kind was missed. On the first opening (not `missed`), only the roster and what
 * `FIRST_OPENING` names are read again.
 *
 * A task's cards are read as a word that some task moved reads them (lib/tasks/live.ts): where the
 * task list is on screen, it is read again and every card is laid from its answer, and the cards are
 * not read one by one; only where no screen reads the list is each card read.
 */
export function resync(
  queryClient: QueryClient,
  live: number,
  { missed }: { missed: boolean },
): Promise<unknown> {
  // The read's lane rides with the fetch it asks for (`fetchMeta`), as a next page's `fetchMore` does.
  const options = {
    cancelRefetch: false,
    meta: RESYNC_READ,
  } as RefetchOptions;
  const cache = queryClient.getQueryCache();
  // Who is in a group may have changed unheard: its read reads its members too (lib/groups.ts).
  if (missed) everyGroupMissedMembers(queryClient);
  const kept = missed ? keptBySocket : readOnFirstOpening;
  const laid = missed && listFeedsCards(queryClient);
  /** Read itself: everything stale but a card the list lays. */
  const readsItself = (query: Query) =>
    kept(query) && !(laid && isTaskCard(query));
  // A card the list lays that may be old: the list is read again for it, however fresh it is itself.
  const cardsOld =
    laid &&
    cache.findAll({
      predicate: (query) => isTaskCard(query) && askedBefore(query, live),
    }).length > 0;
  const due = (query: Query) =>
    readsItself(query) &&
    (askedBefore(query, live) || (cardsOld && isTaskList(query)));
  const reads: Promise<unknown>[] = [];
  const roster = cache.findAll({ predicate: isRoster });
  if (roster.some((query) => askedBefore(query, live)))
    reads.push(refreshRoster(queryClient, { settleBusy: true }));
  reads.push(
    queryClient.invalidateQueries(
      {
        predicate: (query) =>
          due(query) && query.state.fetchStatus !== "fetching",
        refetchType: "active",
      },
      options,
    ),
  );
  const readAfter = (query: Query, readAgain: () => Promise<unknown>) =>
    (query.promise ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => (askedBefore(query, live) ? readAgain() : undefined));
  const again = (predicate: (query: Query) => boolean) => () =>
    queryClient.invalidateQueries(
      { predicate, refetchType: "active" },
      options,
    );
  // Under way, asked before: read again once answered; a card the list lays, by the list, once.
  for (const query of cache.findAll({
    predicate: (query) => readsItself(query) && askedBefore(query, live),
    fetchStatus: "fetching",
  }))
    reads.push(
      readAfter(
        query,
        again((one) => one === query),
      ),
    );
  const cardsUnderWay = laid
    ? cache.findAll({
        predicate: (query) => isTaskCard(query) && askedBefore(query, live),
        fetchStatus: "fetching",
      })
    : [];
  if (cardsUnderWay.length > 0)
    reads.push(
      Promise.all(
        cardsUnderWay.map((query) => readAfter(query, async () => true)),
      ).then((stillOld) =>
        stillOld.some(Boolean) ? again(isTaskList)() : undefined,
      ),
    );
  if (missed) tellHint({ changed: missedHintKinds() });
  return Promise.all(reads);
}

/**
 * Whether a resync brings a read up to date: read again itself, or, for a task's card where the task
 * list lays the cards, laid from the list read again. The guard that every key a socket frame writes is
 * covered asks this.
 */
export function resyncCovers(
  queryClient: QueryClient,
  query: Pick<Query, "queryKey" | "meta">,
): boolean {
  if (isRoster(query)) return true;
  if (!keptBySocket(query)) return false;
  if (isTaskCard(query) && listFeedsCards(queryClient))
    return keptBySocket({ queryKey: taskKeys.list, meta: undefined });
  return true;
}
