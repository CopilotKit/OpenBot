/**
 * The coordinator's Bot is in none of the person's lists in the new design: the one rule the web app and the phone
 * read, from shared/coordinator.ts (copied in by `bun run mobile:shared`). The phone's lists read it through
 * ./use-listed-bots.ts; none filters its own Bots.
 */
export {
  CHECKS_FROM,
  CHECKS_SAID,
  type CoordinatorState,
  coordinatorBotIds,
  coordinatorConversationId,
  fromName,
  listedBots,
  listedConversations,
  type ShownName,
  shownName,
  showsBot,
  showsConversation,
} from "./shared-copy/coordinator";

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
