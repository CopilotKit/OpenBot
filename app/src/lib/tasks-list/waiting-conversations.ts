import type { TaskListEntry } from "@/lib/api/generated/model";
import { groupTasksList } from "./groups";

/**
 * The word a conversation's row starts its waiting line with, by what the entry asks: the button the
 * person will press in the conversation (Allow on an approval card, Answer on a question).
 */
const ASK_VERB: Record<string, string> = {
  approval: "Allow",
  question: "Answer",
  input: "Answer",
  review: "Review",
  retry: "Try again",
};

/**
 * WHAT A CONVERSATION IS WAITING ON THE PERSON FOR, said on its row in Conversations: "Answer: What
 * project are you planning?". From the Needs you group of the Tasks list (`groupTasksList`), the one
 * the Needs you panel lists and counts, so a row and the panel never disagree.
 *
 * Only an entry asked in the conversation itself marks it: an approval, a question, a task wanting
 * input or review, a card a run is stopped on. A Bot's find (`item`) is not: its conversation is
 * where Work on it would start, not something stopped on the person, and it stays in the panel.
 * The first such entry wins, the list being ranked (Now first).
 */
export function waitingLine(
  entries: TaskListEntry[],
  conversationId: string,
): string | null {
  const entry = groupTasksList(entries).needsYou.find(
    (one) => one.kind !== "item" && one.conversationId === conversationId,
  );
  if (!entry) return null;
  const verb = ASK_VERB[entry.ask];
  return verb ? `${verb}: ${entry.title}` : entry.title;
}
