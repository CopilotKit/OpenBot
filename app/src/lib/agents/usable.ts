import { type QueryClient, useQuery } from "@tanstack/react-query";
import {
  type AgentProfile,
  agentListQueryOptions,
  botsByIdQueryOptions,
} from "./queries";

/**
 * THE ONE ANSWER TO "MAY THIS PERSON READ THIS BOT BY ID?": only a Bot they can see, the Bots of
 * their own Bot list (shown or hidden). A group or a shared conversation holds Bots other people
 * brought in: a colleague's General Assistant, a private Bot somebody else owns. The server refuses
 * every read of those by id (404 BOT_NOT_FOUND), so a screen in such a conversation draws them from
 * what the conversation itself says of them (its read names and draws every Bot in it,
 * group-known-bots.tsx) and never asks for their state, their main chat or their settings.
 *
 * FOUND ON STAGING (1.5, E2E 337): a member opening a group somebody else owned asked for the
 * owner's Bot's state (`/lifecycle`), twice, and its main chat, and the page threw "Couldn't find
 * that Bot." Every Bot read a conversation screen makes by id goes through this first.
 *
 * False while it is still unknown: nothing is read by id until it is known.
 */
export function isUsableBot(
  bots: readonly Pick<AgentProfile, "id">[] | undefined,
  botId: string | null | undefined,
): boolean {
  return (
    typeof botId === "string" &&
    bots !== undefined &&
    bots.some((bot) => bot.id === botId)
  );
}

/**
 * {@link isUsableBot}, for a component. The person's shown Bots are already held by every screen;
 * a Bot not among them (one they hid) is looked up in the one read that answers for any ids without
 * refusing (readBots: a Bot they can't see is simply not in its answer).
 */
export function useUsableBot(botId: string | null | undefined): boolean {
  const { data: shown } = useQuery(agentListQueryOptions());
  const inShown = isUsableBot(shown, botId);
  const { data: named } = useQuery({
    ...botsByIdQueryOptions(botId ? [botId] : []),
    enabled: Boolean(botId) && shown !== undefined && !inShown,
  });
  return inShown || isUsableBot(named, botId);
}

/**
 * {@link useUsableBot}, outside a component: the shown Bots this page holds, else the same read by
 * ids. A read that fails says no: nothing is read by id on a guess.
 */
export async function usableBotRead(
  queryClient: QueryClient,
  botId: string | null | undefined,
): Promise<boolean> {
  if (typeof botId !== "string") return false;
  if (
    isUsableBot(
      queryClient.getQueryData(agentListQueryOptions().queryKey),
      botId,
    )
  )
    return true;
  try {
    return isUsableBot(
      await queryClient.fetchQuery(botsByIdQueryOptions([botId])),
      botId,
    );
  } catch {
    return false;
  }
}
