import {
  AskForMoreTimeApproval,
  AskForMoreTimeCard,
  GetLicenseCard,
} from "./licence-cards";
import type { SettingsApprovalBodies, SettingsToolCards } from "./registry";

/** The cards for the license an admin's Bot reads and asks for more time on. */
export const licenceSettingsToolCards: SettingsToolCards = {
  get_license: (props) => <GetLicenseCard {...props} />,
  ask_for_more_time: (props) => <AskForMoreTimeCard {...props} />,
};

/** Its own body for the approval card: exactly what the request sends. */
export const licenceSettingsApprovalBodies: SettingsApprovalBodies = {
  ask_for_more_time: AskForMoreTimeApproval,
};
