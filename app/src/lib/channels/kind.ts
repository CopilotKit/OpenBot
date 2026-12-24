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
