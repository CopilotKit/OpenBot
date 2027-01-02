/**
 * Which screen a conversation opens on.
 *
 * A shared conversation always opens on the group screen, whatever its number of Bots: its people
 * read one transcript and its Bots work for the conversation. Any other conversation opens there
 * with two Bots or more, as it always has.
 */
export function opensAsGroup(channel: {
  agentIds: readonly string[];
  shared?: boolean;
}): boolean {
  return channel.shared === true || channel.agentIds.length > 1;
}

/**
 * THE BOT A CONVERSATION SITS UNDER: the one every screen reads it from, for its heading, Back, the
 * list it opens in and its colours. The server lists it first (botIds): for a subthread, a task's or a
 * routine's conversation, the Bot it was started with, whoever was added later; for any other, its
 * first Bot. Undefined for a conversation with no Bot.
 *
 * FOUND ON STAGING (1.5, E2E 317): a subthread started from General Assistant's chat opened under
 * Knowledge once Knowledge was added, because the server put the Bots in the order of their ids.
 */
export function botItSitsUnder(channel: {
  agentIds: readonly string[];
}): string | undefined {
  return channel.agentIds[0];
}
