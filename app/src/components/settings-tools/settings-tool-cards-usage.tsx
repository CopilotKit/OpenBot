import type { SettingsToolCards } from "./registry";
import { UsageCard } from "./usage-card";
import { usageResultOf } from "./usage-tool-results";

/**
 * The card for `get_usage` (settings MCP v3, slice 4): token usage, a person's own or the
 * organization's, as the Usage screens draw it. It reads the tool's structured output, which
 * carries everything it draws, so it is the same live and after a reload.
 */
export const usageSettingsToolCards: SettingsToolCards = {
  get_usage: (props) => (
    <UsageCard
      asked={props.args}
      message={props.reason}
      result={usageResultOf(props.output)}
      state={props.state}
    />
  ),
};
