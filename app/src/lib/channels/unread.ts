import { mentionsUnread, unseen, unseenFromBot } from "@openbot/shared/unread";
import {
  type QueryClient,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import {
  type AttentionBody,
  type BotAttention,
  botAttentionQueryOptions,
  botLifecycleKeys,
} from "@/lib/bot-lifecycle/queries";
import { conversationViewNow, watchConversationView } from "./on-screen";
import { type ChannelPage, type ChannelSummary, channelKeys } from "./queries";

/**
 * UNREAD HAS ONE SOURCE: THE CONVERSATION'S OWN ROW.
 *
 * A conversation is unread when a Bot, or another person in a shared conversation, said something in
 * it after the person last had it open (`hasUnseenActivity`), and never while it is the one on screen
 * (`isUnread`). Every list that shows
 * conversations (Chats, a Bot's own conversations under it in the Bots panel, either search, the
 * skins' lists) asks that of the row it holds, and the mark that opening one sends patches the row
 * in every one of those lists at once (`markChannelReadMutationOptions`), as the socket's news does
 * (`use-channel-events.ts`).
 *
 * What is drawn for a Bot or across all of them (a Bot's row in the Bots panel, the Bots entry's dot)
 * is the server's count of each Bot's unread conversations (`BotAttention.unread`, the roster's rule
 * added up in SQL), kept in step here with those same rows: when a row turns unread or read in the
 * cache, the count of each of its Bots moves with it in the same tick (`noteUnreadChange`), and the
 * conversation on screen is left out of it as it is left out of the rows (`useBotAttention`). So a
 * Bot is bold exactly while one of its conversations is, and opening that conversation from any
 * list clears both together.
 *
 * Before this, a Bot's row was bold for anything waiting on the person from it (a task to review, a
 * check-in's finding, an approval), which opening a conversation does not answer, so its bold could
 * stay after every conversation under it was read; and its unread count was only read again on the
 * server's hints, so a new answer did not bold it. What waits on the person is a count of its own,
 * as on the Bots page and the Bots entry, and goes when it is answered.
 */

/**
 * Whether somebody else has said something this member has not had on screen yet: a Bot, or another
 * person in a shared conversation. The one rule every app keeps (`shared/unread.ts`, which OpenBot
 * Mobile reads from its copy). Your own message, from any device, names neither (the server leaves
 * `lastMessagePersonId` null for it), and reading your own words needs no marker.
 */
export function hasUnseenActivity(
  channel: Pick<
    ChannelSummary,
    | "lastMessageAgentId"
    | "lastMessagePersonId"
    | "lastMessageAt"
    | "lastReadAt"
  >,
): boolean {
  return unseen(unreadFactsOf(channel));
}

/** A row's facts in the shared rule's words: the list calls a Bot an agent. */
function unreadFactsOf(
  channel: Pick<
    ChannelSummary,
    | "lastMessageAgentId"
    | "lastMessagePersonId"
    | "lastMessageAt"
    | "lastReadAt"
    | "unreadMentions"
  >,
) {
  return {
    lastMessageAt: channel.lastMessageAt ?? null,
    lastReadAt: channel.lastReadAt ?? null,
    lastMessageBotId: channel.lastMessageAgentId ?? null,
    lastMessagePersonId: channel.lastMessagePersonId ?? null,
    ...(channel.unreadMentions === undefined
      ? {}
      : { unreadMentions: channel.unreadMentions }),
  };
}

/**
 * The count a conversation's row draws: how many messages @mentioned this member since they last
 * read it (`mentionsUnread`, the rule every app keeps). Any other unread message only makes the row
 * bold. None for the conversation on screen, which is never unread.
 */
export function mentionCount(
  channel: ChannelSummary,
  openChannelId: string | undefined,
): number {
  return channel.id === openChannelId
    ? 0
    : mentionsUnread(unreadFactsOf(channel));
}

/** Unseen activity somewhere you are not looking. The open conversation is never unread. */
export function isUnread(
  channel: ChannelSummary,
  openChannelId: string | undefined,
): boolean {
  return channel.id !== openChannelId && hasUnseenActivity(channel);
}

/**
 * The count a conversation's row draws: how many messages @mentioned the person since they last read
 * it (`mentionsUnread`, the rule every app keeps). None on the open conversation, which is never
 * unread.
 */
export function mentionCount(
  channel: ChannelSummary,
  openChannelId: string | undefined,
): number {
  if (channel.id === openChannelId) return 0;
  return mentionsUnread({
    ...unreadFactsOf(channel),
    unreadMentions: channel.unreadMentions,
  });
}

/** A count as a pill says it: 99+ past 99. */
export function countSaid(count: number): string {
  return count > 99 ? "99+" : String(count);
}

type ChannelCache = { pages: ChannelPage[] };

/** Every cached list a conversation's row can be in: Chats, each Bot's, each search. */
function listsOf(queryClient: QueryClient): ChannelCache[] {
  const cache = queryClient.getQueryCache();
  const lists: ChannelCache[] = [];
  const roster = queryClient.getQueryData<ChannelCache>(channelKeys.list());
  if (roster) lists.push(roster);
  for (const key of [channelKeys.byBots(), channelKeys.searches()])
    for (const query of cache.findAll({ queryKey: key })) {
      const data = query.state.data as ChannelCache | undefined;
      if (data?.pages) lists.push(data);
    }
  return lists;
}

/** A conversation's row as the lists hold it, from whichever holds it first; undefined when none do. */
export function cachedRow(
  queryClient: QueryClient,
  channelId: string,
): ChannelSummary | undefined {
  for (const list of listsOf(queryClient))
    for (const page of list.pages) {
      const row = page.channels.find((channel) => channel.id === channelId);
      if (row) return row;
    }
  return undefined;
}

/**
 * What a row counts toward its Bots' unread: a Bot's message unread, as the server counts it
 * (`unseenFromBot`). Another person's message makes the row bold and adds to no Bot's count. Nothing
 * for a shared conversation, which the server leaves out of the count (no list names it to an app
 * that does not ask for shared ones).
 */
function countedUnread(row: ChannelSummary | undefined): boolean {
  return (
    row !== undefined &&
    row.shared !== true &&
    unseenFromBot(unreadFactsOf(row))
  );
}

/** A row's unread, as its Bots' counts take it: the snapshot `noteUnreadChange` compares. */
export type RowUnread = { unread: boolean; botIds: readonly string[] } | null;

/** The row's unread now, before a change to it, for `noteUnreadChange` to compare after. */
export function rowUnread(
  queryClient: QueryClient,
  channelId: string,
): RowUnread {
  const row = cachedRow(queryClient, channelId);
  return row ? { unread: countedUnread(row), botIds: row.agentIds } : null;
}

/** Move each of these Bots' unread counts by `by`, never below none. */
function stepBotUnread(
  queryClient: QueryClient,
  botIds: readonly string[],
  by: 1 | -1,
): void {
  if (botIds.length === 0) return;
  queryClient.setQueryData<AttentionBody>(botLifecycleKeys.attention, (body) =>
    body
      ? {
          ...body,
          bots: body.bots.map((bot) =>
            botIds.includes(bot.botId)
              ? { ...bot, unread: Math.max(0, bot.unread + by) }
              : bot,
          ),
        }
      : body,
  );
}

/**
 * Keep the Bots' unread counts in step with a change to one conversation's row: given its unread
 * before the change (`rowUnread`), a row that turned unread adds one to each of its Bots, and one
 * that turned read (or was deleted while unread) takes one away. A row no list held before and holds
 * unread now is news the count may not have, so it is read again behind the screen.
 */
export function noteUnreadChange(
  queryClient: QueryClient,
  channelId: string,
  before: RowUnread,
): void {
  const now = rowUnread(queryClient, channelId);
  if (before === null) {
    if (now?.unread)
      void queryClient.invalidateQueries({
        queryKey: botLifecycleKeys.attention,
      });
    return;
  }
  const after = now?.unread ?? false;
  if (before.unread === after) return;
  stepBotUnread(queryClient, now?.botIds ?? before.botIds, after ? 1 : -1);
}

/**
 * Each Bot of a conversation on screen whose row is unread, once per such conversation, as one
 * string so an unchanged answer is the same value: "" when none is.
 */
function onScreenUnreadBots(queryClient: QueryClient): string {
  const bots: string[] = [];
  for (const channelId of conversationViewNow().conversationIds) {
    const row = cachedRow(queryClient, channelId);
    if (row && countedUnread(row)) bots.push(...row.agentIds);
  }
  return bots.join("\n");
}

/**
 * What each Bot has waiting on the person, with its unread as the lists draw it: a conversation on
 * screen is not unread there (`isUnread`), so it is not counted here either. Read by everything that
 * draws a Bot's unread (its row in the Bots panel, the Bots entry's dot, a skin's), so none of them
 * can say otherwise. On screen is what the page tells the server it shows (`on-screen.ts`), so this
 * needs no router: the Bots entry is drawn where there is none.
 */
export function useBotAttention(): BotAttention[] | undefined {
  const queryClient = useQueryClient();
  const bots = useQuery(botAttentionQueryOptions()).data;
  const subscribe = useCallback(
    (changed: () => void) => {
      const stopCache = queryClient.getQueryCache().subscribe(changed);
      const stopView = watchConversationView(changed);
      return () => {
        stopCache();
        stopView();
      };
    },
    [queryClient],
  );
  const onScreen = useSyncExternalStore(subscribe, () =>
    onScreenUnreadBots(queryClient),
  );
  return useMemo(() => {
    if (!bots || onScreen === "") return bots;
    const seen = onScreen.split("\n");
    return bots.map((bot) => {
      const shown = seen.filter((botId) => botId === bot.botId).length;
      return shown > 0
        ? { ...bot, unread: Math.max(0, bot.unread - shown) }
        : bot;
    });
  }, [bots, onScreen]);
}
