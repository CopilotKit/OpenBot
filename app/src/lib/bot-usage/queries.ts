import { queryOptions } from "@tanstack/react-query";
import {
  getBotUsage,
  getOrganizationBotUsage,
} from "@/lib/api/generated/bot-admin-usage/bot-admin-usage";
import type {
  BotUsage,
  BotUsageDaysParameter,
  OrganizationBotUsage,
} from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";

/**
 * Bot Admin's usage: how one Bot is used, for its Activity tab (`getBotUsage`), and how the
 * organization's Bots are used together, for Bot Admin home (`getOrganizationBotUsage`), over the
 * last 7, 30 or 90 days, each number beside the same number of days before.
 *
 * COUNTS ONLY. Nothing anybody wrote and no answer a Bot gave is in either answer: a Bot admin sees
 * how much a Bot is used and by whom, never what was said, as Microsoft 365's agent Activity, Glean's
 * agent insights and Claude's analytics show it.
 *
 * Only an organization admin, or a Bot's owner for their own Bot, is answered, and only where Bot
 * Admin is on: anywhere else the server answers 403 `BOT_ADMIN_OFF`.
 */
export type BotUsageRecord = BotUsage;
export type OrganizationBotUsageRecord = OrganizationBotUsage;

/** The periods a person can pick, and the one shown first. */
export type UsageDays = BotUsageDaysParameter;
export const USAGE_DAYS: readonly UsageDays[] = [7, 30, 90];
export const DEFAULT_USAGE_DAYS: UsageDays = 30;

/** A period read from an address (`?days=7`), or the default for anything else. */
export function usageDaysOf(value: unknown): UsageDays {
  const days = Number(value);
  return (USAGE_DAYS as readonly number[]).includes(days)
    ? (days as UsageDays)
    : DEFAULT_USAGE_DAYS;
}

export const botUsageKeys = {
  all: ["bot-usage"] as const,
  bot: (botId: string, days: UsageDays) =>
    ["bot-usage", "bot", botId, { days }] as const,
  organization: (days: UsageDays) =>
    ["bot-usage", "organization", { days }] as const,
};

/*
 * Every count is an aggregate over the days asked for, and it changes with every run. A minute-old
 * answer is as good as a new one for a picture of weeks, so a tab opened again inside a minute reads
 * the cache, and nothing polls.
 */
const USAGE_STALE_MS = 60_000;

/** How one Bot was used over the last `days` days. */
export function botUsageQueryOptions(botId: string, days: UsageDays) {
  return queryOptions({
    queryKey: botUsageKeys.bot(botId, days),
    queryFn: ({ signal }): Promise<BotUsageRecord> =>
      getBotUsage(
        organizationId(),
        botId,
        { days },
        { signal, fallback: "Couldn't load how this Bot is used." },
      ),
    staleTime: USAGE_STALE_MS,
  });
}

/** How the organization's Bots were used over the last `days` days. */
export function organizationBotUsageQueryOptions(days: UsageDays) {
  return queryOptions({
    queryKey: botUsageKeys.organization(days),
    queryFn: ({ signal }): Promise<OrganizationBotUsageRecord> =>
      getOrganizationBotUsage(
        organizationId(),
        { days },
        { signal, fallback: "Couldn't load how your Bots are used." },
      ),
    staleTime: USAGE_STALE_MS,
  });
}
