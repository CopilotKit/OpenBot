import type { QueryClient } from "@tanstack/react-query";
import { serverRunsHere } from "@/lib/copilot/carried-turn";
import { channelQueryOptions } from "./queries";
import {
  applyToBotLists,
  applyToRoster,
  type ChannelActivityEvent,
} from "./use-channel-events";

/**
 * Read a conversation's work from the server again, rather than wait on the socket's word that it
 * changed: the conversation's own read, and, when the server runs nothing there any more, its rows in
 * the lists too.
 *
 * WHY. While the server carries a person's turn (or runs a routine) in a conversation, its work lists
 * it, and the conversation reads as working until the socket says the work is over. That word can be
 * lost: a socket that stopped carrying anything without closing, or a read of the conversation that
 * left before the word and landed after it, putting the old work back. Nothing asked again, so the
 * conversation said the Bot was working for good, its answer folded into its steps, and what the
 * person typed meanwhile never sent (Sofía on OpenBot Cloud, 2026-12-11). The server's record is what
 * the page settles on, as Claude Code ends a turn whose stream dropped and the Vercel AI SDK reads a
 * chat back once it reconnects.
 *
 * The rows are told as the server tells them when it lets go of a turn: not working, with the work it
 * has now. A turn this tab is running itself keeps its row working (`withOwnTurnHeld`).
 */
export async function readWorkAgain(
  queryClient: QueryClient,
  channelId: string,
): Promise<void> {
  const fresh = await queryClient
    .fetchQuery({ ...channelQueryOptions(channelId), staleTime: 0 })
    .catch(() => undefined);
  // Not answered: nothing is known, and nothing changes.
  if (!fresh || serverRunsHere(fresh.work)) return;
  const over: ChannelActivityEvent = {
    channelId,
    lastMessage: null,
    lastMessageAt: null,
    lastMessageAgentId: null,
    busy: false,
    work: fresh.work ?? [],
  };
  applyToRoster(queryClient, over);
  applyToBotLists(queryClient, over);
}
