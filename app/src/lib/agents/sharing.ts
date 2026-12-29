import { useQuery } from "@tanstack/react-query";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import { botAccessQueryOptions } from "@/lib/bot-access/queries";
import {
  type Publication,
  publicationReach,
  reachesSome,
} from "@/lib/bot-access/who-can-use";
import {
  botAdminQueryOptions,
  deploymentCapabilitiesQueryOptions,
} from "@/lib/deployment/queries";
import { teamBotsQueryOptions } from "@/lib/team-bots";

/**
 * Who can use a Bot, as every screen that says so reads it: the conversation's header, the Bot's
 * panel beside a conversation, the Bots card in chat, and the Bot's page (its Sharing row and its
 * Visibility row).
 *
 * - `private`: only its owner.
 * - `people`: the people and teams it is published to or shared with.
 * - `everyone`: everyone in the organization, because it is public, published to everyone, or
 *   published and assigned to everyone by an admin.
 *
 * WHY ONE ANSWER. Who can use a Bot is kept in several places: its visibility (public or private, on
 * the Bot), its publication (on the Team Bots list) and, in Bot Admin, who it is shared with (its
 * access). Publishing a private Bot to everyone leaves its visibility private. The conversation's
 * header read visibility alone and said "Private" on a Bot everyone in the organization was using.
 * Every screen now asks this one place, which reads them all.
 */
export type BotSharing = "private" | "people" | "everyone";

export function botSharing(
  visibility: "public" | "private",
  published: Publication | undefined,
): BotSharing {
  const reach = publicationReach(published);
  if (visibility === "public" || reach.everyone) return "everyone";
  return reachesSome(reach) ? "people" : "private";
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
 *
 * In Bot Admin a Bot can also be shared with a person or team without being published, which only
 * its access says. That is read for a Bot nothing else gives to anyone. A list of Bots (`inList`)
 * doesn't make one read a Bot: the Bots list, which the app has already, carries the reader's role on
 * each, and one they have a role on without owning it is shared. On their own Bot nothing loaded
 * says, and the answer is null: never "Private" on a Bot that may be shared.
 *
 * Where Bot Admin isn't offered nothing can be shared this way, and a private Bot nobody published is
 * "Private". The server says whether it is (an older one says nothing, which is no). Where that can't
 * be read the Bot tells: the server sends the reader's role on it (`viewerAccess`) only where Bot
 * Admin is on.
 */
export function useBotSharing(
  agent: Pick<AgentProfile, "id" | "visibility" | "viewerAccess">,
  { inList = false }: { inList?: boolean } = {},
): BotSharing | null | undefined {
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const botAdmin = useQuery(botAdminQueryOptions());
  const teamBots = useQuery({ ...teamBotsQueryOptions(), enabled: !personal });
  const told =
    personal || agent.visibility === "public"
      ? botSharing(agent.visibility, undefined)
      : teamBots.data &&
        botSharing(
          agent.visibility,
          teamBots.data.find((bot) => bot.botId === agent.id),
        );
  const maybePrivate = !personal && told === "private";
  const listed = useQuery({
    ...agentListQueryOptions(),
    enabled: maybePrivate && inList && botAdmin.data !== false,
  });
  const read = inList ? listed.data?.find((bot) => bot.id === agent.id) : agent;
  const offered =
    botAdmin.data ?? (read ? read.viewerAccess !== undefined : undefined);
  const access = useQuery({
    ...botAccessQueryOptions(agent.id),
    enabled: maybePrivate && !inList && offered === true,
  });
  if (told === undefined) return teamBots.error ? null : undefined;
  if (told !== "private" || personal) return told;
  if (botAdmin.isLoading) return undefined;
  if (offered === false) return told;
  if (inList) {
    if (listed.isLoading) return undefined;
    const role = read?.viewerAccess?.role;
    return role === "user" || role === "bot_admin" ? "people" : null;
  }
  if (access.data)
    return access.data.openToEveryone
      ? "everyone"
      : access.data.grants.length > 0
        ? "people"
        : "private";
  return access.error ? null : undefined;
}

/**
 * Reads what `useBotSharing` waits for before the Bot is known, for a screen that shows a Bot once
 * it has been picked (`/start/$startId`): its intro then comes in whole, not with a pulsing tag that
 * fills in a moment later.
 */
export function useBotSharingAhead(): void {
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  useQuery(botAdminQueryOptions());
  useQuery({ ...teamBotsQueryOptions(), enabled: !personal });
}
