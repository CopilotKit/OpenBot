import { listConversationMessages } from "@/lib/api/generated/conversations/conversations";
import { organizationId } from "@/lib/api/request";
import { ClientError } from "@/lib/client";

/**
 * WHETHER THE SERVER HAS ONE MESSAGE OF A ONE-BOT CONVERSATION, BY ITS ID, without reading the
 * conversation: for a message a page kept that is not in the newest page the conversation read, as a
 * conversation carried on past it (from a phone, say) leaves it. True only when the server has shown
 * it has it, false only when it has shown it doesn't. "unproven" when its answers are final and show
 * neither; null when it couldn't be asked now (a read that failed), to be asked again later.
 *
 * ONE READ THAT SAYS SO, NEVER A REFUSAL ASKED FOR. Asked of `listConversationMessages` with `after`
 * the message's id, a page of one and `reportAfter`: the server answers 200 either way and says in
 * the page whether it found the message (`after.found`). A message not stored yet (a kept copy whose
 * send was cut off by a reload) is an ordinary answer, not a failed read. This used to be learnt from
 * a 400: a read after a made-up id, refused to prove the server reads `after`, then the message's own
 * id, refused when the server lacked it. Two refused reads for every kept message, on every opening,
 * and a failing read in the console each time that meant nothing was wrong.
 *
 * A SERVER FROM BEFORE `reportAfter` says nothing of `after` in its page, and is asked the old way: a
 * server that reads `after` answers a page when the conversation has that message and refuses an id
 * it doesn't hold with 400. A server from before `after` answers the newest page whatever the id (the
 * API's own words), so a page alone proves nothing. So the server first shows it reads `after`: the
 * same read without it is answered, and with an id no conversation holds it is refused with 400. Only
 * then is its answer for the message taken. A server that answers the made-up id has shown it doesn't
 * read `after`: "unproven", which the caller settles quietly, as where there is nothing to ask. A
 * shared conversation lists its own lines, under ids of their own: "unproven", never asked.
 *
 * ONLY A PROVEN ANSWER SETTLES. Anything else is null, "couldn't ask now", and the copy stays for
 * the next page to ask: a sign-in that expired a moment ago (401, renewed in the background as any
 * read renews it), access refused (403), an address not found (404), a timeout or too many requests
 * (408, 429), a conflict, a server that broke (5xx), a page answering in the server's place, no answer
 * at all, and a 400 to any read but the two that ask for one. A 401 taken as final dropped the kept
 * message with nothing said. A copy nobody can ask about goes with the drafts, after 30 days.
 */
export async function serverHasMessage(
  conversation: { id: string; shared?: boolean },
  botId: string,
  messageId: string,
  signal?: AbortSignal,
): Promise<boolean | "unproven" | null> {
  if (conversation.shared) return "unproven";
  const one = { botId, limit: 1 };
  const options = {
    fallback: "The conversation could not be read.",
    ...(signal ? { signal } : {}),
  };
  /**
   * The server's answer to a read of one message, `after` the id given: answered, refused as not in
   * the conversation (400), or anything else, which proves nothing.
   */
  const read = async (after?: string) => {
    try {
      await listConversationMessages(
        organizationId(),
        conversation.id,
        after === undefined ? one : { ...one, after },
        options,
      );
      return "answered" as const;
    } catch (error) {
      return error instanceof ClientError && error.status === 400
        ? ("refused" as const)
        : ("no answer" as const);
    }
  };
  // A server that says whether it found the message answers in one read.
  try {
    const page = await listConversationMessages(
      organizationId(),
      conversation.id,
      { ...one, after: messageId, reportAfter: true },
      options,
    );
    if (page.after?.messageId === messageId) return page.after.found;
  } catch {
    // A server from before reportAfter refuses an id it lacks: asked the old way below.
  }
  // The read itself is one the server answers.
  if ((await read()) !== "answered") return null;
  // And it reads `after`: an id it can't hold is refused, not answered with the newest page.
  const probe = await read(`openbot-no-such-message-${crypto.randomUUID()}`);
  if (probe === "answered") return "unproven";
  if (probe !== "refused") return null;
  const answer = await read(messageId);
  return answer === "answered" ? true : answer === "refused" ? false : null;
}
