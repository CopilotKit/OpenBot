import {
  ManageSupportAccessApproval,
  ManageSupportAccessCard,
} from "./manage-support-access-card";
import type { SettingsApprovalBodies, SettingsToolCards } from "./registry";

/**
 * The card for an admin's support access, `manage_support_access`: Admin, Support access, and
 * turning it on or off, drawn from the tool's structured output alone, so it is the same live and
 * after a reload.
 */
export const supportSettingsToolCards: SettingsToolCards = {
  manage_support_access: (props) => <ManageSupportAccessCard {...props} />,
};

/**
 * Its own body for the approval card turning support access on asks every time: the server's
 * preview alone, never the call's arguments.
 */
export const supportSettingsApprovalBodies: SettingsApprovalBodies = {
  manage_support_access: ({ change }) => (
    <ManageSupportAccessApproval change={change} />
  ),
};
