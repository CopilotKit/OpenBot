import {
  BuildBotRoutineApproval,
  BuildBotRoutineCard,
} from "./build-bot-routine-card";
import {
  ManageBotRoutinesApproval,
  ManageBotRoutinesCard,
} from "./manage-bot-routines-card";
import type { SettingsApprovalBodies, SettingsToolCards } from "./registry";

/**
 * The cards for Bot Admin's routines and triggers of a Bot (`manage_bot_routines`) and its routine
 * drafts, changes and tests (`build_bot_routine`), registered here by the tools' names.
 */
export const botRoutinesSettingsToolCards: SettingsToolCards = {
  manage_bot_routines: (props) => <ManageBotRoutinesCard {...props} />,
  build_bot_routine: (props) => <BuildBotRoutineCard {...props} />,
};

export const botRoutinesSettingsApprovalBodies: SettingsApprovalBodies = {
  manage_bot_routines: ManageBotRoutinesApproval,
  build_bot_routine: BuildBotRoutineApproval,
};
