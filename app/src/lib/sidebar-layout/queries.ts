import { queryOptions } from "@tanstack/react-query";
import type { BotOrder } from "@/lib/api/generated/model";
import { getBotOrder } from "@/lib/api/generated/personal-order/personal-order";
import { organizationId } from "@/lib/api/request";

/**
 * ONE PERSON'S BOT ORDER: their Bots and groups, top to bottom, as the server keeps it for them
 * (getBotOrder). Theirs alone, the same on every device. Read only where getDeployment says
 * `personalOrder` (`usePersonalOrder`); elsewhere the rail keeps today's order (`orderBots`).
 */
export const botOrderKeys = {
  all: ["bot-order"] as const,
  mine: () => ["bot-order", "mine"] as const,
};

export function botOrderQueryOptions(enabled = true) {
  return queryOptions({
    queryKey: botOrderKeys.mine(),
    enabled,
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    queryFn: async ({ signal }): Promise<BotOrder> =>
      getBotOrder(organizationId(), {
        signal,
        fallback: "Couldn't load the order of your Bots.",
      }),
  });
}
