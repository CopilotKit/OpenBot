import {
  ChiefOfStaffApprovalBody,
  ManageChiefOfStaffCard,
} from "./manage-chief-of-staff-card";
import type { SettingsApprovalBodies, SettingsToolCards } from "./registry";

/**
 * The card for the person's Chief of Staff (settings MCP v3, slice 1): `manage_chief_of_staff`, drawn
 * as its page draws it, and its own approval body, so a change to its instructions shows the lines
 * that change rather than the whole text twice.
 */
export const chiefOfStaffSettingsToolCards: SettingsToolCards = {
  manage_chief_of_staff: (props) => <ManageChiefOfStaffCard {...props} />,
};

export const chiefOfStaffSettingsApprovalBodies: SettingsApprovalBodies = {
  manage_chief_of_staff: (props) => <ChiefOfStaffApprovalBody {...props} />,
};
