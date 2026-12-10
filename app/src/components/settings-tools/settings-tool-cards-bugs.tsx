import type { SettingsApprovalBodies, SettingsToolCards } from "./registry";
import { ReportABugApproval, ReportABugCard } from "./report-a-bug-card";

/**
 * The card for Help's Report a bug, done by asking a Bot: `report_a_bug`. One file per tool beside
 * this one, registered here by the tool's name.
 */
export const bugSettingsToolCards: SettingsToolCards = {
  report_a_bug: (props) => <ReportABugCard {...props} />,
};

/** Its own body for the approval card: exactly what the report sends, field by field. */
export const bugSettingsApprovalBodies: SettingsApprovalBodies = {
  report_a_bug: ReportABugApproval,
};
