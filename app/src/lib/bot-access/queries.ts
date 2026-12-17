import { queryOptions } from "@tanstack/react-query";
import {
  checkBotAccess,
  getBotAccess,
} from "@/lib/api/generated/bot-access/bot-access";
import type {
  BotAccess,
  BotAccessCheck,
} from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";

/**
 * Who a Bot is shared with, and what one person can do with it (Bot Admin only): the owner, every
 * person and team it is shared with as User or Bot admin, and whether it is open to everyone in the
 * organization. The server decides every answer here; the screens only draw it.
 */
export type { BotAccess, BotAccessCheck };

export const botAccessKeys = {
  all: ["bot-access"] as const,
  detail: (botId: string) => ["bot-access", "detail", botId] as const,
  check: (botId: string, userId: string) =>
    ["bot-access", "check", botId, { userId }] as const,
};

/** Who a Bot is shared with (getBotAccess). */
export function botAccessQueryOptions(botId: string) {
  return queryOptions({
    queryKey: botAccessKeys.detail(botId),
    queryFn: async ({ signal }): Promise<BotAccess> =>
      getBotAccess(organizationId(), botId, {
        fallback: "Couldn't load who this Bot is shared with.",
        signal,
      }),
  });
}

/**
 * What one person can do with a Bot, and every way it reaches them (checkBotAccess): Owner, Team
 * member or Shared directly, the most permissive winning.
 */
export function checkBotAccessQueryOptions(botId: string, userId: string) {
  return queryOptions({
    queryKey: botAccessKeys.check(botId, userId),
    queryFn: async ({ signal }): Promise<BotAccessCheck> =>
      checkBotAccess(
        organizationId(),
        botId,
        { userId },
        {
          fallback: "Couldn't check their access.",
          signal,
        },
      ),
  });
}
