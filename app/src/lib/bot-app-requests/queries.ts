import { queryOptions } from "@tanstack/react-query";
import {
  getBotAdminAppRequests,
  getBotAppRequests,
} from "@/lib/api/generated/bot-app-requests/bot-app-requests";
import type {
  BotAppRequester,
  BotAppRequestGroup,
  BotAppRequestInbox,
} from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";

/**
 * App requests (Bot admin): people asking, from chat, for an app a Bot doesn't have, grouped one row
 * per app on a Bot, with who asked and whether the reader may approve or decline. Read through the
 * API's generated client.
 */

export type { BotAppRequester, BotAppRequestGroup, BotAppRequestInbox };

export const botAppRequestKeys = {
  all: ["bot-app-requests"] as const,
  bot: (botId: string) => ["bot-app-requests", "bot", botId] as const,
  /** Every Bot the reader may review, for Bot admin's home. */
  every: ["bot-app-requests", "every"] as const,
};

/** One Bot's requests: what waits, oldest first, and what was decided in the last 30 days. */
export function botAppRequestsQueryOptions(botId: string) {
  return queryOptions({
    queryKey: botAppRequestKeys.bot(botId),
    queryFn: ({ signal }): Promise<BotAppRequestInbox> =>
      getBotAppRequests(organizationId(), botId, {
        signal,
        fallback: "Couldn't load this Bot's requests.",
      }),
  });
}

/** Every request the reader may review, across the Bots they look after, for Bot admin's home. */
export function botAdminAppRequestsQueryOptions(enabled = true) {
  return queryOptions({
    queryKey: botAppRequestKeys.every,
    enabled,
    queryFn: ({ signal }): Promise<BotAppRequestInbox> =>
      getBotAdminAppRequests(organizationId(), {
        signal,
        fallback: "Couldn't load the requests.",
      }),
  });
}

/** A status as the server answers it. One this app doesn't know reads as declined (the spec's rule). */
export function statusOf(
  group: Pick<BotAppRequestGroup, "status">,
): "waiting" | "approved" | "declined" {
  return group.status === "waiting" || group.status === "approved"
    ? group.status
    : "declined";
}
