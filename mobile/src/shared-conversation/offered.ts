/**
 * Whether the signed-in person is offered shared conversations: `sharedConversations` on what this OpenBot offers
 * them (getDeployment), as the web app reads it. Absent (a server from before them) or false, the phone shows nothing
 * of them, and a shared conversation somebody else started with the person opens as a plain group.
 *
 * A server that refuses a shared conversation's write as not offered (SHARED_CONVERSATIONS_OFF) has changed its mind
 * since it was read: `noteSharedRefusal` reads it again, so the screens stop offering it.
 */
import { ApiError } from "../api";
import type { Deployment } from "../api/generated/model";
import { queries } from "../queries";
import { readAgain } from "../query-client";
import { useLoad } from "../use-load";

/** The server refuses a shared conversation's operation to a person it isn't offered to. */
export const SHARED_CONVERSATIONS_OFF = "SHARED_CONVERSATIONS_OFF";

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

/** After a refusal as not offered, read the person's offer again so nothing offers it any more. */
export function noteSharedRefusal(error: unknown): void {
  if (error instanceof ApiError && error.code === SHARED_CONVERSATIONS_OFF)
    readAgain(queries.deployment().queryKey);
}
