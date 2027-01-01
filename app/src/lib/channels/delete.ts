/**
 * Whether Delete is offered for a conversation, in every menu that offers it: the sidebar row, the
 * panel beside an open conversation, the redesign's subthread list and a phone's sheet, and each
 * skin's list. One rule, so a menu added later asks it too (app/tests/conversation-delete-offered).
 *
 * A person's main chat with a Bot is never offered it. The design leaves it out of Delete: it is
 * where the person and that Bot talk, and where work is handed out from and reported back to. Slack
 * has no delete for a direct message either, only close (api.slack.com/methods/conversations.close).
 * The server refuses deleting it by any path, a Bot's tool
 * included (deleteConversation, 409); deleting the account or the organization still removes it.
 */
export function mayDeleteConversation(conversation: {
  /** The server's `main`: this is the person's main chat with its Bot. */
  main?: boolean;
}): boolean {
  return conversation.main !== true;
}
