import { useQuery } from "@tanstack/react-query";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { type TeamBot, teamBotsQueryOptions } from "@/lib/team-bots";

/**
 * Who can use a Bot, as every screen that says so reads it: the conversation's header, the Bot's
 * panel beside a conversation, the Bots card in chat, and the Bot's page (its Sharing row and its
 * Visibility row).
 *
 * - `private`: only its owner.
 * - `people`: the people and teams it is published to.
 * - `everyone`: everyone in the organization, because it is public or published to everyone.
 *
 * WHY ONE ANSWER. Who can use a Bot is two records: its visibility (public or private, on the Bot)
 * and its publication (on the Team Bots list). Publishing a private Bot to everyone leaves its
 * visibility private. The conversation's header read visibility alone and said "Private" on a Bot
 * everyone in the organization was using. Every screen now asks this one place, which reads both.
 */
export type BotSharing = "private" | "people" | "everyone";

export function botSharing(
  visibility: "public" | "private",
  published: Pick<TeamBot, "audience"> | undefined,
): BotSharing {
  if (visibility === "public" || published?.audience === "team")
    return "everyone";
  return published ? "people" : "private";
}

/** The short tag for each: the header, the Bot's panel, the Bots card. */
export const SHARING_TAG: Record<BotSharing, string> = {
  private: "Private",
  people: "Shared",
  everyone: "Everyone in the organization",
};

/**
 * Who can use a Bot, once the Team Bots list has answered: undefined until then, null if it can't be
 * read, so a screen waits or shows nothing, never "Private" on a Bot that may be published. A public
 * Bot reaches everyone whatever the list says. The personal edition has one person and nothing to
 * publish, so it reads visibility alone and asks for no list.
 */
export function useBotSharing(agent: {
  id: string;
  visibility: "public" | "private";
}): BotSharing | null | undefined {
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const teamBots = useQuery({ ...teamBotsQueryOptions(), enabled: !personal });
  if (personal || agent.visibility === "public")
    return botSharing(agent.visibility, undefined);
  if (teamBots.error) return null;
  if (!teamBots.data) return undefined;
  return botSharing(
    agent.visibility,
    teamBots.data.find((bot) => bot.botId === agent.id),
  );
}

/**
 * Reads what `useBotSharing` waits for before the Bot is known, for a screen that shows a Bot once
 * it has been picked (`/start/$startId`): its intro then comes in whole, not with a pulsing tag that
 * fills in a moment later.
 */
export function useBotSharingAhead(): void {
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  useQuery({ ...teamBotsQueryOptions(), enabled: !personal });
}
