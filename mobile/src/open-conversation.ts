import { router } from "expo-router";
import { ORGANIZATION_ID } from "./api";
import { createConversation } from "./api/generated/conversations/conversations";
import { mainChatsOffered, openMainChat } from "./main-chat/api";

/**
 * The pane beside the Chats list while there is one (iPhone Duo open, src/wide.ts): what shows a
 * conversation there. Set by the Chats tab; what it returns unsets it again.
 */
let pane: ((channelId: string) => void) | null = null;

export function openInPane(show: (channelId: string) => void) {
  pane = show;
  return () => {
    if (pane === show) pane = null;
  };
}

/**
 * Open a conversation with one of the Bots the person can use, or a group with several. `fromSheet`
 * closes the sheet it was picked in first, so the conversation opens on the app's own stack, or, while
 * the Chats list has a pane beside it, in that pane.
 */
export async function openConversationWith(
  bot: string | string[],
  fromSheet = false,
) {
  const botIds = typeof bot === "string" ? [bot] : bot;
  const botId = botIds[0] ?? "";
  // In the new design a Bot has one main chat per person: opening the Bot opens it, the same one on every device.
  if (botIds.length === 1 && mainChatsOffered()) {
    const main = await openMainChat(botId);
    return openMade(main.id, botId, fromSheet);
  }
  // The API hands back the conversation the person already has with this Bot, or starts one; two or more Bots
  // start a group, every Bot on one transcript.
  const { conversation } = await createConversation(ORGANIZATION_ID, {
    botIds,
    ...(botIds.length > 1 ? { group: true } : {}),
  });
  openMade(conversation.id, botId, fromSheet);
}

/**
 * Open a conversation just made (a shared one New chat started, ./shared-conversation/people.ts), the way
 * {@link openConversationWith} opens one: closing the sheet first, and in the pane beside Chats while there is one.
 * `overChats` false is a sheet opened from somewhere else (a group's details): the pane would be behind that screen,
 * so the conversation opens on the stack, in front.
 */
export function openMade(
  channelId: string,
  botId: string,
  fromSheet = false,
  overChats = true,
) {
  if (fromSheet) router.dismiss();
  if (fromSheet && overChats && pane) return pane(channelId);
  router.push({
    pathname: "/conversation",
    params: { channelId, agentId: botId },
  });
}
