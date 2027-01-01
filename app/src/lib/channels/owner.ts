/**
 * WHO OWNS A CONVERSATION, said once for every menu and panel.
 *
 * The owner is the server's: the person who started it, until somebody else is made its owner
 * (setConversationOwner), then the one made the owner last. The list and getConversation say it as
 * `owner`, and listConversationMembers marks the same person `creator`. Only the owner renames it,
 * changes its Bot, takes others out and deletes a shared conversation for everyone; anybody else in it
 * archives it or leaves.
 *
 * FOUND ON STAGING (2026-12-31): Ines, made the owner of a shared conversation Morgan started, had
 * Rename and Delete for everyone in her row menu and no Leave, because the menus read `canRename`
 * (who started it) as who owns it. Every menu now asks this, never `canRename`.
 *
 * Undefined while nothing says, which keeps each menu's answer from before: a server that predates
 * `owner` falls back to `canRename`, which was the owner until the first handover.
 */
export function ownsConversation(
  channel: { owner?: boolean; canRename?: boolean } | null | undefined,
): boolean | undefined {
  if (!channel) return undefined;
  return channel.owner ?? channel.canRename;
}
