/**
 * WHOSE SUBTHREADS THE SUBTHREADS TAB SHOWS, the pure rules: every Bot's (All Bots), or one Bot's, as the design's
 * phone list title chooses ("Show subthreads from"). The choice itself is kept by ./use-scope.ts. The Bots it offers
 * are every Bot picker's (src/use-pickable-bots.ts): the person's own order, none hidden, not the coordinator's.
 *
 * Which Bot is shown is a view of the list, nothing more: it changes no subthread, no Bot and nobody's access.
 */

/**
 * The Bot actually shown: the one chosen while the person can still see it, else All Bots (null). A Bot deleted,
 * hidden or no longer shared with the person since it was chosen leaves the list showing every Bot's, never an empty
 * list under a name that's gone. Until the Bots are read (`bots` undefined) the choice stands.
 */
export function shownScope(
  chosen: string | null,
  bots: readonly { id: string }[] | undefined,
): string | null {
  if (chosen === null || bots === undefined) return chosen;
  return bots.some((bot) => bot.id === chosen) ? chosen : null;
}

/** The list's title: the Bot shown, or "All Bots". */
export function scopeTitle(
  botId: string | null,
  bots: readonly { id: string; name: string }[] | undefined,
): string {
  if (botId === null) return "All Bots";
  return bots?.find((bot) => bot.id === botId)?.name ?? "";
}
