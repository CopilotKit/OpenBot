import type { Message } from "@ag-ui/core";

/**
 * A transcript's messages without the ones a main chat leaves out (`shownWork`), and without the
 * results of the steps those messages took, so no step is left drawn under nothing.
 *
 * The same array when nothing is left out: the transcript is drawn from the array the agent hands it,
 * which the agent mutates in place, so a copy here on every screen would change nothing for today's
 * conversations and cost a list per render.
 */
export function withoutHidden<T extends Readonly<Message>>(
  messages: ReadonlyArray<T>,
  hidden: ReadonlySet<string> | undefined,
): ReadonlyArray<T> {
  if (!hidden || hidden.size === 0) return messages;
  const steps = new Set<string>();
  for (const message of messages) {
    if (!hidden.has(message.id) || message.role !== "assistant") continue;
    for (const call of message.toolCalls ?? []) steps.add(call.id);
  }
  return messages.filter(
    (message) =>
      !hidden.has(message.id) &&
      !(message.role === "tool" && steps.has(message.toolCallId)),
  );
}
