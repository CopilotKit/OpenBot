import { BotUsageCard } from "./bot-usage-card";
import { botUsageResultOf } from "./bot-usage-tool-results";
import type { SettingsToolCards } from "./registry";

/**
 * The card for Bot Admin's usage (`get_bot_usage`): one Bot's Activity, or every Bot's together, as
 * Bot Admin draws them. It reads the tool's structured output, which carries everything it draws,
 * so it is the same live and after a reload.
 */
export const botUsageSettingsToolCards: SettingsToolCards = {
  get_bot_usage: (props) => (
    <BotUsageCard
      asked={props.args}
      message={props.reason}
      result={botUsageResultOf(props.output)}
      state={props.state}
    />
  ),
};
