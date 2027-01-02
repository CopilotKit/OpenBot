/**
 * A transcript's messages without the ones a main chat leaves out (`shownWork`), and without the results of the steps
 * those messages took, so no step is left drawn under nothing. The web app's rule (its main chat's hidden-messages),
 * written over any message with an id and a role, so it reads the phone's messages (`ConversationMessage`, whose steps
 * ride inside the message and go with it) as it reads the web app's (whose steps are messages of their own).
 *
 * The same array when nothing is left out, so a conversation outside a main chat costs nothing.
 */
type Line = {
  id: string;
  role: string;
  /** The web app's: the steps an assistant's message took. The phone's is a count, and names nothing. */
  toolCalls?: unknown;
  /** The web app's: the step a tool's message answers. */
  toolCallId?: unknown;
};

function stepIds(toolCalls: unknown): string[] {
  if (!Array.isArray(toolCalls)) return [];
  return toolCalls.flatMap((call: unknown) => {
    const id = (call as { id?: unknown } | null)?.id;
    return typeof id === "string" ? [id] : [];
  });
}

export function withoutHidden<T extends Readonly<Line>>(
  messages: ReadonlyArray<T>,
  hidden: ReadonlySet<string> | undefined,
): ReadonlyArray<T> {
  if (!hidden || hidden.size === 0) return messages;
  const steps = new Set<string>();
  for (const message of messages) {
    if (!hidden.has(message.id) || message.role !== "assistant") continue;
    for (const id of stepIds(message.toolCalls)) steps.add(id);
  }
  return messages.filter(
    (message) =>
      !hidden.has(message.id) &&
      !(
        message.role === "tool" &&
        typeof message.toolCallId === "string" &&
        steps.has(message.toolCallId)
      ),
  );
}
