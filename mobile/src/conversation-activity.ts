/**
 * What a conversation's activity on the socket (./conversation-events.ts) does to what the phone holds
 * (./query-client.ts), apart from ./live-updates.ts so it can be tested without a phone:
 *
 * - the newest page of each list of conversations is read again, and the conversation itself; the older pages read
 *   before them stay (./newest-pages.ts);
 * - a deleted conversation is taken out of every list shown;
 * - a Bot's chats to link Slack, Teams or a phone to are read again only for a chat they don't have yet;
 * - a search's matches take the chat's newest message as it is said, not read again.
 */
import type { ConversationActivity } from "./conversation-events";
import { takeOut } from "./newest-pages";
import { KINDS } from "./queries";
import {
  readAgain,
  readAgainUnlessHeld,
  writeNewestMessage,
} from "./query-client";

export function heardActivity(activity: ConversationActivity): void {
  readAgain(
    [...KINDS.conversations, "list"],
    [...KINDS.conversations, "all"],
    [...KINDS.conversations, activity.channelId],
  );
  if (activity.deleted) takeOut([...KINDS.conversations], activity.channelId);
  else
    readAgainUnlessHeld([...KINDS.conversations, "reach"], activity.channelId);
  writeNewestMessage([...KINDS.conversations, "search"], activity);
}
