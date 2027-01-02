import { wayBack } from "@openbot/shared/way-back";
import { useQuery } from "@tanstack/react-query";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";

/** Where Back goes when none of a conversation's Bots is the reader's: Home, where its list is. */
export const BACK_HOME = { label: "Back to Home", to: "/" } as const;

/**
 * WHERE A CONVERSATION'S BACK GOES FOR THIS READER (the one rule, shared/way-back.ts), with the Bot
 * it names read from their own Bot list: the Bot it was started with for whoever started it, else the
 * first of its Bots they can use, else Home (`came-from`). Undefined while their Bots are read, so
 * no Back names a Bot on a guess. The group head and the group's options both read it, so they never
 * disagree.
 */
export function useWayBack(
  agentIds: readonly string[] | undefined,
): { kind: "bot"; bot: AgentProfile } | { kind: "came-from" } | undefined {
  const bots = useQuery(agentListQueryOptions()).data;
  if (agentIds === undefined) return undefined;
  const back = wayBack(
    agentIds,
    bots?.map((bot) => bot.id),
  );
  if (back.kind === "reading") return undefined;
  if (back.kind === "came-from") return back;
  const bot = bots?.find((one) => one.id === back.botId);
  return bot ? { kind: "bot", bot } : { kind: "came-from" };
}
