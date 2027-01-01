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
 * Asked of `listConversationMessages` with `after` the message's id and a page of one: a server that
 * reads `after` answers a page when the conversation has that message and refuses an id it doesn't
 * hold with 400. A server from before `after` answers the newest page whatever the id (the API's own
 * words), so a page alone proves nothing. So the server first shows it reads `after`: the same read
 * without it is answered, and with an id no conversation holds it is refused with 400. Only then is
 * its answer for the message taken. A server that answers the made-up id, or refuses the read itself,
 * proves nothing, and won't on asking again: "unproven", which the caller settles quietly, as where
 * there is nothing to ask. A read that fails (the network, the server down) is null. A shared
 * conversation lists its own lines, under ids of their own: "unproven", never asked.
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
   * The server's answer to a read of one message, `after` the id given: answered, refused as asked
   * (400), refused otherwise (another 4xx: final, as asking again gets the same), or failed.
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
      if (!(error instanceof ClientError) || error.status >= 500)
        return "failed" as const;
      if (error.status === 429) return "failed" as const;
      return error.status === 400
        ? ("refused" as const)
        : ("refused otherwise" as const);
    }
  };
  const plain = await read();
  if (plain === "failed") return null;
  // The read itself is one the server refuses: nothing it says about `after` proves anything.
  if (plain !== "answered") return "unproven";
  // And it reads `after`: an id it can't hold is refused, not answered with the newest page.
  const probe = await read(`openbot-no-such-message-${crypto.randomUUID()}`);
  if (probe === "failed") return null;
  if (probe !== "refused") return "unproven";
  const answer = await read(messageId);
  return answer === "answered"
    ? true
    : answer === "refused"
      ? false
      : answer === "failed"
        ? null
        : "unproven";
}
