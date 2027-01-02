import { useQuery } from "@tanstack/react-query";
import type { AgentProfile } from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";

/**
 * Whether the caller may read this Bot's audit log (Bot Admin's Audit log, Bot settings' Changes):
 * the server's verdict, `viewerAccess.canSeeAudit`, true only for the organization's admins where
 * Bot Admin is offered. An older server sends no `viewerAccess`; there the organization's admins,
 * and only where Bot Admin is offered, as the audit route refuses anybody else; the same while the
 * Bot itself isn't read yet. THE ONE PLACE the app decides who sees the audit log.
 */
export function seesAudit(
  agent: Pick<AgentProfile, "viewerAccess"> | undefined,
  botAdminOffered: boolean,
  role: string | null | undefined,
): boolean {
  return (
    agent?.viewerAccess?.canSeeAudit ??
    (botAdminOffered && isOrganizationAdmin(role))
  );
}

/** `seesAudit` for the person signed in, with what it needs read as the app reads it. */
export function useSeesAudit(
  agent: Pick<AgentProfile, "viewerAccess"> | undefined,
): boolean {
  const offered = useBotAdmin();
  const role = useQuery(currentUserQueryOptions()).data?.role;
  return seesAudit(agent, offered, role);
}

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
