import {
  type BotSettingsPage,
  setupFieldPage,
  TODAYS_BOT_PAGES,
} from "@openbot/shared/bot-settings-addresses";
import type { QueryClient } from "@tanstack/react-query";
import { redirect } from "@tanstack/react-router";
import { redesignOffered } from "./-redesign-old-address";

/**
 * For the `beforeLoad` of one of today's pages of a Bot (`/bots/<id>/memory`): where the new design
 * is offered, it sends the page's address on to the same page of Bot settings
 * (`/bots/<id>?settings=memory`, shared/bot-settings-addresses.ts), which opens the Bot's chat with
 * Bot settings there. Every link to today's page (an email, a card in a conversation, a Bot's answer,
 * a bookmark) lands where that page is now.
 *
 * Where the new design isn't offered, nothing changes: today's page opens as it always has. Closed
 * when unsure, as `redesignOffered` is. Asked after Bot Admin's own redirect (`openInBotAdmin`),
 * where a page has one: Bot Admin's tabs still hold what Bot settings doesn't yet (INSTRUCTIONS.md,
 * each action's level, usage and the audit log), so whoever Bot Admin serves keeps landing there.
 */
export async function toBotSettings(
  queryClient: QueryClient | undefined,
  agentId: string,
  /** The page's address after `/bots/<id>` (`/memory`), as TODAYS_BOT_PAGES names it. */
  today: keyof typeof TODAYS_BOT_PAGES,
): Promise<void> {
  await toBotSettingsPage(queryClient, agentId, TODAYS_BOT_PAGES[today]);
}

/** `toBotSettings` for `/bots/<id>/setup/<field>`: the page the field is edited on. */
export async function setupFieldToBotSettings(
  queryClient: QueryClient | undefined,
  agentId: string,
  field: string,
): Promise<void> {
  await toBotSettingsPage(queryClient, agentId, setupFieldPage(field));
}

/**
 * `toBotSettings` for a page named by its page of Bot settings, for an old address that isn't under
 * `/bots/<id>` (a Bot Admin tab that moved into Bot settings or the plan panel).
 */
export async function toBotSettingsPage(
  queryClient: QueryClient | undefined,
  agentId: string,
  page: BotSettingsPage,
): Promise<void> {
  if (!(await redesignOffered(queryClient))) return;
  throw redirect({
    to: "/bots/$agentId",
    params: { agentId },
    search: { settings: page },
    replace: true,
  });
}
