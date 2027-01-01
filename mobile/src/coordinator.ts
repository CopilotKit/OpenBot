import type { ChiefOfStaff } from "./api/generated/model";

/**
 * THE BOT BEHIND CHECKS ACROSS BOTS IS NOT ONE OF THE PERSON'S BOTS, IN THE NEW DESIGN.
 *
 * In the new design the Chief of Staff is no Bot a person talks to: it is a background check whose findings land in
 * the Inbox, set in Settings → Notifications → Checks across Bots, and offered nowhere else (the handoff keeps the
 * existing coordinator optional and out of the default rail). So no list of the person's Bots draws it: the Bots tab
 * (the phone's rail), Home's recipient, and any Explore Bots. Today's design lists it as before.
 *
 * It is hidden, never deleted: its schedule, instructions, held-back items and connections stay on the server, and an
 * old link to its chat (`/chief-of-staff-chat`, or its conversation) still opens for its owner.
 *
 * One rule, here, that every list reads: a list never filters its own Bots. Which Bot it is comes from
 * getChiefOfStaff: its `botId` while it is OpenBot's own (`builtIn` not false), and `builtInBotId`, the Bot OpenBot
 * made for the role, kept while another Bot holds it. A Bot of the person's own that they chose to run the checks
 * stays theirs, and stays listed.
 */
export function coordinatorBotIds(
  chief: ChiefOfStaff | null | undefined,
): ReadonlySet<string> {
  const ids = new Set<string>();
  if (!chief) return ids;
  if (chief.builtIn !== false) ids.add(chief.botId);
  if (chief.builtInBotId) ids.add(chief.builtInBotId);
  return ids;
}

/**
 * The Bots a list of the person's Bots draws: every one they haven't hidden, less the coordinator's in the new design
 * (`redesign`). `coordinator` is {@link coordinatorBotIds} of what getChiefOfStaff answered.
 */
export function listedBots<T extends { id: string; hidden?: boolean | null }>(
  bots: readonly T[] | null | undefined,
  redesign: boolean,
  coordinator: ReadonlySet<string>,
): T[] {
  return (bots ?? []).filter(
    (bot) => !bot.hidden && !(redesign && coordinator.has(bot.id)),
  );
}

/**
 * The Bots the Bots tab's folded Hidden section draws, from listBots with hidden=true: each one the person hid, less
 * the coordinator's in the new design, which no list draws, so Show never brings back a Bot that would not appear. Only
 * a Bot the server marks hidden: an older server that doesn't know hidden=true answers with every Bot, and those stay
 * on the list above, never twice.
 */
export function hiddenListedBots<
  T extends { id: string; hidden?: boolean | null },
>(
  bots: readonly T[] | null | undefined,
  redesign: boolean,
  coordinator: ReadonlySet<string>,
): T[] {
  return (bots ?? []).filter(
    (bot) => bot.hidden === true && !(redesign && coordinator.has(bot.id)),
  );
}
