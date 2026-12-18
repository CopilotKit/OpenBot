import type { QueryClient } from "@tanstack/react-query";
import { queryOptions } from "@tanstack/react-query";
import { getBotAdminSummary } from "@/lib/api/generated/bot-admin/bot-admin";
import type {
  BotAdminBotSummary,
  BotAdminParticipant,
  BotAdminSummary,
  GetBotAdminSummaryDays,
} from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import { botAdminQueryOptions, deploymentKeys } from "@/lib/deployment/queries";
import { currentOrganizationId } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

export type {
  BotAdminBotSummary,
  BotAdminParticipant,
  BotAdminSummary,
  GetBotAdminSummaryDays,
};

/** What the server answers where Bot Admin isn't offered to the caller. */
export const BOT_ADMIN_OFF = "BOT_ADMIN_OFF";

export const botAdminKeys = {
  all: ["bot-admin"] as const,
  summary: (organization: string | undefined, days: number) =>
    ["bot-admin", "summary", organization ?? null, days] as const,
};

/**
 * Whether Bot Admin is offered here, for a route's `beforeLoad`, which can't use a hook: the same
 * read as `useBotAdmin`. No on any failure: closed when unsure.
 */
export async function botAdminOffered(client: QueryClient): Promise<boolean> {
  if (currentOrganizationId() === undefined) return false;
  try {
    return await client.ensureQueryData(botAdminQueryOptions());
  } catch {
    return false;
  }
}

/**
 * After the server refused something of Bot Admin with 403 BOT_ADMIN_OFF (it was switched off
 * while the page was open), read the offer again, so everything of Bot Admin goes at once.
 */
export function noteBotAdminRefusal(client: QueryClient, error: unknown) {
  if (error instanceof ClientError && error.code === BOT_ADMIN_OFF)
    void client.invalidateQueries({
      queryKey: deploymentKeys.botAdmin(currentOrganizationId()),
    });
}

/** Bot Admin home's figures over the last `days` days (getBotAdminSummary). */
export function botAdminSummaryQueryOptions(days: GetBotAdminSummaryDays = 30) {
  const organization = currentOrganizationId();
  return queryOptions({
    queryKey: botAdminKeys.summary(organization, days),
    staleTime: 60_000,
    queryFn: async ({ signal }): Promise<BotAdminSummary> => {
      try {
        return await getBotAdminSummary(
          organizationId(),
          { days },
          { signal, fallback: "Couldn't load your Bots' figures." },
        );
      } catch (error) {
        noteBotAdminRefusal(queryClient, error);
        throw error;
      }
    },
  });
}
