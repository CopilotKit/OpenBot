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
import type { ModelTaking } from "@/lib/models/connections";

/** How a Bot works, and the agents it may use, the first being its default. */
export type Delegation = BotDelegation;

/**
 * Whether Bots may hand work to agents, which starts task threads: on, as the server runs them by
 * default on every deployment, in the new design and today's alike. So the app reads a Bot as it is
 * set (`workingMode`). An admin can turn task threads off on the server (`OPENBOT_TASK_THREADS=off`);
 * the app is not told, so there a connected Bot set to hand work out still offers the model pick,
 * which the server leaves unused while that Bot does the work itself.
 */
export const TASK_THREADS_OFFERED: boolean = true;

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
 * Whether a person picks the model in a conversation with this Bot: see `useBotModelTaking`. Hidden
 * while the answer is on its way, so the picker never shows for a moment and goes.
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
 * - `pick`: OpenBot answers the Bot's turns in the conversation, so the person picks and the pick is
 *   saved. A Bot on OpenBot's own model, whether it does the work itself or hands it out: the pick
 *   sets the model of the conversation the person talks in, the Bot's main chat included, and the
 *   agents it hands work to keep their own (the server's bot-agents/run-model.ts), as Claude Code's
 *   /model sets the main conversation's model and a subagent with a model of its own keeps it
 *   (code.claude.com/docs/en/model-config and /sub-agents, read 1 Jan 2027). And a Bot connected from
 *   outside OpenBot that hands work out, while that is offered: OpenBot answers its own turn there,
 *   on the pick, as it does a built-in Bot's.
 * - `own`: connected from outside OpenBot and doing the work itself: it picks its own model.
 * - `pending`: the Bot, or how a connected one works, is still on its way.
 *
 * FOUND IN 1.5 (1 Jan 2027): a Bot that hands work out said Auto, held on, with nothing to pick, in
 * every main chat, because the server answered the orchestrator's own turn on its own model and
 * dropped the pick. The server now uses the pick there, so the box offers it.
 *
 * `null` is a Bot not chosen yet, picked when the message is sent (Home, a new conversation with
 * nobody in To:): it takes the pick, which is saved or not once the Bot is known (`usePickedBotModel`).
 * A connected Bot whose answer could not be read picks its own, as it does the work itself by default.
 */
export type BotModelTaking = ModelTaking;

export function useBotModelTaking(
  bot: { id: string; runsOnOpenBotModel: boolean } | null | undefined,
): BotModelTaking {
  const connected =
    bot !== null && bot !== undefined && !bot.runsOnOpenBotModel;
  const offered = TASK_THREADS_OFFERED;
  const delegation = useQuery({
    ...botDelegationQueryOptions(bot?.id ?? ""),
    enabled: connected && offered,
  });
  if (bot === null) return "pick";
  if (bot === undefined) return "pending";
  if (!connected) return "pick";
  if (!offered || delegation.isError) return "own";
  if (!delegation.isSuccess) return "pending";
  return workingMode(delegation.data, offered) === "orchestrate"
    ? "pick"
    : "own";
}

/**
 * Whether a conversation with this Bot takes no model pick: the rule of `useBotModelTaking`, asked
 * once. The home composer's pick is made before OpenBot has picked the Bot, so it is asked when the
 * Bot is known, just before its conversation is made.
 */
export async function takesNoModelChoice(
  queryClient: QueryClient,
  bot: { id: string; runsOnOpenBotModel: boolean },
): Promise<boolean> {
  if (bot.runsOnOpenBotModel) return false;
  try {
    const offered = TASK_THREADS_OFFERED;
    if (!offered) return true;
    const delegation = await queryClient.fetchQuery(
      botDelegationQueryOptions(bot.id),
    );
    return workingMode(delegation, offered) !== "orchestrate";
  } catch {
    // As the hook reads it: a connected Bot whose answer could not be read picks its own.
    return true;
  }
}
