/**
 * The turns the server refused, put back in the conversation as the web app puts them (app/src/lib/channels/
 * refused-turns.ts): the person's message, where it isn't among the messages read, after the newest message it came
 * after that the conversation holds (`refusedTurnAnchor`), and under it the server's sentence for why nothing
 * answered. A turn with nothing said puts its sentence under the message it came after. Without this, a refused
 * message was gone after a reload with no reason given.
 *
 * The phone reads messages newest first, so they are turned round for the merge and back again.
 */
import type { ConversationMessage, RefusedTurn } from "./api/generated/model";

export function withRefusedTurns(
  newestFirst: readonly ConversationMessage[],
  turns: readonly RefusedTurn[],
): { messages: ConversationMessage[]; refusals: Map<string, string> } {
  const refusals = new Map<string, string>();
  if (turns.length === 0) return { messages: [...newestFirst], refusals };
  const messages = [...newestFirst].reverse();
  const held = new Set(messages.map((message) => message.id));
  /** The messages to draw after each message, by its id; `null` for after the last. */
  const after = new Map<string | null, ConversationMessage[]>();
  const oldestFirst = [...turns].sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt),
  );
  for (const turn of oldestFirst) {
    const anchor = refusedTurnAnchor(turn, messages, held);
    if (turn.message === null) {
      const under = anchor ?? messages.at(-1)?.id;
      if (under !== undefined && !refusals.has(under))
        refusals.set(under, turn.detail);
      continue;
    }
    const id = turn.message.id ?? `refused-turn:${turn.id}`;
    if (!held.has(id)) {
      const drawn: ConversationMessage = {
        id,
        role: "person",
        personId: null,
        botId: null,
        text: turn.message.text,
        status: "completed",
        createdAt: turn.createdAt,
      };
      after.set(anchor, [...(after.get(anchor) ?? []), drawn]);
      held.add(id);
    }
    refusals.set(id, turn.detail);
  }
  const shown: ConversationMessage[] = [];
  const emit = (message: ConversationMessage) => {
    shown.push(message);
    for (const next of after.get(message.id) ?? []) emit(next);
  };
  for (const message of messages) emit(message);
  for (const message of after.get(null) ?? []) emit(message);
  return { messages: shown.reverse(), refusals };
}

/**
 * What the runs here say, less a failure the newest refused turn already says under its own message: the server keeps
 * such a turn as refused and its run as failed, in the same words, and they are said once.
 */
export function unlessRefused(
  live: ConversationMessage[],
  refusals: ReadonlyMap<string, string>,
): ConversationMessage[] {
  const newest = [...refusals.values()].at(-1);
  if (newest === undefined) return live;
  return live.filter(
    (message) => !(message.id.startsWith("error:") && message.text === newest),
  );
}

/**
 * The message a refused turn is drawn after, or null for after the conversation's messages, as the web app finds it
 * (app/src/lib/channels/refused-turns.ts `refusedTurnAnchor`): the newest of the messages it came after
 * (`afterMessageIds`, or `afterMessageId` from a server that says only that) that is held; right after it where it is
 * the very message the turn came after, otherwise at the end of that message's turn, before the person's next message.
 * Its one anchor missing (a message that never reached the thread) drew it below every later turn.
 */
function refusedTurnAnchor(
  turn: RefusedTurn,
  messages: readonly ConversationMessage[],
  held: ReadonlySet<string>,
): string | null {
  const named =
    turn.afterMessageIds && turn.afterMessageIds.length > 0
      ? turn.afterMessageIds
      : turn.afterMessageId !== null
        ? [turn.afterMessageId]
        : [];
  for (const [at, id] of named.entries()) {
    if (!held.has(id)) continue;
    if (at === 0) return id;
    const from = messages.findIndex((message) => message.id === id);
    if (from < 0) return id;
    let end = from;
    while (end + 1 < messages.length) {
      const next = messages[end + 1];
      if (next === undefined || next.role === "person") break;
      end += 1;
    }
    return messages[end]?.id ?? id;
  }
  return null;
}
