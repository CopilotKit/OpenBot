/**
 * THE ONE PLACE THE APP READS AND WRITES TWO SHARED-CONVERSATION FIELDS ADDED LATE TO THE API: the
 * membership lines the server writes into the transcript (a `system` line with an `event`), and the
 * people a message @-mentions (`mentions`), whom the server notifies. If their names move, only this
 * file changes.
 *
 * Read defensively: a server that predates them sends neither, and every line is then an ordinary
 * one, and a mention is the text it reads as.
 */

/** What happened to the conversation, as a membership line says it. */
export type MembershipEvent = {
  /**
   * `added`, `removed`, `left`, `bot_added`, `bot_removed` or `started_from`; the list can grow, and
   * a line with an action the app doesn't know is drawn from the server's own sentence (`text`).
   */
  action: string;
  /** Who did it: a person's id. */
  actorId?: string;
  /** The person it happened to. */
  personId?: string;
  /** The Bot it happened to. */
  botId?: string;
  /** For `started_from`: the conversation this one was started from. */
  startedFrom?: string;
  /** The server's sentence for the line, which an unknown action is drawn with. */
  text: string;
};

const textOf = (value: unknown) => (typeof value === "string" ? value : "");
const idOf = (value: unknown) =>
  typeof value === "string" && value !== "" ? value : undefined;

/** A transcript line's membership event, when it is a system line. */
export function membershipEventOf(message: unknown): MembershipEvent | null {
  if (typeof message !== "object" || message === null) return null;
  const line = message as {
    role?: unknown;
    text?: unknown;
    event?: Record<string, unknown> | null;
  };
  if (line.role !== "system") return null;
  const event = typeof line.event === "object" && line.event ? line.event : {};
  const actorId = idOf(event.actorId);
  const personId = idOf(event.personId);
  const botId = idOf(event.botId);
  const startedFrom = idOf(event.startedFrom);
  return {
    action: textOf(event.action),
    ...(actorId ? { actorId } : {}),
    ...(personId ? { personId } : {}),
    ...(botId ? { botId } : {}),
    ...(startedFrom ? { startedFrom } : {}),
    text: textOf(line.text),
  };
}

/** The most people one message may mention, as the API takes them. */
export const MAX_MENTIONS = 20;

/** What a message's body carries for the people it @-mentions: nothing when it names nobody. */
export function mentionsBody(personIds: readonly string[] | undefined): {
  mentions?: string[];
} {
  const ids = [...new Set(personIds ?? [])].slice(0, MAX_MENTIONS);
  return ids.length > 0 ? { mentions: ids } : {};
}
