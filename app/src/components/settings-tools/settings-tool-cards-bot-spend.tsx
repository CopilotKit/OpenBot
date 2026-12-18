import { BotSpendLimitCard } from "./bot-spend-limit-card";
import type { SettingsToolCards } from "./registry";

/**
 * The card for a Bot's monthly spend limit (`manage_bot_spend_limit`): the spend this month against
 * the limit for a read, the limit before and after for a change. It reads the tool's structured
 * output, which carries everything it draws, so it is the same live and after a reload.
 */
export const botSpendSettingsToolCards: SettingsToolCards = {
  manage_bot_spend_limit: (props) => <BotSpendLimitCard {...props} />,
};
