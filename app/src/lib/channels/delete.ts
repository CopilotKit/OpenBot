import {
  type ConversationEndings,
  conversationEndings,
} from "@openbot/shared/conversation-actions";
import { ownsConversation } from "@/lib/channels/owner";

/**
 * Whether Delete and Leave are offered for a conversation, in every menu that offers them: the
 * subthread list's row and a phone's held row, the options at the top of a conversation, a group's
 * options, the panel beside an open conversation, and each skin's list. They all ask the one rule,
 * `conversationEndings` (shared/conversation-actions.ts, which OpenBot Mobile's menus read too), so a
 * menu added later can't answer differently (app/tests/conversation-delete-offered).
 *
 * A person's main chat with a Bot is never offered Delete. The design leaves it out: it is where the
 * person and that Bot talk, and where work is handed out from and reported back to. Slack has no
 * delete for a direct message either, only close (api.slack.com/methods/conversations.close). The
 * server refuses deleting it by any path, a Bot's tool included (deleteConversation, 409); deleting
 * the account or the organization still removes it. Every other kind of conversation offers Delete
 * to whoever owns it, and Leave to anybody else in it.
 */
export function conversationEndingsOf(conversation: {
  /** The server's `main`: this is the person's main chat with its Bot. */
  main?: boolean;
  /** Other people are in it. */
  shared?: boolean;
  owner?: boolean;
  canRename?: boolean;
}): ConversationEndings {
  return conversationEndings({
    main: conversation.main,
    shared: conversation.shared,
    owner: ownsConversation(conversation),
  });
}

/**
 * Whether Delete is offered, for a menu that knows only whether it is a main chat (today's design's
 * sidebar, panel and skins): the same rule, with the owner not known, which the server answers for.
 */
export function mayDeleteConversation(conversation: {
  /** The server's `main`: this is the person's main chat with its Bot. */
  main?: boolean;
}): boolean {
  return conversationEndings({
    main: conversation.main,
    shared: undefined,
    owner: undefined,
  }).delete;
}
