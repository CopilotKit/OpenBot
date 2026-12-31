/**
 * WHEN A PERSON LOSES A SHARED CONVERSATION, THE PHONE LETS GO OF IT AT ONCE.
 *
 * Taken out (or the conversation deleted), the server says so two ways: the events socket's activity for it carries
 * `deleted`, and every read of it answers 404. Either one is enough. From that moment the screen shows that the person
 * no longer has access, every live follow of a Bot's turn there is closed (the thread gateway doesn't close it for us,
 * so a stream mid-reply would otherwise keep arriving), and what the phone held of it (its lines, people, waits) is
 * dropped. A person added back reads it again as new; the mark goes once a read of it answers.
 *
 * Nothing here imports the phone, so the rule is tested on its own (tests/shared-multiplayer.test.ts).
 */
import type { ConversationMessage } from "../api/generated/model";

type Listener = () => void;
const lost = new Set<string>();
const listeners = new Map<string, Set<Listener>>();

/** The server said this person no longer has the conversation: tell whoever shows it. */
export function markLost(conversationId: string): void {
  lost.add(conversationId);
  for (const listener of [...(listeners.get(conversationId) ?? [])]) {
    try {
      listener();
    } catch (error) {
      console.error(error);
    }
  }
}

/** Whether the server said so since the phone last read it. */
export function wasLost(conversationId: string): boolean {
  return lost.has(conversationId);
}

/** A read of it answered: the person has it (again). */
export function forgetLost(conversationId: string): void {
  lost.delete(conversationId);
}

/** Hear the moment it is lost. Returns how to stop. */
export function onLost(conversationId: string, listener: Listener): () => void {
  const set = listeners.get(conversationId) ?? new Set<Listener>();
  set.add(listener);
  listeners.set(conversationId, set);
  return () => {
    set.delete(listener);
    if (set.size === 0) listeners.delete(conversationId);
  };
}

/** Whether an answer is the server refusing the conversation as not there for this person. */
export function refusedAsGone(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    (error as { status: unknown }).status === 404
  );
}

/** Whether the person has lost the conversation: told on the socket, or a read of it refused. */
export function accessLost(state: {
  told: boolean;
  linesError: unknown;
  conversationError: unknown;
  conversationPending: boolean;
}): boolean {
  return (
    state.told ||
    refusedAsGone(state.linesError) ||
    (refusedAsGone(state.conversationError) && !state.conversationPending)
  );
}

/**
 * The running Bot turns to follow live, oldest first, at most `max`: none at all once the person has lost the
 * conversation, so every follow under way is closed, mid-reply included.
 */
export function turnsToFollow(
  lines: readonly ConversationMessage[],
  gone: boolean,
  max: number,
): ConversationMessage[] {
  if (gone) return [];
  return [...lines]
    .reverse()
    .filter((line) => line.status === "running" && line.runId && line.botId)
    .slice(0, max);
}
