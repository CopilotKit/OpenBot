/**
 * The turns the server refused, put back in the conversation as the web app puts them (app/src/lib/channels/
 * refused-turns.ts): the person's message, where it isn't among the messages read, after the message it came after, and
 * under it the server's sentence for why nothing answered. A turn with nothing said puts its sentence under the message
 * it came after. Without this, a refused message was gone after a reload with no reason given.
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
    const anchor =
      turn.afterMessageId !== null && held.has(turn.afterMessageId)
        ? turn.afterMessageId
        : null;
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
