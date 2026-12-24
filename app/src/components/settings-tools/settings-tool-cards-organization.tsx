import {
  ManageAppForOrgApproval,
  ManageAppForOrgCard,
} from "./manage-app-for-org-card";
import {
  ManageOrganizationApproval,
  ManageOrganizationCard,
} from "./manage-organization-card";
import type { SettingsApprovalBodies, SettingsToolCards } from "./registry";

/**
 * The cards for what an admin decides about the organization itself and its apps:
 * `manage_app_for_org` and `manage_organization`. One file per tool beside this one, registered here
 * by name.
 *
 * Each card reads only the tool's structured output, which carries everything it draws (the list it
 * read, or what changed, who it reaches and the screens it shows on), so it is the same live and
 * after a reload.
 */

export const organizationSettingsToolCards: SettingsToolCards = {
  manage_app_for_org: (props) => <ManageAppForOrgCard {...props} />,
  manage_organization: (props) => <ManageOrganizationCard {...props} />,
};

/** Their own bodies for the approval card: the same rows the card draws, before anything is saved. */
export const organizationSettingsApprovalBodies: SettingsApprovalBodies = {
  manage_app_for_org: ({ change, args }) => (
    <ManageAppForOrgApproval asked={args} change={change} />
  ),
  manage_organization: ({ change, args }) => (
    <ManageOrganizationApproval asked={args} change={change} />
  ),
};
