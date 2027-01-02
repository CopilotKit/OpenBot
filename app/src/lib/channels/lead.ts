/**
 * A CONVERSATION'S LEAD BOT: the Bot it was started from. Every reader asks here, never `[0]` of a
 * conversation's Bots on its own.
 *
 * The server lists a conversation's Bots in the order they joined, so the first is the Bot it was
 * started from and Bots added later come after it. It used to list them by id, so a group started
 * with General Assistant and then Knowledge led with Knowledge: its menu said "Back to Knowledge".
 *
 * `usable` is the ids of the Bots the person can use. Given, a Bot they can't use is never the
 * lead: a shared conversation can lead with a Bot somebody else brought in, which the person can't
 * open a main chat with, so the first of its Bots that is theirs leads, and none when none is.
 * While their Bots are still being read (undefined), the conversation's own first Bot.
 */
export function leadBotOf(
  botIds: readonly string[],
  usable?: readonly string[],
): string | undefined {
  if (usable === undefined) return botIds[0];
  return botIds.find((id) => usable.includes(id));
}
