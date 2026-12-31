import type {
  ConversationMessage,
  SendConversationMessageRequest,
} from "@/lib/api/generated/model";

/**
 * THE ONE PLACE THE APP READS AND WRITES THE TWO SHARED-CONVERSATION FIELDS ADDED LAST TO THE API:
 * the membership lines the server writes into the transcript (a `system` line with an `event`), and
 * the people a message @-mentions (`mentions`), whom the server notifies. Typed from the generated
 * client, so a rename in the API description fails the typecheck here and nowhere else.
 *
 * A server that predates them sends neither: every line is then an ordinary one, and a mention is
 * the text it reads as.
 */

/** What happened to the conversation, as a membership line says it. */
export type MembershipEvent = {
  /**
   * `added`, `removed`, `left`, `bot_added`, `bot_removed`, `started_from`, `joined` or
   * `owner_changed` (`actorId` made `personId` the owner) or `took_over` (`actorId` took the
   * conversation over, and drives it now); the list can grow, and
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

/** A transcript line's membership event, when it is a system line of a shared conversation. */
export function membershipEventOf(
  message: ConversationMessage,
): MembershipEvent | null {
  if (message.role !== "system") return null;
  const event = message.event;
  return {
    action: event?.action ?? "",
    ...(event?.actorId ? { actorId: event.actorId } : {}),
    ...(event?.personId ? { personId: event.personId } : {}),
    ...(event?.botId ? { botId: event.botId } : {}),
    ...(event?.startedFrom ? { startedFrom: event.startedFrom } : {}),
    text: message.text,
  };
}

/** The most people one message may mention, as the API takes them. */
export const MAX_MENTIONS = 20;

/** What a message's body carries for the people it @-mentions: nothing when it names nobody. */
export function mentionsBody(
  personIds: readonly string[] | undefined,
): Pick<SendConversationMessageRequest, "mentions"> {
  const ids = [...new Set(personIds ?? [])].slice(0, MAX_MENTIONS);
  return ids.length > 0 ? { mentions: ids } : {};
}
