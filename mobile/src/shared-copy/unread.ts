/**
 * Written by scripts/generate-mobile-shared.ts from shared/unread.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * Whether a conversation is unread for the person, said once for every app: the web app, OpenBot Desktop
 * (app/src/lib/channels/unread.ts) and OpenBot Mobile (its copy, mobile/src/shared-copy/unread.ts, written by
 * scripts/generate-mobile-shared.ts). It imports nothing, so the phone's copy is this file word for word.
 *
 * A conversation is unread while somebody else said the last thing in it after the person last read it: a Bot, or, in
 * a shared conversation, another person in it. As Slack draws a channel: any unread message from somebody else makes
 * it bold, and only a mention or a direct message adds a count or a notification
 * (https://slack.com/help/articles/360025446073). So a colleague's message makes the name bold and nothing more: the
 * Bots' counts (`unseenFromBot`, and the server's `BotAttention.unread`) stay with what a Bot said, and only an
 * @mention reaches a phone or adds a count (`mentionsUnread`). The person's own message, sent from any device, and a
 * conversation nobody has said anything in, are never unread. Unread is drawn as a bold name, and only unread is: what
 * waits on the person (a question, an approval, a task to review) is a count of its own.
 *
 * WHO SAID IT. A Bot's message names the Bot (`lastMessageBotId`). A person's names them in `lastMessagePersonId` only
 * when it is somebody other than the reader: the server leaves it null for the reader's own message, so no app needs
 * to know who it is signed in as. A server from before it says nothing of a person (absent, read as null), and then
 * only a Bot's message is unread, as before it.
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
  /**
   * The person who said the last message, when that is somebody other than the reader; null for a Bot's message,
   * the reader's own, a notice, or when the server can't say. Absent from a server from before it.
   */
  lastMessagePersonId?: string | null;
  /**
   * How many messages @mentioned the person since they last read it, as the server counts it. Absent from a server
   * from before it, read as none.
   */
  unreadMentions?: number;
};

/** Whether the last message was said after the person last read the conversation. */
function newSinceRead(row: UnreadFacts): boolean {
  if (row.lastMessageAt === null) return false;
  return row.lastReadAt === null || row.lastMessageAt > row.lastReadAt;
}

/**
 * Whether the conversation is unread for the person, drawn as its name in bold: a Bot, or another person in it, said
 * the last thing after they last read it.
 */
export function unseen(row: UnreadFacts): boolean {
  const bySomebodyElse =
    row.lastMessageBotId !== null ||
    (typeof row.lastMessagePersonId === "string" &&
      row.lastMessagePersonId !== "");
  return bySomebodyElse && newSinceRead(row);
}

/**
 * Whether a Bot said the last thing after the person last read the conversation: what counts toward that Bot's unread
 * (`BotAttention.unread`, which the server counts by the same rule). Another person's message never adds to a Bot's
 * count: it makes the conversation bold, no more.
 */
export function unseenFromBot(row: UnreadFacts): boolean {
  return row.lastMessageBotId !== null && newSinceRead(row);
}

/**
 * The count drawn on a conversation: how many messages @mentioned the person since they last read it. Only a mention
 * gets a count, as Slack badges a channel only for a mention while any unread message makes it bold; a colleague's
 * message that names nobody leaves it as it is. None once the person reads it: a count stands only while something
 * was said after `lastReadAt`, so an app that marks the conversation read here, or learns of a read on another device,
 * draws none before the server says so. An app that holds the row should still set its count to 0 as it marks it
 * read, so a later message without a mention doesn't bring an old count back.
 */
export function mentionsUnread(row: UnreadFacts): number {
  const count = row.unreadMentions;
  if (typeof count !== "number" || !Number.isFinite(count) || count < 1)
    return 0;
  return newSinceRead(row) ? Math.floor(count) : 0;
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
