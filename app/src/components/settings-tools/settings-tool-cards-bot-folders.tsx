import {
  ManageBotFoldersApproval,
  ManageBotFoldersCard,
} from "./manage-bot-folders-card";
import type { SettingsApprovalBodies, SettingsToolCards } from "./registry";

/**
 * Bot admin's folders, `manage_bot_folders`: a folder made, renamed, moved or deleted, or a Bot moved,
 * in the Org library or in My bots, drawn from the tool's structured output alone, so it is the same
 * live and after a reload.
 */
export const botFoldersSettingsToolCards: SettingsToolCards = {
  manage_bot_folders: (props) => <ManageBotFoldersCard {...props} />,
};

/** Its own body for the approval card: the server's before and after, before anything moves. */
export const botFoldersSettingsApprovalBodies: SettingsApprovalBodies = {
  manage_bot_folders: ({ change, args }) => (
    <ManageBotFoldersApproval asked={args} change={change} />
  ),
};
