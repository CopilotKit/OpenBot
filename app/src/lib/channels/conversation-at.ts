import { messageHash } from "@/components/channels/landing-message";

/**
 * A LINK TO A CONVERSATION AT ONE OF ITS MESSAGES: the one way every place in the app builds it (a
 * search result, an artifact's Show in conversation, a file's, a report's way back, a notice). The
 * conversation opens there: older history is read until the message is drawn, it is put in view,
 * marked and focused, and the end is no longer followed (`useShowAddressedMessage`). A message that
 * is gone is said to be gone, and the conversation opens at its end.
 *
 * The place rides in the address's hash (`#message-<id>`, landing-message.ts), so a reload lands on
 * it again and a copied address carries it, as a link to a message does in Slack. The server builds
 * the same address for the links it hands out (a mention's notice, a Bot's link), so a connected Bot
 * and a built-in one land the person in the same place.
 *
 * A group or shared conversation opened by this address is sent on to its own page with the hash
 * kept (the channel page's redirect), so one link serves every kind of conversation.
 */
export function conversationAt(
  conversationId: string,
  messageId: string | null | undefined,
): {
  to: "/channel/$channelId";
  params: { channelId: string };
  hash?: string;
} {
  return {
    to: "/channel/$channelId",
    params: { channelId: conversationId },
    ...(messageId ? { hash: messageHash(messageId) } : {}),
  };
}

/** The same place as an address (a path and its hash), for what takes an address, not a link. */
export function conversationAtPath(
  conversationId: string,
  messageId: string | null | undefined,
): string {
  const path = `/channel/${encodeURIComponent(conversationId)}`;
  return messageId ? `${path}#${messageHash(messageId)}` : path;
}
