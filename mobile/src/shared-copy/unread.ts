/**
 * Written by scripts/generate-mobile-shared.ts from shared/unread.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * Whether a conversation is unread for the person, said once for every app: the web app, OpenBot Desktop
 * (app/src/lib/channels/unread.ts) and OpenBot Mobile (its copy, mobile/src/shared-copy/unread.ts, written by
 * scripts/generate-mobile-shared.ts). It imports nothing, so the phone's copy is this file word for word.
 *
 * A conversation is unread while a Bot said the last thing in it after the person last read it: the server's own
 * rule, which counts each Bot's unread conversations by it (`BotAttention.unread`). The person's own message, sent
 * from another device, and a conversation nobody has said anything in, are never unread. Unread is drawn as a bold
 * name, and only unread is: what waits on the person (a question, an approval, a task to review) is a count of its
 * own, as Slack draws a channel (https://slack.com/help/articles/360025446073).
 *
 * FOUND IN THE PRODUCT (2026-12-16): the phone kept a rule of its own that left out who spoke last, so a conversation
 * the person had just written in from their computer read as unread there; and its Chats list kept a conversation
 * bold after the person had opened it, until something else made it read the list again.
 */

/** What a conversation's row says of who spoke last, and when, and when the person last read it. */
export type UnreadFacts = {
  /** When the last message was said; null for a conversation with nothing said in it yet. */
  lastMessageAt: string | null;
  /** When the person last read it; null if they never have. */
  lastReadAt: string | null;
  /** The Bot that said the last message; null when a person said it. */
  lastMessageBotId: string | null;
};

/** Whether the conversation is unread for the person: a Bot said the last thing after they last read it. */
export function unseen(row: UnreadFacts): boolean {
  if (row.lastMessageBotId === null || row.lastMessageAt === null) return false;
  return row.lastReadAt === null || row.lastMessageAt > row.lastReadAt;
}

/**
 * When a conversation read at `now` was read, as the server writes it: the later of `now` and its last message, so a
 * last message stamped by a clock running ahead never leaves it unread once it is read.
 */
export function readAt(
  row: Pick<UnreadFacts, "lastMessageAt">,
  now: string,
): string {
  return row.lastMessageAt !== null && row.lastMessageAt > now
    ? row.lastMessageAt
    : now;
}
