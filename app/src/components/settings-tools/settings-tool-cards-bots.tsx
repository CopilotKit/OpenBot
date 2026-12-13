import { ManageBotApproval, ManageBotCard } from "./manage-bot-card";
import type { SettingsApprovalBodies, SettingsToolCards } from "./registry";
import { ShareBotApproval, ShareBotCard } from "./share-bot-card";

/**
 * The cards for what a Bot's page and its Sharing page do: `manage_bot` and `share_bot`. One file
 * per tool beside this one, registered here by the tool's name.
 */
export const botSettingsToolCards: SettingsToolCards = {
  manage_bot: (props) => <ManageBotCard {...props} />,
  share_bot: (props) => <ShareBotCard {...props} />,
};

/**
 * Their own bodies for the approval card: a reset lists exactly what it deletes and a deletion who
 * loses the Bot, each saying once that it can't be undone; a sharing change who gains and loses it.
 */
export const botSettingsApprovalBodies: SettingsApprovalBodies = {
  manage_bot: ManageBotApproval,
  share_bot: ShareBotApproval,
};
