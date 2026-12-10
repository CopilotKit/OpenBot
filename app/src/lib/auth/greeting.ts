import type { ChannelSummary } from "@/lib/channels/queries";
import type { AuthenticatedUser } from "./queries";

/** Keep the welcome out of message history, and never guess a first name. */
export function firstConversationGreeting(
  user: AuthenticatedUser | null | undefined,
  noConversations: boolean,
): string {
  const name = user?.name?.trim();
  if (!noConversations || !name || user?.needsName || name === user?.email)
    return "Start a conversation";
  return `Hi ${name}, what would you like to work on?`;
}

/**
 * Whether the person has said anything in any of these conversations, which is what ends the first
 * conversation's greeting.
 *
 * A conversation OpenBot opened for them, that they never wrote in, is not one of theirs yet: their
 * Chief of Staff's conversation, which is made the first time anything reads their Chief of Staff
 * (Proactivity 2), and a check-in's or a task's, which a Bot starts. Counting those, everybody new
 * lost the greeting before their first word (found in the end-to-end test of a new organization).
 * `opening` is the person's own first words there, null until they write; a server that predates it
 * sends none, and every conversation counts, as before.
 */
export function wroteInAny(
  conversations: readonly Pick<ChannelSummary, "opening">[],
): boolean {
  return conversations.some(
    (conversation) =>
      conversation.opening === undefined || conversation.opening !== null,
  );
}
