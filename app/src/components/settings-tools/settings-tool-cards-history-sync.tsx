import {
  ManageEnterpriseHistoryApproval,
  ManageEnterpriseHistoryCard,
} from "./manage-enterprise-history-card";
import type { SettingsApprovalBodies, SettingsToolCards } from "./registry";

/**
 * The card for an admin's enterprise history, `manage_enterprise_history`: Admin, Enterprise
 * history's list, and a sync now, pause, resume or disconnect, drawn from the tool's structured
 * output alone, so it is the same live and after a reload.
 */

export const historySyncSettingsToolCards: SettingsToolCards = {
  manage_enterprise_history: (props) => (
    <ManageEnterpriseHistoryCard {...props} />
  ),
};

/** Its own body for the approval card: the same rows the card draws, before anything changes. */
export const historySyncSettingsApprovalBodies: SettingsApprovalBodies = {
  manage_enterprise_history: ({ change, args }) => (
    <ManageEnterpriseHistoryApproval asked={args} change={change} />
  ),
};
