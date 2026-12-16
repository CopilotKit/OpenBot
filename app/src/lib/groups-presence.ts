import {
  joinConversationPresence,
  leaveConversationPresence,
} from "@/lib/api/generated/conversations/conversations";
import { idempotencyKey, organizationId } from "@/lib/api/request";

/**
 * Saying the person has a shared conversation open, and that they closed it
 * (joinConversationPresence, leaveConversationPresence). Plain functions, as the artifact ones are
 * (`lib/artifacts/presence/mutations.ts`): the page sends them by itself on a timer and as it closes,
 * nobody presses anything, and the answer goes straight to the hook that sent it.
 *
 * Both fail closed. Presence is a courtesy: a missed heartbeat only drops the person from the others'
 * avatars for a moment, and must never break the conversation.
 */

export type ConversationPresent = { personId: string; name: string };

/**
 * Say the person has it open. Who has it open now, or null when that failed; `failed` hears why, so
 * a conversation they were taken out of can say so (`readAgainIfGone`).
 */
export async function joinConversation(
  conversationId: string,
  signal?: AbortSignal,
  failed?: (error: unknown) => void,
): Promise<ConversationPresent[] | null> {
  try {
    const page = await joinConversationPresence(
      organizationId(),
      conversationId,
      { "Idempotency-Key": idempotencyKey() },
      { signal },
    );
    return page.people.map(({ personId, name }) => ({ personId, name }));
  } catch (error) {
    failed?.(error);
    return null;
  }
}

/** Say the person closed it, `keepalive` so it still goes as the page itself closes. */
export async function leaveConversation(conversationId: string): Promise<void> {
  try {
    await leaveConversationPresence(
      organizationId(),
      conversationId,
      { "Idempotency-Key": idempotencyKey() },
      { keepalive: true },
    );
  } catch {
    // The server lets the person go by itself 60 seconds after their last heartbeat.
  }
}
