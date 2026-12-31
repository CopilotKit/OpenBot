import {
  ArrangeMyBotsApproval,
  ArrangeMyBotsCard,
} from "./arrange-my-bots-card";
import { ListConversationFilesCard } from "./list-conversation-files-card";
import {
  ManageConversationApproval,
  ManageConversationCard,
} from "./manage-conversation-card";
import {
  ManageSharedConversationApproval,
  ManageSharedConversationCard,
} from "./manage-shared-conversation-card";
import type { SettingsApprovalBodies, SettingsToolCards } from "./registry";

/**
 * The card for a person's conversations, `manage_conversation`: the list, who is in a group, and a
 * rename, pin, delete, add, take out or leave, drawn from the tool's structured output alone, so it
 * is the same live and after a reload.
 */

export const conversationSettingsToolCards: SettingsToolCards = {
  manage_conversation: (props) => <ManageConversationCard {...props} />,
  // The person's own order of their Bots in the Bot rail: show it, move a Bot, and its groups.
  arrange_my_bots: (props) => <ArrangeMyBotsCard {...props} />,
  // A conversation's Files and links, as the panel draws them (read-only).
  list_conversation_files: (props) => <ListConversationFilesCard {...props} />,
  // A shared conversation's jobs: start, people and Bots, and the asker's stop, answer and approve.
  manage_shared_conversation: (props) => (
    <ManageSharedConversationCard {...props} />
  ),
};

/** Its own body for the approval card: the same rows the card draws, before anything changes. */
export const conversationSettingsApprovalBodies: SettingsApprovalBodies = {
  manage_conversation: ({ change, args }) => (
    <ManageConversationApproval asked={args} change={change} />
  ),
  manage_shared_conversation: ({ change, args }) => (
    <ManageSharedConversationApproval asked={args} change={change} />
  ),
  arrange_my_bots: ({ change, args }) => (
    <ArrangeMyBotsApproval asked={args} change={change} />
  ),
};
