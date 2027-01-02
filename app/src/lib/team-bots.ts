import { botLinkPath } from "@openbot/shared/bot-link";
import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { agentKeys } from "@/lib/agents/queries";
import type {
  TeamBotAudience,
  TeamBotConsentAnswerDecision,
  TeamBot as TeamBotModel,
} from "@/lib/api/generated/model";
import {
  answerTeamBotConsent,
  assignTeamBot,
  clearTeamBotConsents,
  listTeamBots,
  publishTeamBot,
  unassignTeamBot,
  unpublishTeamBot,
} from "@/lib/api/generated/team-bots/team-bots";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { appAccessKeys } from "@/lib/app-access/queries";
import { inBackground } from "@/lib/in-background";
import { currentOrganizationId } from "@/lib/organizations/current";
import { sharedUseKeys } from "@/lib/plugins/shared-use";

/**
 * A published Team Bot as this person sees it: the API's `TeamBot`. Who it reaches (`people`,
 * `groups`, `assignedGroups`) is there only for its owner and admins.
 */
export type TeamBot = TeamBotModel;

export const teamBotKeys = { all: ["team-bots"] as const };

/** A fresh key for each write a person asks for, as `once` in lib/agents/mutations.ts. */
const once = () => ({ "Idempotency-Key": idempotencyKey() });

/**
 * Every Team Bot this person may use or manages, page by page to the end. A repeated cursor ends
 * the list, as `everyBot` in lib/agents/queries.ts does.
 */
async function everyTeamBot(signal: AbortSignal): Promise<TeamBot[]> {
  const teamBots: TeamBot[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await listTeamBots(
      organizationId(),
      { limit: 100, ...(cursor ? { cursor } : {}) },
      { signal, fallback: "Team Bots could not be loaded." },
    );
    teamBots.push(...page.teamBots);
    if (cursor) seen.add(cursor);
    cursor = page.nextCursor ?? undefined;
  } while (cursor && !seen.has(cursor));
  return teamBots;
}

export function teamBotsQueryOptions() {
  return queryOptions({
    queryKey: teamBotKeys.all,
    queryFn: ({ signal }): Promise<TeamBot[]> => everyTeamBot(signal),
  });
}

/**
 * Where a teammate starts a private chat with a Team Bot; what "Copy link" copies. On this OpenBot's
 * own web address (`usePublicAppAddress`), or a path where it has none. It names the organization the
 * Bot is in, the one being worked in (@openbot/shared/bot-link), so it opens there for somebody
 * working in another of theirs.
 */
export function teamBotLink(botId: string, origin: string | null) {
  return `${origin ?? ""}${botLinkPath(botId, currentOrganizationId())}`;
}

/**
 * Any change to who can see a Bot changes the roster too. Read again behind the screen: the write is
 * done when the server answers, and its answer is already in the list ({@link withTeamBot}).
 */
const refresh = (queryClient: QueryClient) =>
  inBackground(
    queryClient.invalidateQueries({ queryKey: teamBotKeys.all }),
    queryClient.invalidateQueries({ queryKey: agentKeys.all }),
  );

/**
 * The published Bot as the server answered it, in its place in the list or added to it, so the
 * Sharing screen says who it reaches when the dialog closes. Never before: who can use a Bot is
 * drawn once the server has changed it.
 */
const withTeamBot = (queryClient: QueryClient, teamBot: TeamBot) =>
  queryClient.setQueryData<TeamBot[]>(teamBotKeys.all, (teamBots) =>
    teamBots?.some((entry) => entry.botId === teamBot.botId)
      ? teamBots.map((entry) =>
          entry.botId === teamBot.botId ? teamBot : entry,
        )
      : teamBots && [...teamBots, teamBot],
  );

export function publishTeamBotMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (input: {
      botId: string;
      audience: TeamBotAudience;
      emails: string[];
      /** Directory groups a Bot was published to before there were teams, kept as they are. */
      groups: string[];
      /** The teams to publish to, by each team's id. */
      teams: string[];
    }) => {
      const { botId, ...publication } = input;
      return (
        await publishTeamBot(organizationId(), botId, publication, once(), {
          fallback: "The Bot could not be published.",
        })
      ).teamBot;
    },
    onSuccess: (teamBot) => withTeamBot(queryClient, teamBot),
    /* Publishing can widen who reaches a shared app, so the request inbox may now hold a
     * fresh one (or SharedAppNotice's own query may need to drop a request it just resolved). */
    onSettled: () => {
      refresh(queryClient);
      inBackground(
        queryClient.invalidateQueries({ queryKey: sharedUseKeys.requests() }),
      );
    },
  });
}

export function unpublishTeamBotMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (botId: string) => {
      await unpublishTeamBot(organizationId(), botId, once(), {
        fallback: "The Bot could not be unpublished.",
      });
    },
    // Unpublished once the server says so: until then people can still reach it, and its row says so.
    onSuccess: (_answer, botId) =>
      queryClient.setQueryData<TeamBot[]>(teamBotKeys.all, (teamBots) =>
        teamBots?.filter((teamBot) => teamBot.botId !== botId),
      ),
    onSettled: () => refresh(queryClient),
  });
}

export function assignTeamBotMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (input: {
      botId: string;
      group: string;
      remove?: boolean;
    }) => {
      const options = { fallback: "The assignment could not be saved." };
      if (input.remove) {
        await unassignTeamBot(
          organizationId(),
          input.botId,
          input.group,
          once(),
          options,
        );
        return undefined;
      }
      return (
        await assignTeamBot(
          organizationId(),
          input.botId,
          input.group,
          once(),
          options,
        )
      ).teamBot;
    },
    /*
     * An assignment is drawn from the server's answer; a removed one leaves its list once the server
     * has removed it.
     */
    onSuccess: (teamBot, input) => {
      if (teamBot) withTeamBot(queryClient, teamBot);
      else
        queryClient.setQueryData<TeamBot[]>(teamBotKeys.all, (teamBots) =>
          teamBots?.map((entry) =>
            entry.botId === input.botId && entry.assignedGroups
              ? {
                  ...entry,
                  assignedGroups: entry.assignedGroups.filter(
                    (group) => group !== input.group,
                  ),
                }
              : entry,
          ),
        );
    },
    onSettled: () => refresh(queryClient),
  });
}

export type TeamBotConsentDecision = TeamBotConsentAnswerDecision;

/**
 * A yes or a no, or forgetting them, changes whether a shared Bot's app asks first (`asksFirst` on
 * every app read), on the Bot's page and on any card. Read again behind the screen, whichever of
 * the three places the answer was given in.
 */
const refreshAppAccess = (queryClient: QueryClient) =>
  inBackground(queryClient.invalidateQueries({ queryKey: appAccessKeys.all }));

export function teamBotConsentMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    onSettled: () => refreshAppAccess(queryClient),
    mutationFn: async (input: {
      botId: string;
      serverId: string;
      decision: TeamBotConsentDecision;
    }) => {
      await answerTeamBotConsent(
        organizationId(),
        input.botId,
        { serverId: input.serverId, decision: input.decision },
        once(),
        { fallback: "Your answer could not be saved." },
      );
    },
  });
}

export function clearTeamBotConsentsMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    onSettled: () => refreshAppAccess(queryClient),
    mutationFn: async () => {
      await clearTeamBotConsents(organizationId(), "me", once(), {
        fallback: "Your connector preferences could not be cleared.",
      });
    },
  });
}

/** Mirrors `TEAM_BOT_CONSENT_MARKER` in the server. */
export const TEAM_BOT_CONSENT_MARKER = "[team-bot-consent]";

/** A consent refusal's card data, or null for any other tool result. */
export function readTeamBotConsent(
  text: string | undefined,
): { botId: string; serverId: string; message: string } | null {
  if (!text?.startsWith(TEAM_BOT_CONSENT_MARKER)) return null;
  const rest = text.slice(TEAM_BOT_CONSENT_MARKER.length);
  const end = rest.indexOf("}");
  if (end < 0) return null;
  try {
    const parsed = JSON.parse(rest.slice(0, end + 1)) as {
      botId?: unknown;
      serverId?: unknown;
    };
    if (typeof parsed.botId !== "string" || typeof parsed.serverId !== "string")
      return null;
    return {
      botId: parsed.botId,
      serverId: parsed.serverId,
      message: rest.slice(end + 1).trim(),
    };
  } catch {
    return null;
  }
}
