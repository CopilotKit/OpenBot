import { useQuery } from "@tanstack/react-query";
import type { AgentProfile } from "@/lib/agents/queries";
import { SHARED_BOT_LINE } from "@/lib/app-access/restriction";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";

/**
 * WHOSE IT IS, in the team edition: the person's own, or one nobody owns that everyone in the
 * organization uses, which only an admin gives apps. FOUND IN DOGFOODING: a member asked his
 * organization's shared assistant for an app, not knowing it wasn't his, or why that mattered.
 * Said under the orb on today's Bot page and in Bot settings, from this one rule.
 */
export function useWhoseBot(
  agent: Partial<Pick<AgentProfile, "mine" | "ownerless">>,
): string | null {
  const team =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "team";
  if (!team) return null;
  if (agent.ownerless === true) return `${SHARED_BOT_LINE}.`;
  return agent.mine === true ? "Your Bot." : null;
}
