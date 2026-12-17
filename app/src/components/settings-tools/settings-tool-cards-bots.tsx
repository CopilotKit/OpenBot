import {
  ManageBotAccessApproval,
  ManageBotAccessCard,
} from "./manage-bot-access-card";
import { ManageBotApproval, ManageBotCard } from "./manage-bot-card";
import { ModelGatewayApproval, ModelGatewayCard } from "./model-gateway-card";
import type { SettingsApprovalBodies, SettingsToolCards } from "./registry";
import { ShareBotApproval, ShareBotCard } from "./share-bot-card";

/**
 * The cards for what a Bot's page and its Sharing page do: `manage_bot`, `share_bot`,
 * `manage_bot_model_gateway` (the Use this OpenBot's models switch on Setup) and, in Bot admin,
 * `manage_bot_access`. One file per tool beside this one, registered here by the tool's name.
 */
export const botSettingsToolCards: SettingsToolCards = {
  manage_bot: (props) => <ManageBotCard {...props} />,
  share_bot: (props) => <ShareBotCard {...props} />,
  manage_bot_model_gateway: (props) => <ModelGatewayCard {...props} />,
  manage_bot_access: (props) => <ManageBotAccessCard {...props} />,
};

/**
 * Their own bodies for the approval card: a reset lists exactly what it deletes and a deletion who
 * loses the Bot, each saying once that it can't be undone; a sharing change who gains and loses it;
 * letting a Bot use this OpenBot's models which way it moves protection and who pays; a Bot admin
 * role or owner change, before and after.
 */
export const botSettingsApprovalBodies: SettingsApprovalBodies = {
  manage_bot: ManageBotApproval,
  share_bot: ShareBotApproval,
  manage_bot_model_gateway: ModelGatewayApproval,
  manage_bot_access: ManageBotAccessApproval,
};
