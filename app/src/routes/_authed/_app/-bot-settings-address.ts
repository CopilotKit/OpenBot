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
 * where a page has one: Bot Admin's Overview and Routines still hold what Bot settings doesn't yet
 * (the spend limit, routine triggers), so whoever Bot Admin serves keeps landing there; its
 * Connectors, Sharing, Instructions & skills and Activity go on to Bot settings.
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
 * For the `beforeLoad` of a Bot's page in Bot Admin whose content Bot settings now holds: its
 * Connectors tab and Add connector (Plugins: the connectors the Bot uses and, under Add connector,
 * the ones it could, each opening the connector's page where it is given; each action's level is on
 * Approvals), its Sharing tab (Sharing, with People and teams and shared conversations), its
 * Activity tab (Activity's Changes, and Usage where the address names a period), and its Routines &
 * triggers tab (the plan panel's Routines & triggers, under the Bot's Routines). Where the new design
 * is offered, the address opens that page of Bot settings. Bot Admin's other tabs hold what Bot
 * settings doesn't have yet, and open as before.
 */
export async function botAdminTabToBotSettings(
  queryClient: QueryClient | undefined,
  botId: string,
  page: BotSettingsPage,
  /** The one thing the page shows, where the tab's address named one (a run's trace). */
  item?: string,
): Promise<void> {
  await toBotSettingsPage(queryClient, botId, page, item);
}

async function toBotSettingsPage(
  queryClient: QueryClient | undefined,
  agentId: string,
  page: BotSettingsPage,
  item?: string,
): Promise<void> {
  if (!(await redesignOffered(queryClient))) return;
  throw redirect({
    to: "/bots/$agentId",
    params: { agentId },
    search: item ? { settings: page, item } : { settings: page },
    replace: true,
  });
}
