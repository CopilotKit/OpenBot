import { BotAuditCard } from "./bot-audit-card";
import { botAuditResultOf } from "./bot-audit-tool-results";
import type { SettingsToolCards } from "./registry";

/**
 * The card for Bot Admin's audit log and traces (`get_bot_audit_log`): a page of a Bot's Audit log,
 * or one run's trace, as Bot Admin draws them. It reads the tool's structured output, which carries
 * everything it draws, so it is the same live and after a reload.
 */
export const botAuditSettingsToolCards: SettingsToolCards = {
  get_bot_audit_log: (props) => (
    <BotAuditCard
      asked={props.args}
      message={props.reason}
      result={botAuditResultOf(props.output)}
      state={props.state}
    />
  ),
};
