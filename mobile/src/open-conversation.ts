import { router } from "expo-router";
import { ORGANIZATION_ID } from "./api";
import { createConversation } from "./api/generated/conversations/conversations";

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
  // The API hands back the conversation the person already has with this Bot, or starts one; two or more Bots
  // start a group, every Bot on one transcript.
  const { conversation } = await createConversation(ORGANIZATION_ID, {
    botIds,
    ...(botIds.length > 1 ? { group: true } : {}),
  });
  if (fromSheet) router.dismiss();
  // The New chat sheet opens from the Chats list only, so its pane is the one in front.
  if (fromSheet && pane) return pane(conversation.id);
  router.push({
    pathname: "/conversation",
    params: { channelId: conversation.id, agentId: botId },
  });
}
