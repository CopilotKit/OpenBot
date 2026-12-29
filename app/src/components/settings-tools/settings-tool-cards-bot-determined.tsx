import {
  EditBotDeterminedFileApproval,
  EditBotDeterminedFileCard,
} from "./edit-bot-determined-file-card";
import type { SettingsApprovalBodies, SettingsToolCards } from "./registry";
import { SetBotModelsApproval, SetBotModelsCard } from "./set-bot-models-card";

/**
 * The cards for Bot Admin's Instructions & skills and Allowed models: `edit_bot_determined_file`
 * (a Bot's INSTRUCTIONS.md and its skills' files) and `set_bot_models`. One file per tool beside
 * this one, registered here by the tool's name.
 */
export const botDeterminedSettingsToolCards: SettingsToolCards = {
  edit_bot_determined_file: (props) => <EditBotDeterminedFileCard {...props} />,
  set_bot_models: (props) => <SetBotModelsCard {...props} />,
};

/** Their own approval bodies: a file's lines that change, and the models that come in and go. */
export const botDeterminedSettingsApprovalBodies: SettingsApprovalBodies = {
  edit_bot_determined_file: EditBotDeterminedFileApproval,
  set_bot_models: SetBotModelsApproval,
};
