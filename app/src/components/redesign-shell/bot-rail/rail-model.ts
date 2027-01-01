import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { asksOf } from "@/components/bot-profile/attention";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import { orderBots } from "@/lib/bots/order";
import { channelListQueryOptions } from "@/lib/channels/queries";
import type { BotAttention } from "@/lib/bot-lifecycle/queries";
import { markShown, useBotAttention } from "@/lib/channels/unread";
import { useListedBot } from "@/lib/chief-of-staff/coordinator";
import { usePersonalOrder } from "@/lib/deployment/queries";
import { botOrderQueryOptions } from "@/lib/sidebar-layout/queries";
import {
  type RailSignal,
  railSignal,
  withUnplaced,
} from "@/lib/sidebar-layout/rail-order";
import type { BotOrder, BotOrderEntry } from "@/lib/sidebar-layout/types";

/**
 * What the Bot rail draws: the person's own order with their groups where OpenBot offers it
 * (`usePersonalOrder`), else today's order (`orderBots`), with no groups and nothing to move. Only
 * Bots the person can see are drawn, each with its name and orb from listBots, and its signal.
 */
export type RailModel = {
  order: BotOrder;
  /** The server's order as cached: a new one after a move is the move drawn. */
  source: BotOrder | undefined;
  /** The person can move Bots and make groups here. */
  arrangeable: boolean;
  profiles: Map<string, AgentProfile>;
  signals: Map<string, RailSignal>;
  nameOf: (botId: string) => string;
};

/**
 * A Bot's signal on the rail: the server's mark (`BotAttention.mark`, one rule for every app: a current
 * request, else unread in a conversation the person directs, else quiet; a request put off for Later,
 * a routine and the Bot's own subthreads add nothing), as `useBotAttention` keeps it in step with what
 * is on screen. A server that serves no mark: what the Bot asks, else its unread.
 */
export function botSignal(bot: BotAttention): RailSignal {
  const mark = markShown(bot);
  if (mark === "needs_input") return "input";
  if (mark === "unread") return "unread";
  if (mark === "none") return "idle";
  return railSignal(asksOf(bot), bot.unread);
}

/** The order without Bots the person can't see (not yet listed, or gone), and no empty group. */
function known(order: BotOrder, profiles: Map<string, AgentProfile>): BotOrder {
  const entries = order.entries.flatMap((entry): BotOrderEntry[] => {
    if (entry.bot) return profiles.has(entry.bot.botId) ? [entry] : [];
    if (!entry.group) return [];
    const bots = entry.group.bots.filter((bot) => profiles.has(bot.botId));
    return bots.length ? [{ ...entry, group: { ...entry.group, bots } }] : [];
  });
  return { entries };
}

export function useRailModel(): RailModel {
  const personal = usePersonalOrder();
  const agents = useQuery(agentListQueryOptions()).data;
  const roster = useInfiniteQuery({
    ...channelListQueryOptions(),
    enabled: !personal,
  }).data;
  const mine = useQuery(botOrderQueryOptions(personal)).data;
  const attention = useBotAttention();
  // The one rule of which Bots a list shows (lib/chief-of-staff/coordinator.ts `useListedBot`).
  // Until it is known which Bot that hides, none is drawn: never one drawn and then taken away.
  const listed = useListedBot();

  return useMemo(() => {
    const shown = listed.ready
      ? (agents ?? []).filter((bot) => listed.shows(bot.id))
      : [];
    const profiles = new Map(shown.map((bot) => [bot.id, bot]));
    // A Bot the list has and the order read doesn't yet (just made, just shared) is drawn at once,
    // where the server's next answer puts it (`withUnplaced`), never left out until then.
    const order: BotOrder =
      personal && mine
        ? known(
            withUnplaced(
              mine,
              shown.map((bot) => ({
                botId: bot.id,
                pinned: bot.pinned === true || bot.assignedToMe === true,
                createdAt: bot.createdAt,
              })),
            ),
            profiles,
          )
        : personal
          ? { entries: [] }
          : {
              entries: orderBots(shown, roster ?? []).map((bot) => ({
                kind: "bot",
                bot: {
                  botId: bot.id,
                  pinned: bot.pinned === true,
                  placed: false,
                },
              })),
            };
    const signals = new Map<string, RailSignal>();
    for (const bot of attention ?? []) signals.set(bot.botId, botSignal(bot));
    return {
      order,
      source: personal ? mine : undefined,
      arrangeable: personal,
      profiles,
      signals,
      nameOf: (botId: string) => profiles.get(botId)?.name ?? "",
    };
  }, [agents, roster, mine, attention, personal, listed]);
}
