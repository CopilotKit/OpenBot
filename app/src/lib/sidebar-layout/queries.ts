import { queryOptions } from "@tanstack/react-query";
import type { BotOrder } from "@/lib/api/generated/model";
import { getBotOrder } from "@/lib/api/generated/personal-order/personal-order";
import { organizationId } from "@/lib/api/request";
import { hinted } from "@/lib/live/hinted";

/**
 * ONE PERSON'S BOT ORDER: their Bots and groups, top to bottom, as the server keeps it for them
 * (getBotOrder). Theirs alone, the same on every device. Read only where getDeployment says
 * `personalOrder` (`usePersonalOrder`); elsewhere the rail keeps today's order (`orderBots`).
 *
 * FED BY THE `bots` HINT, like every list of Bots. The server says `bots` on the person's socket when
 * a Bot they see is made, copied, shared, hidden or pinned, and when their order changes on another
 * device (bot-order/operations.ts on the server says so). Read only on a window's focus and once a
 * minute before, the order missed a Bot made by a Bot tool, in another tab or on the phone until the
 * next of those, and the rail left that Bot out (FOUND in 1.5's end-to-end run, 31 Dec 2026).
 */
export const botOrderKeys = {
  all: ["bot-order"] as const,
  mine: () => ["bot-order", "mine"] as const,
};

export function botOrderQueryOptions(enabled = true) {
  return queryOptions({
    queryKey: botOrderKeys.mine(),
    enabled,
    ...hinted("bots"),
    refetchOnWindowFocus: true,
    queryFn: async ({ signal }): Promise<BotOrder> =>
      getBotOrder(organizationId(), {
        signal,
        fallback: "Couldn't load the order of your Bots.",
      }),
  });
}
