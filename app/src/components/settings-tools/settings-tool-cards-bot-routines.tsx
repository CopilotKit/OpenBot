import {
  ManageBotRoutinesApproval,
  ManageBotRoutinesCard,
} from "./manage-bot-routines-card";
import type { SettingsApprovalBodies, SettingsToolCards } from "./registry";

/**
 * The card for Bot Admin's routines and triggers of a Bot (`manage_bot_routines`), registered here
 * by the tool's name.
 */
export const botRoutinesSettingsToolCards: SettingsToolCards = {
  manage_bot_routines: (props) => <ManageBotRoutinesCard {...props} />,
};

export const botRoutinesSettingsApprovalBodies: SettingsApprovalBodies = {
  manage_bot_routines: ManageBotRoutinesApproval,
};
