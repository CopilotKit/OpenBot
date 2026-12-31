import { ORGANIZATION_ID } from "./api";
import {
  createConversation,
  openMainConversation,
  sendConversationMessage,
} from "./api/generated/conversations/conversations";
import { homeDestination } from "./home";

/**
 * Deliver a message written on Home to the picked Bot, and say which conversation it went to.
 *
 * Where the server serves main chats, the message goes to the Bot's main chat with the person (opened, or started on
 * first use); otherwise to the conversation New chat opens with that Bot. `id` is the message's own, made once per
 * message on Home and kept until it is delivered, so a second tap, or a try again after a dropped connection, is the
 * same message rather than a second one (sendConversationMessage keeps the caller's id).
 */
export async function sendFromHome({
  botId,
  text,
  id,
  mainConversations,
}: {
  botId: string;
  text: string;
  id: string;
  mainConversations: boolean;
}): Promise<string> {
  const conversationId =
    homeDestination({ mainConversations }) === "main"
      ? (await openMainConversation(ORGANIZATION_ID, botId)).conversation.id
      : (await createConversation(ORGANIZATION_ID, { botIds: [botId] }))
          .conversation.id;
  await sendConversationMessage(ORGANIZATION_ID, conversationId, {
    id,
    text,
    botId,
  });
  return conversationId;
}
