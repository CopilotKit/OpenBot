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

/**
 * Whether the caller sees a Bot's Activity tab: its owner, its Bot admins and the organization's
 * admins, as the server names them (`viewerAccess`). An organization admin is the one the server
 * lets read the audit log (`canSeeAudit`), whatever their role on the Bot. Somebody who only uses
 * the Bot never does. An older server that sends no `viewerAccess` answers with `canManage`, true
 * for the owner and the organization's admins there.
 */
export function seesActivity(agent: AgentProfile): boolean {
  if (agent.withheld === true) return false;
  const access = agent.viewerAccess;
  if (!access) return agent.canManage;
  return (
    access.role === "owner" || access.role === "bot_admin" || access.canSeeAudit
  );
}
