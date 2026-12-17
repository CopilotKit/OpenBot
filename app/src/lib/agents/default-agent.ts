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

/**
 * The Bot on the roster the person talked to most recently themselves, if any: the server's
 * `lastTalkedToAt`, never what OpenBot did on their behalf. A server older than the field sends none
 * of it, and then the roster's `lastConversationAt` is all there is, as before.
 *
 * FOUND BY THE NIGHTLY JOURNEY (12 Dec 2026): `lastConversationAt` counts any message and any
 * conversation's start, so a Chief of Staff's conversation made by its pass, a brief, a check-in or a
 * routine's run took the person's next conversation, and home's starter tasks, from the Bot they talk
 * to.
 */
function lastTalkedTo(
  agents: readonly AgentProfile[],
): AgentProfile | undefined {
  const served = agents.some((agent) => agent.lastTalkedToAt !== undefined);
  let latest: { agent: AgentProfile; at: number } | undefined;
  for (const agent of agents) {
    const time = served ? agent.lastTalkedToAt : agent.lastConversationAt;
    const at = time ? Date.parse(time) : Number.NaN;
    if (Number.isNaN(at)) continue;
    if (!latest || at > latest.at) latest = { agent, at };
  }
  return latest?.agent;
}

/**
 * The personal edition's everyday Bot, by its id in the install package: the Bot the person picked
 * at setup, else the Personal Assistant. Only a personal starter carries `instructions` (the API
 * says so), which tells it from an organization's copy of the picked Bot, shared with everyone there.
 */
const PERSONAL_STARTER_IDS = [PICKED_HARNESS_AGENT_ID, "personal-assistant"];

function isPersonalStarter(agent: AgentProfile): boolean {
  return (
    PERSONAL_STARTER_IDS.some((id) => isPackageBot(agent, id)) &&
    typeof agent.instructions === "string"
  );
}

/**
 * The default Bot: where a message nobody was named for goes, on Home, a new conversation with
 * nobody in To: and the Routines box, with no request and no model call. The person's own General
 * Assistant (the one OpenBot makes every member, plugins/own-starters on the server), or in the
 * personal edition its everyday Bot, whichever Bot they talked to last. The server's
 * `POST .../conversations/route`, kept for released apps, answers with the same Bot
 * (`defaultRoutingProfile`).
 *
 * DECIDED (harness round, 16 Dec 2026): it was the Bot the person last talked to, so a message meant
 * for their everyday Bot went to whichever specialist they had used last. ChatGPT starts a new chat
 * on ChatGPT itself, whatever GPT the last one was with.
 *
 * WITHOUT ONE (the person deleted theirs, or the deployment gives nobody their own), it is what it
 * was before: the Bot they last talked to, else the first Bot of their own, and only then the
 * organization's (its picked Bot, a public one, the first listed). Undefined only with no Bot at all.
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
    own.find((agent) => isPackageBot(agent, EACH_PERSON_AGENT_ID)) ??
    agents.find(
      (agent) =>
        isPersonalStarter(agent) &&
        isPackageBot(agent, PICKED_HARNESS_AGENT_ID),
    ) ??
    agents.find(isPersonalStarter) ??
    lastTalkedTo(agents) ??
    own.find((agent) => isPackageBot(agent, PICKED_HARNESS_AGENT_ID)) ??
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
