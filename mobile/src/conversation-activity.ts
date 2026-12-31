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
import { markLost } from "./shared-conversation/access";
import {
  deliverSharedLive,
  type SharedLiveFrame,
} from "./shared-conversation/live";

export function heardActivity(activity: ConversationActivity): void {
  readAgain(
    [...KINDS.conversations, "list"],
    [...KINDS.conversations, "all"],
    [...KINDS.conversations, activity.channelId],
  );
  if (activity.deleted) {
    // Taken out of a shared conversation, or it was deleted: the screen showing it lets go at once (M7).
    markLost(activity.channelId);
    takeOut([...KINDS.conversations], activity.channelId);
  } else
    readAgainUnlessHeld([...KINDS.conversations, "reach"], activity.channelId);
  writeNewestMessage([...KINDS.conversations, "search"], activity);
}

/**
 * A shared conversation's frame: handed to the screen that has it open, and a Bot's turn changing state reads the
 * conversation's lines and what it waits on again (the web app's turn frame does the same). Who is here and who is
 * typing change nothing the phone holds.
 */
export function heardShared(frame: SharedLiveFrame): void {
  deliverSharedLive(frame);
  if (frame.kind === "turn")
    readAgain(
      [...KINDS.conversations, frame.conversationId, "messages"],
      [...KINDS.conversations, frame.conversationId, "waits"],
    );
}
