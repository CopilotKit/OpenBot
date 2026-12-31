/**
 * WHERE A CONVERSATION SITS, in the new design: a Bot's main chat, one of its subthreads, or neither (today's chats,
 * groups, a task's own conversation). Read from the server's own fields (`main`, `originConversationId`, `driver`,
 * `tookOver`, `run`), never from a name or the address it was opened at. A server from before main chats sends none of
 * them, and every conversation is neither: the screen is today's.
 */
import type { Conversation } from "../api/generated/model";
import type { DrivenChat } from "./driver";
import { driverOf } from "./driver";
import type { ChatPlace } from "./send-scope";

/** The fields of a conversation this reads, as getConversation and the lists give them. */
export type PlacedConversation = Pick<
  Conversation,
  "botIds" | "main" | "originConversationId" | "driver" | "tookOver" | "run"
>;

/** A main chat or a subthread, with its lead Bot first; null for anything else. */
export function chatPlaceOf(
  conversation: PlacedConversation,
): ChatPlace | null {
  const lead = conversation.botIds[0];
  if (lead === undefined) return null;
  if (conversation.main === true) return { kind: "main", lead };
  if (conversation.originConversationId)
    return {
      kind: "subthread",
      lead,
      partners: conversation.botIds.slice(1),
    };
  return null;
}

/** Who drives it and the run it is in, as `driver.ts` reads them. */
export function drivenChat(conversation: PlacedConversation): DrivenChat {
  return {
    main: conversation.main === true,
    driver: driverOf(conversation.driver),
    tookOver: conversation.tookOver === true,
    run:
      typeof conversation.run === "number" && conversation.run >= 0
        ? conversation.run
        : 0,
  };
}
