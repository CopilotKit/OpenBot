import { PlanPriceCard, RunUsageCard } from "./org-usage-cards";
import { planPriceResultOf, runUsageResultOf } from "./org-usage-tool-results";
import type { SettingsToolCards } from "./registry";

/**
 * The cards for `get_run_usage` (the Usage page's runs: a person's own, or an admin's whole
 * organization) and `get_plan_price` (the Estimate your bill page's three numbers). Each reads the
 * tool's structured output, which carries everything it draws, so it is the same live and after a
 * reload.
 */
export const orgUsageSettingsToolCards: SettingsToolCards = {
  get_run_usage: (props) => (
    <RunUsageCard
      asked={props.args}
      message={props.reason}
      result={runUsageResultOf(props.output)}
      state={props.state}
    />
  ),
  get_plan_price: (props) => (
    <PlanPriceCard
      message={props.reason}
      result={planPriceResultOf(props.output)}
      state={props.state}
    />
  ),
};
