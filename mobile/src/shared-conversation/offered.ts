/**
 * Whether the signed-in person is offered shared conversations: `sharedConversations` on what this OpenBot offers
 * them (getDeployment), as the web app reads it. Absent (a server from before them) or false, the phone shows nothing
 * of them, and a shared conversation somebody else started with the person opens as a plain group.
 *
 * A server that refuses a shared conversation's write as not offered (SHARED_CONVERSATIONS_OFF) has changed its mind
 * since it was read: `noteSharedRefusal` reads it again, so the screens stop offering it. One that refuses it as read
 * only (CONVERSATION_READ_ONLY) has lowered the person's level: the conversations and their people are read again.
 */
import { ApiError } from "../api";
import type { Deployment } from "../api/generated/model";
import { KINDS, queries } from "../queries";
import { readAgain } from "../query-client";
import { useLoad } from "../use-load";
// What a refusal says to read again: the web app's rule, held to it in ./words.ts.
import { sharedRefusalRereads } from "./words";

/** Whether this answer offers the person shared conversations. */
export function sharedOffered(deployment: Deployment | undefined): boolean {
  return deployment?.sharedConversations === true;
}

/**
 * How a conversation opens, as the web app opens it: shared, for a person it is offered to; a group, for two Bots or
 * more, or a shared conversation shown to a person it isn't offered to; else a chat with one Bot.
 */
export function opensAs(
  conversation: { botIds: readonly string[]; shared?: boolean },
  offered: boolean,
): "shared" | "group" | "one" {
  if (conversation.shared === true) return offered ? "shared" : "group";
  return conversation.botIds.length > 1 ? "group" : "one";
}

/** Whether shared conversations are offered to the signed-in person, from the deployment the phone holds. */
export function useSharedOffered(signedIn = true): boolean {
  const deployment = useLoad(queries.deployment(), signedIn);
  return sharedOffered(deployment.data);
}

/**
 * After a refusal, read again what it says has changed, as the web app's `noteSharedRefusal` does: as not offered, the
 * person's offer, so nothing offers it any more; as read only, the conversations and their people, since the person's
 * level was lowered while one was open, so its screens show them as only reading rather than refusing each write anew.
 */
export function noteSharedRefusal(error: unknown): void {
  if (!(error instanceof ApiError)) return;
  const rereads = sharedRefusalRereads(error.code);
  if (rereads.offer) readAgain(queries.deployment().queryKey);
  if (rereads.people) readAgain(KINDS.conversations);
}
