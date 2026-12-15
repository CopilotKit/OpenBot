/**
 * A conversation's newest page as the conversation screen reads it (app/conversation.tsx): read whole the first time,
 * then brought up to date as the socket says it moved. Brought up to date, only what was said since the newest message
 * that stands as it will stay is asked for (./message-pages.ts), not the whole page again.
 *
 * An OpenBot that doesn't know `after` answers the newest page, which is taken as before; one that refuses it (the
 * message went), or more said than one answer holds, reads the newest page whole.
 */
import { ApiError, ORGANIZATION_ID } from "./api";
import { listConversationMessages } from "./api/generated/conversations/conversations";
import { newestSettled, withNewer } from "./message-pages";

export type MessagesPage = Awaited<ReturnType<typeof listConversationMessages>>;

/** The newest page of a conversation (`asked`: its Bot, unless a group, and how many), given what is held of it. */
export async function readNewestPage<P extends MessagesPage>(
  channelId: string,
  asked: { botId?: string; limit: number },
  held: P | undefined,
): Promise<MessagesPage> {
  const after = held ? newestSettled(held.messages) : undefined;
  if (held && after) {
    const answer = await listConversationMessages(ORGANIZATION_ID, channelId, {
      ...asked,
      after,
    }).catch((failure: unknown) => {
      if (failure instanceof ApiError && failure.status === 400) return null;
      throw failure;
    });
    const merged = answer ? withNewer(held.messages, after, answer) : null;
    // Nothing new keeps the same list, so nothing drawn from it changes.
    if (merged?.kind === "newer")
      return merged.messages === held.messages
        ? held
        : { ...held, messages: [...merged.messages] };
    if (answer && merged?.kind === "page") return answer;
  }
  return listConversationMessages(ORGANIZATION_ID, channelId, asked);
}
