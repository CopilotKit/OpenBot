import type { ConversationMessage } from "./api/generated/model";

/**
 * The messages a conversation shows: everything but `system`. A run records its system messages beside the reply
 * (the Bot's instructions and what it was told about its apps), and they are written for the model, not for the
 * person. The web app's chat shows none of them either (app/src/components/channels/chat-messages.ts keeps only
 * the person's words, the Bot's replies and activity).
 */
export function shownMessages(
  messages: readonly ConversationMessage[],
): ConversationMessage[] {
  return messages.filter((message) => message.role !== "system");
}
