import type { AgentProfile } from "@/lib/agents/queries";

/**
 * Whether the person may change what a Bot does: its INSTRUCTIONS.md, its skills, its allowed
 * models. The server's verdict, never worked out here: Bot Admin's `viewerAccess.canEdit` where the
 * server sends it (getBot, with Bot Admin on), else `canManage`, as before Bot Admin.
 */
export function canEditBot(
  bot: Pick<AgentProfile, "canManage" | "viewerAccess"> | undefined,
): boolean {
  if (!bot) return false;
  return bot.viewerAccess ? bot.viewerAccess.canEdit : bot.canManage;
}
