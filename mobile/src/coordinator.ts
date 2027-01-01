/**
 * The coordinator's Bot is in none of the person's lists in the new design: the one rule the web app and the phone
 * read, from shared/coordinator.ts (copied in by `bun run mobile:shared`). The phone's lists read it through
 * ./use-listed-bots.ts; none filters its own Bots.
 */
export {
  type CoordinatorState,
  coordinatorBotIds,
  listedBots,
  showsBot,
} from "./shared-copy/coordinator";
