import { queryOptions } from "@tanstack/react-query";
import { everyPage } from "@/lib/api/every-page";
import {
  getBotConnector,
  listBotConnectors,
} from "@/lib/api/generated/bot-connectors/bot-connectors";
import type {
  BotConnector,
  BotConnectorAction,
  BotConnectorCounts,
  BotConnectorSummary,
} from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";

/**
 * A Bot's connectors (Bot admin): each app it uses, with one level per action (Allowed, Ask first or
 * Off), read through the API's generated client.
 */

export type { BotConnector, BotConnectorAction, BotConnectorSummary };

/** What a Bot does with one action. */
export type ActionLevel = "allowed" | "ask" | "off";

export const botConnectorKeys = {
  all: ["bot-connectors"] as const,
  list: (botId: string) => ["bot-connectors", "list", botId] as const,
  detail: (botId: string, appId: string) =>
    ["bot-connectors", "detail", botId, appId] as const,
};

/** The most a page holds, so the whole list takes as few requests as it can. */
const PAGE = 100;

/** Every app the Bot uses, by title: every page of listBotConnectors. */
export function botConnectorsQueryOptions(botId: string) {
  return queryOptions({
    queryKey: botConnectorKeys.list(botId),
    queryFn: ({ signal }): Promise<BotConnectorSummary[]> =>
      everyPage(async (cursor) => {
        const page = await listBotConnectors(
          organizationId(),
          botId,
          { limit: PAGE, ...(cursor ? { cursor } : {}) },
          { signal, fallback: "Couldn't load this Bot's connectors." },
        );
        return { items: page.connectors, nextCursor: page.nextCursor };
      }),
  });
}

/** One app as the Bot uses it, with every action it offers now and each one's level. */
export function botConnectorQueryOptions(botId: string, appId: string) {
  return queryOptions({
    queryKey: botConnectorKeys.detail(botId, appId),
    queryFn: ({ signal }): Promise<BotConnector> =>
      getBotConnector(organizationId(), botId, appId, {
        signal,
        fallback: "Couldn't load this connector.",
      }),
  });
}

/** A level as the server answers it. One this app doesn't know reads as Off (the spec's rule). */
export function levelOf(value: string | null | undefined): ActionLevel {
  return value === "allowed" || value === "ask" ? value : "off";
}

/** Whether an action only reads. A group this app doesn't know reads as Write (the spec's rule). */
export function readsOnly(action: Pick<BotConnectorAction, "group">): boolean {
  return action.group === "read";
}

/** How strict a level is: Off is the strictest. */
const STRICTNESS: Record<ActionLevel, number> = { allowed: 0, ask: 1, off: 2 };

/**
 * The organization's level where it is stricter than the Bot's own and so holds (Claude Code's deny
 * over ask over allow), or null where the Bot's own level holds.
 */
export function lockedBy(action: BotConnectorAction): ActionLevel | null {
  if (action.organizationLevel == null) return null;
  const organization = levelOf(action.organizationLevel);
  return STRICTNESS[organization] > STRICTNESS[levelOf(action.level)]
    ? organization
    : null;
}

/** "4 of 5 actions on, 1 ask first": the row's count, as Atai's design words it. */
export function countsInWords(counts: BotConnectorCounts): string {
  const actions = counts.total === 1 ? "action" : "actions";
  const on = `${counts.on} of ${counts.total} ${actions} on`;
  return counts.askFirst > 0 ? `${on}, ${counts.askFirst} ask first` : on;
}

/** Whose account the app acts in, as the row's chip says it. */
export function accountInWords(
  account: BotConnectorSummary["account"],
): string {
  if (account.mode === "shared")
    return account.setUpBy
      ? `Shared account, set up by ${account.setUpBy.name}`
      : "Shared account";
  if (account.mode === "none") return "No account needed";
  return "Each person's own account";
}

/**
 * Whether "Reset to default" changes anything for an action: its level isn't already the one a newly
 * added app would get. An action nobody set (`chosen` false) carries on from before Bot admin, so it
 * can differ from its default; one already at its default has nothing to reset.
 */
export function resettable(action: BotConnectorAction): boolean {
  return levelOf(action.level) !== levelOf(action.defaultLevel);
}
