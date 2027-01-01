/**
 * Written by scripts/generate-mobile-shared.ts from shared/coordinator.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * THE BOT BEHIND CHECKS ACROSS BOTS IS NOT ONE OF THE PERSON'S BOTS, IN THE NEW DESIGN.
 *
 * In the new design the Chief of Staff is no Bot a person talks to: it is a background check whose
 * findings land in the Inbox, set in Settings → Notifications → Checks across Bots and offered
 * nowhere else (the handoff keeps the existing coordinator optional and out of the default rail). So
 * no list of the person's Bots draws it: the rail and the phone's Bots tab, the Bots page, Explore
 * Bots and Home's recipients. Today's design lists it as before.
 *
 * It is hidden, never deleted: its schedule, instructions, held-back items and connections stay on
 * the server, and an old link to its chat still opens for its owner (the server keeps it private to
 * them, as any private Bot).
 *
 * One rule, here, that every list on the web app and the phone reads; no list filters its own Bots.
 * Pure logic, no React. Which Bot it is comes from getChiefOfStaff: its `botId` while it is OpenBot's
 * own (`builtIn` not false), and `builtInBotId`, the Bot OpenBot made for the role, kept while another
 * Bot holds it. A Bot of the person's own that they chose to run the checks stays theirs, and stays
 * listed.
 */

/** What this rule reads of getChiefOfStaff's `chiefOfStaff`. */
export type CoordinatorState = {
  botId: string;
  builtIn?: boolean;
  builtInBotId?: string | null;
};

/** The Bots a list leaves out in the new design: the coordinator's own, none when there is none. */
export function coordinatorBotIds(
  chief: CoordinatorState | null | undefined,
): ReadonlySet<string> {
  const ids = new Set<string>();
  if (!chief) return ids;
  if (chief.builtIn !== false) ids.add(chief.botId);
  if (chief.builtInBotId) ids.add(chief.builtInBotId);
  return ids;
}

/** Whether a list of the person's Bots shows this one: every Bot, less the coordinator's in the new design. */
export function showsBot(
  botId: string,
  redesign: boolean,
  coordinator: ReadonlySet<string>,
): boolean {
  return !(redesign && coordinator.has(botId));
}

/**
 * The Bots a list of the person's Bots draws: every one they haven't hidden, less the coordinator's
 * in the new design (`redesign`). `coordinator` is {@link coordinatorBotIds} of what getChiefOfStaff
 * answered.
 */
export function listedBots<T extends { id: string; hidden?: boolean | null }>(
  bots: readonly T[] | null | undefined,
  redesign: boolean,
  coordinator: ReadonlySet<string>,
): T[] {
  return (bots ?? []).filter(
    (bot) => !bot.hidden && showsBot(bot.id, redesign, coordinator),
  );
}
