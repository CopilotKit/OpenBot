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
 * nobody in To: and the Routines box, with no request and no model call. Always the person's own
 * general Bot: their own General Assistant (the one OpenBot makes every member, plugins/own-starters
 * on the server), or in the personal edition its everyday Bot. Never the Bot they last talked to,
 * and never a Bot they share with others. The server's `POST .../conversations/route`, kept for
 * released apps, answers with the same Bot (`defaultRoutingProfile`).
 *
 * DECIDED (harness round, 16 Dec 2026): it was the Bot the person last talked to, so a message meant
 * for their everyday Bot went to whichever specialist they had used last. ChatGPT starts a new chat
 * on ChatGPT itself, whatever GPT the last one was with, and reaches a GPT when it is chosen with @.
 *
 * WITHOUT ONE (the person deleted theirs, or the deployment gives nobody their own), there is no
 * default: the composer says to type @, and a message sent with nobody named is kept, not sent to a
 * Bot the person didn't choose. Teams' agents in a shared chat are reached the same way, with @.
 */
export function newConversationBot(
  agents: readonly AgentProfile[] | undefined,
): AgentProfile | undefined {
  if (!agents) return undefined;
  return (
    agents.find(
      (agent) => agent.mine && isPackageBot(agent, EACH_PERSON_AGENT_ID),
    ) ??
    agents.find(
      (agent) =>
        isPersonalStarter(agent) &&
        isPackageBot(agent, PICKED_HARNESS_AGENT_ID),
    ) ??
    agents.find(isPersonalStarter)
  );
}

export function defaultAgentId(
  agents: readonly AgentProfile[] | undefined,
): string | undefined {
  return defaultAgentProfile(agents)?.id;
}
