import type { AgentProfile } from "@/lib/agents/queries";

/**
 * Whether the caller sets this Bot up in Bot Admin: the server's verdict, never a guess from the
 * role in the app. `viewerAccess.canEdit` answers where the server sends it (an owner, an admin or a
 * Bot admin); an older server leaves it out, and the Bot's `canManage` answers, which is true for
 * the same people there. A Bot that is somebody else's private one, listed to an admin and nothing
 * more (`withheld`), is never opened there.
 */
export function administers(agent: AgentProfile): boolean {
  if (agent.withheld === true) return false;
  return agent.viewerAccess?.canEdit ?? agent.canManage;
}
