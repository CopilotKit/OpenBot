import { queryOptions } from "@tanstack/react-query";
import { getBotSpendLimit } from "@/lib/api/generated/bot-admin-spend-limit/bot-admin-spend-limit";
import type { BotSpendLimit } from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";

/**
 * A Bot's monthly spend limit and its estimated spend this calendar month (UTC), for the spend row
 * on its Overview in Bot Admin (`getBotSpendLimit`). At the limit the Bot starts no new conversation
 * or run until the first of next month, or until an admin raises it; a reply already running
 * finishes.
 *
 * The Bot's owner, its Bot admins and the organization's admins read it. Only an admin changes it
 * (`canChange`). Only where Bot Admin is on: anywhere else the server answers 403 `BOT_ADMIN_OFF`.
 */
export type BotSpendRecord = BotSpendLimit;

export const botSpendKeys = {
  all: ["bot-spend"] as const,
  bot: (botId: string) => ["bot-spend", botId] as const,
};

/*
 * The month's spend moves with every run, and a minute-old figure is as good as a new one for a bar
 * against a monthly limit, so an Overview opened again inside a minute reads the cache. Nothing polls.
 */
const SPEND_STALE_MS = 60_000;

/** A Bot's monthly spend limit and what it has spent this month. */
export function botSpendQueryOptions(botId: string) {
  return queryOptions({
    queryKey: botSpendKeys.bot(botId),
    queryFn: ({ signal }): Promise<BotSpendRecord> =>
      getBotSpendLimit(organizationId(), botId, {
        signal,
        fallback: "Couldn't load this Bot's spend limit.",
      }),
    staleTime: SPEND_STALE_MS,
  });
}
