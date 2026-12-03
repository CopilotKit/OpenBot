import type { AgentProfile } from "./queries";

/**
 * The picked harness, by its id in the install package. A Bot says which package Bot it is in
 * `packageBotId`: its own id in the first organization, and still this on another organization's
 * copy, whose own id is generated.
 */
export const PICKED_HARNESS_AGENT_ID = "picked-harness";

export function defaultAgentProfile(
  agents: readonly AgentProfile[] | undefined,
  fallback?: AgentProfile,
): AgentProfile | undefined {
  return (
    agents?.find(
      (candidate) => candidate.packageBotId === PICKED_HARNESS_AGENT_ID,
    ) ??
    fallback ??
    agents?.[0]
  );
}

/** The General Assistant OpenBot makes each person, by its id in the install package. */
const EACH_PERSON_AGENT_ID = "general-assistant";

/**
 * Whether a Bot is one OpenBot starts with, by its id in the install package. Only by
 * `packageBotId`: a Bot somebody made is never the package's, whatever its id.
 */
function isPackageBot(agent: AgentProfile, packageBotId: string): boolean {
  return agent.packageBotId === packageBotId;
}

/** The Bot on the roster the person talked to most recently (`lastConversationAt`), if any. */
function lastTalkedTo(
  agents: readonly AgentProfile[],
): AgentProfile | undefined {
  let latest: { agent: AgentProfile; at: number } | undefined;
  for (const agent of agents) {
    const at = agent.lastConversationAt
      ? Date.parse(agent.lastConversationAt)
      : Number.NaN;
    if (Number.isNaN(at)) continue;
    if (!latest || at > latest.at) latest = { agent, at };
  }
  return latest?.agent;
}

/**
 * The Bot a new conversation nobody was named for goes to when OpenBot picks without the server: the
 * Bot the person last talked to, else their own default (their copy of the picked Bot, or their own
 * General Assistant), else the first Bot of their own, and only then the organization's: its picked
 * Bot, a public one, the first listed. The server's routing defaults the same way.
 *
 * FOUND IN DOGFOODING (1.2.9): it was the picked Bot, else the first public Bot. The roster is
 * listed oldest first, so a person with twenty Bots of their own and a history, in an organization
 * whose oldest public Bot was somebody else's, was sent to that Bot, one they had never used.
 */
export function newConversationBot(
  agents: readonly AgentProfile[] | undefined,
): AgentProfile | undefined {
  if (!agents) return undefined;
  const own = agents.filter((agent) => agent.mine);
  return (
    lastTalkedTo(agents) ??
    own.find((agent) => isPackageBot(agent, PICKED_HARNESS_AGENT_ID)) ??
    own.find((agent) => isPackageBot(agent, EACH_PERSON_AGENT_ID)) ??
    own[0] ??
    agents.find((agent) => isPackageBot(agent, PICKED_HARNESS_AGENT_ID)) ??
    agents.find((agent) => agent.visibility === "public") ??
    agents[0]
  );
}

export function defaultAgentId(
  agents: readonly AgentProfile[] | undefined,
): string | undefined {
  return defaultAgentProfile(agents)?.id;
}
