import {
  BotSharedConversationsCard,
  ManageBotSharingApproval,
  ManageBotSharingCard,
} from "./bot-sharing-cards";
import type { SettingsApprovalBodies, SettingsToolCards } from "./registry";

/**
 * Bot Admin's sharing tools: a Bot's Share conversations and Share learning, and the shared
 * conversations it shares with the person, to join or keep private.
 */
export const botSharingSettingsToolCards: SettingsToolCards = {
  manage_bot_sharing: (props) => <ManageBotSharingCard {...props} />,
  bot_shared_conversations: (props) => (
    <BotSharedConversationsCard {...props} />
  ),
};

/** A sharing change waits on the approval card with its own before and after. */
export const botSharingSettingsApprovalBodies: SettingsApprovalBodies = {
  manage_bot_sharing: ({ tool, args, change }) => (
    <ManageBotSharingApproval args={args} change={change} tool={tool} />
  ),
};
