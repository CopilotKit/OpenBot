/**
 * Written by scripts/generate-mobile-shared.ts from shared/shared-conversation-refusals.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * A shared conversation's refusals, by the server's code: what each says to the person and what it says has changed
 * since it was read, said once for the web app (app/src/lib/groups.ts `sharedRefusalSaid`, `noteSharedRefusal`) and
 * OpenBot Mobile (its copy, mobile/src/shared-copy/shared-conversation-refusals.ts, written by
 * scripts/generate-mobile-shared.ts). Each app kept its own, and the phone's had neither a read-only member's refusal
 * nor a full conversation's: it said the server's bare words for both, and kept offering to send after the first.
 *
 * Imports nothing, so the phone's copy is this file word for word.
 */

/** The server refuses a shared conversation's operation to a person it isn't offered to. */
export const SHARED_CONVERSATIONS_OFF = "SHARED_CONVERSATIONS_OFF";
/** The server refuses to start with, or add, a person it doesn't offer shared conversations to. */
export const SHARED_CONVERSATION_PERSON_UNAVAILABLE =
  "SHARED_CONVERSATION_PERSON_UNAVAILABLE";
/** Only the person who asked a Bot may stop that turn, answer its question or approve its action. */
export const CONVERSATION_ONLY_ASKER = "CONVERSATION_ONLY_ASKER";
/**
 * Bot Admin: someone who may only read a shared conversation (its Bot's sharing gives them Read)
 * asked to post, reply, add someone or answer a Bot in it.
 */
export const CONVERSATION_READ_ONLY = "CONVERSATION_READ_ONLY";
/** A shared conversation already holds {@link SHARED_PEOPLE_MAX} people, pending ones included. */
export const CONVERSATION_PEOPLE_LIMIT = "CONVERSATION_PEOPLE_LIMIT";

/** At most this many people are in one shared conversation, pending people included. */
export const SHARED_PEOPLE_MAX = 50;

/**
 * A shared conversation's own sentence for a refusal of its own, by the server's code; undefined for anything else.
 * The refusals that mean "not offered" are a state the person can act on, not an error.
 */
export function sharedRefusalWords(
  code: string | null | undefined,
): string | undefined {
  if (code === SHARED_CONVERSATION_PERSON_UNAVAILABLE)
    return "Shared conversations aren't available to that person yet.";
  if (code === SHARED_CONVERSATIONS_OFF)
    return "Shared conversations aren't available to you right now.";
  if (code === CONVERSATION_ONLY_ASKER)
    return "Only the person who asked that Bot can do this.";
  if (code === CONVERSATION_READ_ONLY)
    return "You can read this conversation, but not post in it.";
  if (code === CONVERSATION_PEOPLE_LIMIT)
    return `A conversation holds at most ${SHARED_PEOPLE_MAX} people. Nobody was added.`;
  return undefined;
}

/**
 * What a refused write says has changed since it was read, so it is read again: the person's offer of shared
 * conversations after SHARED_CONVERSATIONS_OFF, so nothing offers them any more; the conversation's people (and the
 * conversation) after CONVERSATION_READ_ONLY, as the person's level was lowered while it was open, so each screen
 * shows them as only reading at once rather than each write meeting a fresh refusal.
 */
export function sharedRefusalRereads(code: string | null | undefined): {
  offer: boolean;
  people: boolean;
} {
  return {
    offer: code === SHARED_CONVERSATIONS_OFF,
    people: code === CONVERSATION_READ_ONLY,
  };
}
