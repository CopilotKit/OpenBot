import {
  type QueryClient,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import { getBotDelegation } from "@/lib/api/generated/agents/agents";
import type {
  BotDelegation,
  ListBotAgentsScope,
} from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";
import { redesignQueryOptions, useRedesign } from "@/lib/deployment/queries";
import type { ModelTaking } from "@/lib/models/connections";

/** How a Bot works, and the agents it may use, the first being its default. */
export type Delegation = BotDelegation;

/**
 * Whether Bots may hand work to agents, which starts task threads, in today's design.
 * Off there: OpenBot runs every Bot as one that does the work itself, whatever it is set to. So the
 * app reads every Bot that way too (`workingMode`), and the model picker says what a Bot that does
 * the work itself says. Task cards and threads already made still read as before.
 *
 * In the new design they are on, through its own switch (`useRedesign`): the server runs a Bot set
 * to hand work out as one that does, wherever it offers the new design.
 */
export const TASK_THREADS_OFFERED: boolean = false;

/**
 * How a Bot works, as OpenBot runs it: what it is set to while task threads are offered, otherwise
 * doing the work itself. Every screen reads a Bot's mode through this.
 */
export function workingMode(
  delegation: Pick<Delegation, "mode">,
  offered: boolean = TASK_THREADS_OFFERED,
): Delegation["mode"] {
  return offered ? delegation.mode : "self";
}

/** Whether task threads are offered here: in the new design, else `TASK_THREADS_OFFERED`. */
function useTaskThreadsOffered(): boolean {
  return useRedesign() || TASK_THREADS_OFFERED;
}

export const botAgentKeys = {
  all: ["bot-agents"] as const,
  list: (scope: ListBotAgentsScope = "caller") =>
    ["bot-agents", "list", { scope }] as const,
  detail: (botAgentId: string) => ["bot-agents", "detail", botAgentId] as const,
  delegation: (botId: string) => ["bot-agents", "delegation", botId] as const,
};

export function botDelegationQueryOptions(botId: string) {
  return queryOptions({
    queryKey: botAgentKeys.delegation(botId),
    queryFn: ({ signal }): Promise<Delegation> =>
      getBotDelegation(organizationId(), botId, {
        signal,
        fallback: "Couldn't load how this Bot works.",
      }),
  });
}

/**
 * Whether a person picks the model in a conversation with this Bot.
 *
 * Only a Bot on OpenBot's own model takes a pick, and not one that hands work out (while that is
 * offered at all: the new design, else `TASK_THREADS_OFFERED`). Hidden while the answer is on its
 * way, so such a Bot never shows the picker for a moment; shown if the answer could not be read.
 */
export function useBotTakesModelChoice(
  bot: { id: string; runsOnOpenBotModel: boolean } | undefined,
): boolean {
  return useBotModelTaking(bot) === "pick";
}

/**
 * How a conversation with this Bot takes its model, for a message box's model control
 * (lib/models/model-control.ts `modelControlFor`):
 *
 * - `pick`: on OpenBot's model, doing the work itself: the person picks, and the pick is saved.
 * - `handsOut`: on OpenBot's model, handing work to agents (the new design, where the server turns
 *   that on for a built-in Bot nobody set, the General Assistant among them): it answers on its own
 *   default model, and a pick is not used (bot-agents/runners.ts, the server's).
 * - `own`: connected from outside OpenBot, on a model of its own.
 * - `pending`: the Bot, or how it works, is still on its way.
 *
 * `null` is a Bot not chosen yet, picked when the message is sent (Home, a new conversation with
 * nobody in To:): it takes the pick, which is saved or not once the Bot is known (`usePickedBotModel`).
 * A Bot whose answer could not be read takes the pick.
 */
export type BotModelTaking = ModelTaking;

export function useBotModelTaking(
  bot: { id: string; runsOnOpenBotModel: boolean } | null | undefined,
): BotModelTaking {
  const onOpenBotModel = bot?.runsOnOpenBotModel === true;
  const offered = useTaskThreadsOffered();
  const delegation = useQuery({
    ...botDelegationQueryOptions(bot?.id ?? ""),
    enabled: onOpenBotModel,
  });
  if (bot === null) return "pick";
  if (bot === undefined) return "pending";
  if (!onOpenBotModel) return "own";
  if (delegation.isError) return "pick";
  if (!delegation.isSuccess) return "pending";
  return workingMode(delegation.data, offered) === "orchestrate"
    ? "handsOut"
    : "pick";
}

/**
 * Whether a conversation with this Bot takes no model pick: the rule of `useBotTakesModelChoice`,
 * asked once. The home composer's pick is made before OpenBot has picked the Bot, so it is asked when
 * the Bot is known, just before its conversation is made.
 */
export async function takesNoModelChoice(
  queryClient: QueryClient,
  bot: { id: string; runsOnOpenBotModel: boolean },
): Promise<boolean> {
  if (!bot.runsOnOpenBotModel) return true;
  try {
    const delegation = await queryClient.fetchQuery(
      botDelegationQueryOptions(bot.id),
    );
    // Offered in the new design, as `useTaskThreadsOffered` reads it; its answer unread is today's.
    const offered =
      TASK_THREADS_OFFERED ||
      (await queryClient.fetchQuery(redesignQueryOptions()).catch(() => false));
    return workingMode(delegation, offered) === "orchestrate";
  } catch {
    // As the hook reads it: a Bot whose answer could not be read takes the pick.
    return false;
  }
}
