import type { BotOrder } from "../api/generated/model";
import { inPersonalOrder, type OrderedBot } from "../bot-order";

/**
 * WHOSE SUBTHREADS THE SUBTHREADS TAB SHOWS, the pure rules: every Bot's (All Bots), or one Bot's, as the design's
 * phone list title chooses ("Show subthreads from"). The choice itself is kept by ./use-scope.ts.
 *
 * Which Bot is shown is a view of the list, nothing more: it changes no subthread, no Bot and nobody's access.
 */

/** A Bot the chooser lists. */
export type ScopeBot = OrderedBot & {
  name: string;
  hidden?: boolean | null;
};

/**
 * The Bots the chooser offers, after All Bots: the person's Bots in their own order, the one the Bots tab shows
 * (a group's Bots where the group stands), less any they hid; today's order where the server keeps none.
 */
export function scopeChoices<T extends ScopeBot>(
  bots: readonly T[],
  order: BotOrder | null | undefined,
): T[] {
  return inPersonalOrder(
    bots.filter((bot) => !bot.hidden),
    order,
  );
}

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
