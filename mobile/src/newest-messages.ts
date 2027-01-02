/**
 * A conversation's newest page as the conversation screen reads it (app/conversation.tsx): read whole the first time,
 * then brought up to date as the socket says it moved. Brought up to date, only what was said since the newest message
 * that stands as it will stay is asked for (./message-pages.ts), not the whole page again.
 *
 * An OpenBot that doesn't know `after` answers the newest page, which is taken as before. One that no longer holds the
 * message says so (`reportAfter`: `after.found` false) and answers the newest page itself, which is taken whole; one
 * from before reportAfter refuses it with 400, and the newest page is read whole, as when more was said than one
 * answer holds.
 *
 * Who the lines name that is no longer in the conversation (`formerMembers`) is kept from every read, the held one's
 * and the new one's together: an answer with `after` names only those its own lines name, and a line pushed out of the
 * newest page is still drawn where the older pages meet it (./conversation-names.ts).
 */
import { ApiError, ORGANIZATION_ID } from "./api";
import { listConversationMessages } from "./api/generated/conversations/conversations";
import { formerIn, withFormer } from "./conversation-names";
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
      reportAfter: true,
    }).catch((failure: unknown) => {
      // A server from before reportAfter refuses a message it no longer holds.
      if (failure instanceof ApiError && failure.status === 400) return null;
      throw failure;
    });
    // Not held any more: the server answered the newest page, read without after.
    if (answer?.after?.found === false)
      return withFormer(answer, formerIn(held, answer));
    const merged = answer ? withNewer(held.messages, after, answer) : null;
    // Nothing new keeps the same list, so nothing drawn from it changes.
    // What the held page named, then what the answer names, which is newer.
    const former = formerIn(held, answer ?? undefined);
    if (merged?.kind === "newer")
      return merged.messages === held.messages
        ? withFormer(held, former)
        : withFormer({ ...held, messages: [...merged.messages] }, former);
    if (answer && merged?.kind === "page") return withFormer(answer, former);
  }
  const page = await listConversationMessages(
    ORGANIZATION_ID,
    channelId,
    asked,
  );
  return held ? withFormer(page, formerIn(held, page)) : page;
}
