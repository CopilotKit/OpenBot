import { queryOptions } from "@tanstack/react-query";
import { listConversations } from "@/lib/api/generated/conversations/conversations";
import { organizationId } from "@/lib/api/request";
import { type ChannelSummary, channelSummaryOf } from "@/lib/channels/queries";

/**
 * A Bot's main chat and its subthreads, read from the server (S1's conversations API).
 *
 * The main chat itself is an ordinary conversation, read by `channelQueryOptions` like any other; only
 * opening it (`openMainConversation`) and the list of its subthreads are new.
 */

export const mainChatKeys = {
  all: ["main-chat"] as const,
  /** Every Bot's main chat id, as opened, to forget them together. */
  mains: () => ["main-chat", "main"] as const,
  /** The person's main chat with one Bot: its conversation id. */
  main: (botId: string) => ["main-chat", "main", botId] as const,
  /** Every main chat's subthreads, to refetch them together. */
  subthreadLists: () => ["main-chat", "subthreads"] as const,
  /** The subthreads started from one main chat. */
  subthreads: (mainId: string) => ["main-chat", "subthreads", mainId] as const,
};

/** How many subthreads one read brings. The handoff's thread list shows a Bot's recent ones. */
export const SUBTHREAD_PAGE = 50;

/**
 * The subthreads started from a main chat, newest first: the ones the person started and the ones
 * the Bot started for work it handed out. They are hidden from the conversation list, so this is the
 * only place they are read. Read again when the tab is looked at again, and after a subthread is made
 * or its driver changes (`mutations.ts`).
 */
export function subthreadsQueryOptions(mainId: string) {
  return queryOptions({
    queryKey: mainChatKeys.subthreads(mainId),
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    queryFn: async ({ signal }): Promise<ChannelSummary[]> =>
      (
        await listConversations(
          organizationId(),
          { subthreadsOf: mainId, limit: SUBTHREAD_PAGE },
          { signal, fallback: "Couldn't load this chat's subthreads." },
        )
      ).conversations.map(channelSummaryOf),
  });
}
