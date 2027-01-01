import type { ConversationSummary } from "../api/generated/model";
import { shortWhen } from "../when";
import { ATTENTION_LABEL, type Attention } from "./sections";

/** How much of the last message the preview shows, as the web app's (PREVIEW_TEXT_MAX). */
export const PEEK_TEXT_MAX = 600;

/** What a subthread's long-press preview says, above its menu. */
export type Peek = {
  /** What it waits on the person for, "Working" while a Bot works in it, else when it last changed. */
  status: string;
  title: string;
  /** Its last message, the start of it, with "You · " first when the person said it. Empty when there is none. */
  text: string;
};

/**
 * A SUBTHREAD'S PREVIEW, the pure rule: what holding its row shows above the menu, as the design's phone preview
 * (its Bot, status and last message) and the web app's row preview say it. What it waits on comes first, as the row's
 * line says it; then "Working"; then the time of its last message, as the list's times read.
 */
export function subthreadPeek(
  conversation: Pick<
    ConversationSummary,
    | "lastMessage"
    | "lastMessageBotId"
    | "lastMessagePersonId"
    | "lastMessageIsNotice"
    | "lastMessageAt"
    | "createdAt"
    | "busy"
    | "work"
  >,
  title: string,
  waits: Attention | undefined,
  now = new Date(),
): Peek {
  const working = Boolean(conversation.busy) || conversation.work.length > 0;
  const status = waits
    ? ATTENTION_LABEL[waits]
    : working
      ? "Working"
      : shortWhen(conversation.lastMessageAt ?? conversation.createdAt, now);
  const last = conversation.lastMessage?.trim() ?? "";
  // The person's own: no Bot, no other person, and not a notice OpenBot wrote.
  const byYou =
    Boolean(last) &&
    !conversation.lastMessageBotId &&
    !conversation.lastMessagePersonId &&
    !conversation.lastMessageIsNotice;
  const words = last.slice(0, PEEK_TEXT_MAX);
  return {
    status,
    title,
    text: words ? `${byYou ? "You · " : ""}${words}` : "",
  };
}
