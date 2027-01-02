/**
 * The person read a conversation: what the conversation screen does while it is in front of them, as the web app marks
 * the conversation it shows (app/src/lib/channels/mutations.ts).
 *
 * Written into every list that holds it first (the Chats list, its Bot's chats, a search's matches, the older pages
 * read by hand included), then told to the server. The server says nothing on the socket about a read, so a list
 * left to be read again kept the conversation bold after it was opened, until something else happened (FOUND IN THE
 * PRODUCT, 2026-12-16). A read that doesn't reach the server comes back as unread the next time a list is read, which
 * is the truth reasserting itself.
 */
import { ORGANIZATION_ID } from "./api";
import { markConversationRead } from "./api/generated/conversations/conversations";
import { patchShowing } from "./newest-pages";
import { KINDS } from "./queries";
import { writeRead } from "./query-client";
import { readAt } from "./shared-copy/unread";

export async function readConversation(
  channelId: string,
  now: string = new Date().toISOString(),
): Promise<void> {
  writeRead(KINDS.conversations, channelId, now);
  patchShowing(KINDS.conversations, (items, idOf) =>
    items.map((item) => {
      if (idOf(item) !== channelId) return item;
      const row = item as { lastMessageAt?: string | null };
      return {
        ...row,
        lastReadAt: readAt({ lastMessageAt: row.lastMessageAt ?? null }, now),
        // Read, it has no unread mentions left: otherwise the count it was listed with comes back.
        unreadMentions: 0,
      };
    }),
  );
  await markConversationRead(ORGANIZATION_ID, channelId);
}
