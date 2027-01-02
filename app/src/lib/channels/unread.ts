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

/** A count as a pill says it: 99+ past 99. */
export function countSaid(count: number): string {
  return count > 99 ? "99+" : String(count);
}

type ChannelCache = { pages: ChannelPage[] };

/**
 * Every cached list a conversation's row can be in: Chats, each Bot's, each search, and the new
 * design's lists of subthreads, where a subthread may be the only row of it this tab holds.
 */
function listsOf(queryClient: QueryClient): ChannelCache[] {
  const cache = queryClient.getQueryCache();
  const lists: ChannelCache[] = [];
  const roster = queryClient.getQueryData<ChannelCache>(channelKeys.list());
  if (roster) lists.push(roster);
  for (const key of [
    channelKeys.byBots(),
    channelKeys.searches(),
    channelKeys.subthreadLists(),
  ])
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
 * that does not ask for shared ones), nor for one the person archived, which the server counts as
 * nothing unread: archived, here or in another tab, it leaves its Bots' counts in the same tick, and
 * brought back, it returns to them.
 */
function countedUnread(row: ChannelSummary | undefined): boolean {
  return (
    row !== undefined &&
    row.shared !== true &&
    !row.archivedAt &&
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
  noteMarkChange(queryClient, channelId, before);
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
 * A conversation carried on with another Bot (`carriedOn`), given its unread before (`rowUnread`):
 * unread, or not held here to say, its count belongs to another Bot now, the one it left taking it
 * and the new one gaining it. The Bots' counts are read again, where they are drawn now
 * (`refetchType: "active"`); one not drawn is read when it next is.
 */
export function noteBotsChanged(
  queryClient: QueryClient,
  before: RowUnread,
): void {
  if (before !== null && !before.unread) return;
  void queryClient.invalidateQueries({
    queryKey: botAttentionQueryOptions().queryKey,
    refetchType: "active",
  });
}

/**
 * A Bot's mark as the server serves it (`BotAttention.mark`), without the conversations in `seen`:
 * an unread mark stands for the conversations named in `unreadIn`, so once every one of them is read
 * or on screen the mark goes, in the same tick, as the rows' bold does. A request's mark is the
 * server's alone. Null from a server that serves no mark: the caller keeps its own older rule.
 */
export function markShown(
  bot: Pick<BotAttention, "mark" | "unreadIn">,
  seen: (channelId: string) => boolean = () => false,
): "needs_input" | "unread" | "none" | null {
  if (bot.mark === undefined) return null;
  if (bot.mark !== "unread") return bot.mark;
  const left = (bot.unreadIn ?? []).filter((id) => !seen(id));
  return left.length > 0 || bot.unreadIn === undefined ? "unread" : "none";
}

/**
 * A conversation's row changed: read now, it leaves every Bot's `unreadIn`, so a mark it stood for
 * goes at once; unread now, the server says whether it earns a mark (only a conversation the person
 * directs does), so the marks are read again.
 */
function noteMarkChange(
  queryClient: QueryClient,
  channelId: string,
  before: RowUnread,
): void {
  const row = cachedRow(queryClient, channelId);
  if (!row) return;
  const unread = unseenFromBot(unreadFactsOf(row));
  const body = queryClient.getQueryData<AttentionBody>(
    botLifecycleKeys.attention,
  );
  // Only a server that serves marks names `unreadIn`.
  if (!body?.bots.some((bot) => bot.unreadIn !== undefined)) return;
  if (unread) {
    // Newly unread only: a row that stays unread was asked about when it turned.
    if (
      before?.unread === false &&
      !body.bots.some((bot) => bot.unreadIn?.includes(channelId))
    )
      void queryClient.invalidateQueries({
        queryKey: botLifecycleKeys.attention,
      });
    return;
  }
  if (!body.bots.some((bot) => bot.unreadIn?.includes(channelId))) return;
  queryClient.setQueryData<AttentionBody>(botLifecycleKeys.attention, {
    ...body,
    bots: body.bots.map((bot) => {
      if (!bot.unreadIn?.includes(channelId)) return bot;
      const unreadIn = bot.unreadIn.filter((id) => id !== channelId);
      return {
        ...bot,
        unreadIn,
        ...(bot.mark === "unread" && unreadIn.length === 0
          ? { mark: "none" as const, markSince: null }
          : {}),
      };
    }),
  });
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
  // The conversations on screen, for the marks (`markShown`): one string, so it only changes with them.
  const viewing = useSyncExternalStore(watchConversationView, () =>
    conversationViewNow().conversationIds.join("\n"),
  );
  return useMemo(() => {
    if (!bots) return bots;
    const seen = onScreen === "" ? [] : onScreen.split("\n");
    const inView = new Set(viewing === "" ? [] : viewing.split("\n"));
    if (seen.length === 0 && inView.size === 0) return bots;
    return bots.map((bot) => {
      const shown = seen.filter((botId) => botId === bot.botId).length;
      const mark = markShown(bot, (id) => inView.has(id));
      const unread =
        shown > 0 ? { unread: Math.max(0, bot.unread - shown) } : {};
      const marked =
        mark !== null && mark !== bot.mark ? { mark, markSince: null } : {};
      return shown > 0 || "mark" in marked
        ? { ...bot, ...unread, ...marked }
        : bot;
    });
  }, [bots, onScreen, viewing]);
}
