import type {
  InfiniteData,
  Query,
  QueryClient,
  QueryKey,
} from "@tanstack/react-query";
import {
  type AgentChannel,
  type ChannelPage,
  type ChannelSummary,
  channelKeys,
} from "./queries";
import { noteBotsChanged, noteUnreadChange, rowUnread } from "./unread";

/*
 * ONE CONVERSATION'S ROW CHANGES THE SAME WAY IN EVERY LIST THAT HOLDS IT.
 *
 * A write made here (archive, pin, rename, delete) and the socket's word of one made in another tab
 * both go through `patchRows`: the roster, each search, each Bot's list in the Bots panel and the new
 * design's lists of subthreads. A list keeps an archived row with its `archivedAt`, and what it draws
 * leaves it out (`use-subthreads.ts`), so bringing it back is a patch too. Only a list that leaves
 * archived ones out and doesn't hold the row any more (read again since) is read again for it.
 *
 * FOUND ON STAGING (build 344, two tabs of one person): a subthread archived in one tab stayed in
 * the other tab's list. The server's word of it is the person's own `pinned` event, which says the
 * pin as it stands; the socket's handler patched the pin, saw nothing change, and left every list
 * as it was.
 */

/** Every place a conversation's row is listed: the roster, its searches and the Bots panel's lists. */
export const ROW_LISTS = [
  channelKeys.list(),
  channelKeys.searches(),
  channelKeys.byBots(),
  channelKeys.subthreadLists(),
] as const;

/**
 * Whether a list's own filter leaves archived conversations out, so the server's next read of it
 * wouldn't hold one: the new design's lists of subthreads, and a Bot's subthreads where the server
 * keeps personal order (`subthreadsInfiniteQueryOptions`, `subthreadListInfiniteQueryOptions`).
 */
export function leavesArchivedOut(queryKey: QueryKey): boolean {
  return (
    queryKey[1] === channelKeys.subthreadLists()[1] ||
    (queryKey[1] === channelKeys.byBots()[1] && queryKey[3] === "subthreads")
  );
}

/** The Bot a list is of, or null for a list of every Bot's conversations. */
function botOfList(queryKey: QueryKey): string | null {
  if (queryKey[1] === channelKeys.byBots()[1])
    return typeof queryKey[2] === "string" ? queryKey[2] : null;
  const filter = queryKey[2] as { botId?: string | null } | undefined;
  return filter?.botId ?? null;
}

/** Reads waiting on a read under way, to read once more when it lands. */
const readAgainAfter = new WeakSet<Query>();

/**
 * Read a query once more when the read under way lands, since that read may have begun before the
 * change being answered.
 *
 * The read under way is let finish rather than cancelled: cancelling and starting again under a
 * stream of events starves it. However many changes arrive while it runs, it is read once more, once.
 */
export function readAgainWhenLanded(
  queryClient: QueryClient,
  query: Query,
): void {
  if (readAgainAfter.has(query)) return;
  readAgainAfter.add(query);
  const cache = queryClient.getQueryCache();
  const stop = cache.subscribe((event) => {
    if (event.query !== query || query.state.fetchStatus === "fetching") return;
    stop();
    readAgainAfter.delete(query);
    void queryClient.invalidateQueries(
      { queryKey: query.queryKey, exact: true },
      { cancelRefetch: false },
    );
  });
}

/**
 * Read a query again: now, or once a read already under way lands. Never cancels that read. One not
 * on screen is only marked stale, and read when it is next drawn.
 */
export function readAgain(queryClient: QueryClient, query: Query): void {
  if (query.state.fetchStatus === "fetching") {
    readAgainWhenLanded(queryClient, query);
    return;
  }
  void queryClient.invalidateQueries(
    { queryKey: query.queryKey, exact: true },
    { cancelRefetch: false },
  );
}

/**
 * One conversation's row changed (or, with `null`, taken away) in every list that holds it, so every
 * screen shows it at once.
 *
 * Brought back from the archive (`archivedAt: null`), a list that leaves archived ones out and no
 * longer holds the row is read again, once: where it goes in it is the server's order. Only a list
 * of every Bot's, or of one of `agentIds` (the conversation's Bots, where known).
 *
 * Carried on with another Bot (`agentIds` in the change), it leaves each list of a Bot it is no
 * longer with, and each list of a Bot it is with now that doesn't hold it is read again for it.
 */
export function patchRows(
  queryClient: QueryClient,
  channelId: string,
  change: Partial<ChannelSummary> | null,
  { agentIds }: { agentIds?: readonly string[] } = {},
): void {
  const broughtBack = change !== null && change.archivedAt === null;
  const bots = change?.agentIds;
  const before = rowUnread(queryClient, channelId);
  for (const queryKey of ROW_LISTS)
    for (const query of queryClient.getQueryCache().findAll({ queryKey })) {
      const data = query.state.data as InfiniteData<ChannelPage> | undefined;
      if (!Array.isArray(data?.pages)) continue;
      const bot = botOfList(query.queryKey);
      const held = data.pages.some((page) =>
        page.channels.some((row) => row.id === channelId),
      );
      if (held) {
        const leaves =
          change === null ||
          (bots !== undefined && bot !== null && !bots.includes(bot));
        queryClient.setQueryData<InfiniteData<ChannelPage>>(query.queryKey, {
          ...data,
          pages: data.pages.map((page) =>
            page.channels.some((row) => row.id === channelId)
              ? {
                  ...page,
                  channels: leaves
                    ? page.channels.filter((row) => row.id !== channelId)
                    : page.channels.map((row) =>
                        row.id === channelId ? { ...row, ...change } : row,
                      ),
                }
              : page,
          ),
        });
        continue;
      }
      if (bots !== undefined && bot !== null && bots.includes(bot)) {
        readAgain(queryClient, query);
        continue;
      }
      if (
        broughtBack &&
        leavesArchivedOut(query.queryKey) &&
        (bot === null || agentIds === undefined || agentIds.includes(bot))
      )
        readAgain(queryClient, query);
    }
  // A deleted unread conversation is one fewer for each of its Bots (`lib/channels/unread.ts`).
  if (before !== null) noteUnreadChange(queryClient, channelId, before);
}

/**
 * A conversation carried on with another Bot, here or in another tab: the Bots, thread and name it
 * has now, on its screen (which starts over on the new Bot and thread), in every list (`patchRows`)
 * and, unread, in the two Bots' unread counts (`noteBotsChanged`).
 */
export function carriedOn(
  queryClient: QueryClient,
  channelId: string,
  now: { agentIds: string[]; threadId: string; name?: string },
): void {
  const change = {
    agentIds: now.agentIds,
    threadId: now.threadId,
    ...(now.name === undefined ? {} : { name: now.name }),
  };
  const before = rowUnread(queryClient, channelId);
  queryClient.setQueryData<AgentChannel>(
    channelKeys.detail(channelId),
    (channel) => channel && { ...channel, ...change },
  );
  patchRows(queryClient, channelId, change);
  // Its unread leaves the Bot it left and joins the new one's count.
  noteBotsChanged(queryClient, before);
}
