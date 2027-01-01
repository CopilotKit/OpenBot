import { lazyPanelView } from "@/components/redesign-shell/side-panel/lazy-view";
import type { SidePanel } from "@/components/redesign-shell/side-panel/side-panel";
import { BOT_PAGE_TITLES, type BotPageScreen } from "./page-titles";

/*
 * WHAT OPENS BOT SETTINGS AND EXPLORE BOTS, without them. A conversation's heading, its Bot's card, a
 * subthread's row, the computer panel and a link in an answer all open these panels, so their views
 * load when the panel may be opened (lazy-view.ts), not with every conversation: Bot settings' pages
 * bring its Usage chart, sharing, memory and more. The views are in bot-settings-panel.tsx and
 * explore-bots.tsx.
 */

const BotSettingsPanel = lazyPanelView(
  () => import("./bot-settings-panel"),
  "BotSettingsPanel",
);
const BotPinToggle = lazyPanelView(
  () => import("./bot-settings-panel"),
  "BotPinToggle",
);
const BotPage = lazyPanelView(() => import("./bot-settings-panel"), "BotPage");
const ExploreBots = lazyPanelView(
  () => import("./explore-bots"),
  "ExploreBots",
);
const ExploreBotsActions = lazyPanelView(
  () => import("./explore-bots"),
  "ExploreBotsActions",
);

/** The panel's name, for the side panel's Back and for whoever asks which panel is shown. */
export const BOT_SETTINGS_PANEL = "bot-settings";

/** The panel's name when Explore Bots is opened on its own, not from a Bot's settings. */
export const EXPLORE_BOTS_PANEL = "explore-bots";

/** Which Bot the panel is about, and the conversation it was opened from. */
export type BotAt = { botId: string; chatId: string | null };

/** Open Bot settings for the Bot `botId`, from the conversation `chatId` (null: from its rail). */
export function openBotSettings(
  panel: SidePanel,
  { botId, chatId }: { botId: string; chatId: string | null },
) {
  panel.open(
    { name: BOT_SETTINGS_PANEL, view: null, chat: chatId, bot: botId },
    "Bot settings",
    <BotSettingsPanel botId={botId} chatId={chatId} />,
    { actions: <BotPinToggle botId={botId} /> },
  );
}

/**
 * Open a page of Bot settings (`BOT_PAGE_TITLES`) in the panel, titled as the design titles it, with
 * Back to the page it was opened from. Every row that the design opens as a page of the panel goes
 * through here, so none leaves for today's Bot page, and so does an address that names the page
 * (from-address.tsx).
 */
export function openBotPage(
  panel: SidePanel,
  at: BotAt,
  screen: BotPageScreen,
) {
  panel.open(
    {
      name: BOT_SETTINGS_PANEL,
      view: { screen },
      chat: at.chatId,
      bot: at.botId,
    },
    BOT_PAGE_TITLES[screen],
    screen === "bots" ? <ExploreBots /> : <BotPage at={at} screen={screen} />,
    screen === "bots" ? { actions: <ExploreBotsActions /> } : undefined,
  );
}

/**
 * Open the Bot's Computer settings in the panel, as a page of Bot settings: from its Computer rows,
 * and from the computer panel's own settings button, so every way in is the same page, with Back to
 * where it was opened from.
 */
export function openComputerSettings(panel: SidePanel, at: BotAt) {
  openBotPage(panel, at, "computer");
}

/**
 * Open Explore Bots as a panel of its own, beside whatever is on screen: from the search, Workspace's
 * Explore Bots row, and every address of today's Bots page (bots-address.tsx). From a Bot's settings
 * it opens as a page of them instead, with Back (`openBotPage`).
 */
export function openExploreBots(panel: SidePanel) {
  panel.open(
    { name: EXPLORE_BOTS_PANEL, view: null, chat: null, bot: null },
    "Explore Bots",
    <ExploreBots />,
    { actions: <ExploreBotsActions /> },
  );
}
