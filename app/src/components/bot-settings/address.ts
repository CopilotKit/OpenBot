import {
  type BotSettingsPage,
  isBotSettingsPage,
  skillFileOf,
} from "@openbot/shared/bot-settings-addresses";
import type { PanelAddress } from "@/lib/sidebar-layout/panel-address";

/*
 * THE ADDRESS OF A PAGE OF BOT SETTINGS, AND NOTHING THAT DRAWS ONE. A conversation's page writes the
 * panel's address as it opens (routes/_authed/_app/channel/$channelId.tsx), and it loads what this
 * file imports before it draws: the pages themselves (from-address.tsx) load only when the panel
 * opens one. Imported from there, the address took Bot settings' pages, a run's trace and its usage
 * charts into a conversation's first screen, about 1 MB (app/tests/first-screen-requests.test.ts).
 */

/** The views of Bot settings that aren't pages of the shared list: a skill, its file, New skill. */
const SKILL_VIEW = "botSkill";
const SKILL_FILE_VIEW = "botSkillFile";
const NEW_SKILL_VIEW = "botNewSkill";
/** One connector's page for the Bot, over Plugins (bot-connector-page.tsx), by the connector's key. */
export const CONNECTOR_VIEW = "botConnector";

/** What an address of Bot settings opens: a page, and on it a file, a run, a skill or New skill. */
export type BotSettingsAt = {
  /** Over Plugins, one connector's page, by its key. */
  connector?: string;
  page: BotSettingsPage;
  /** On the Bot's files' page, a skill's file, by its path in Bot admin's tree. */
  file?: string;
  /** The one thing the page shows, where it shows one: a run's trace names its run. */
  item?: string;
  /** Under Setup, a skill's page, by its slug. */
  skill?: string;
  /** Under Setup, New skill. */
  newSkill?: true;
};

/**
 * The panel's address of a page of Bot settings, as a page's own address names it
 * (`/bots/<id>?settings=<page>&item=<item>` or `&file=<path>`): what the panel would write had the
 * person pressed their way there.
 */
export function botSettingsAddress(
  botId: string,
  { page, file, item }: { page: BotSettingsPage; file?: string; item?: string },
): PanelAddress {
  const skillFile =
    page === "instructionsFile" && file ? skillFileOf(file) : null;
  const [view, at] = skillFile
    ? [SKILL_FILE_VIEW, `${skillFile.slug}/${skillFile.path}`]
    : [page === "profile" ? null : page, item ?? null];
  return {
    name: "bot-settings",
    bot: botId,
    view,
    item: at,
    tab: null,
  };
}

/** The page of Bot settings the panel's address names, or null for a view it doesn't know. */
export function botSettingsAtAddress(
  address: PanelAddress,
): BotSettingsAt | null {
  const { view, item } = address;
  if (view === null) return { page: "profile" };
  if (view === SKILL_FILE_VIEW)
    return item
      ? { page: "instructionsFile", file: `determined/skills/${item}` }
      : { page: "setup" };
  if (view === SKILL_VIEW)
    return item ? { page: "setup", skill: item } : { page: "setup" };
  if (view === NEW_SKILL_VIEW) return { page: "setup", newSkill: true };
  if (view === CONNECTOR_VIEW)
    return item
      ? { page: "connectors", connector: item }
      : { page: "connectors" };
  if (!isBotSettingsPage(view)) return null;
  return item ? { page: view, item } : { page: view };
}
