import type { Message } from "@ag-ui/core";
import type { AbstractAgent } from "@copilotkit/react-core/v2";

/**
 * A REPLAYED REPLY IS REBUILT, NEVER ADDED TO A COPY THE SCREEN ALREADY HOLDS.
 *
 * Found in the two-server kill test in WebKit: the server running a turn was killed mid-step,
 * another server carried the turn to its answer, and the page drew that answer twice in one bubble
 * ("…the command gave 1.Slow-step report …: the command gave 1."). The page had read the stored
 * thread, which held the carried run's reply whole, and then joined the thread, which replayed that
 * run from its start. The SDK (`@ag-ui/client` 1.0.5) keeps a message it already holds when a
 * TEXT_MESSAGE_START names it, and adds each TEXT_MESSAGE_CONTENT to the end of what it holds. So
 * the reply went on behind itself. The SDK already does better for a tool call: a TOOL_CALL_START
 * for a call it held before the run starts that call's arguments again. Text and reasoning lack it.
 *
 * Every way a store read can land before a replay hits this (a Bot's turn the conversation list
 * announces, a turn carried on another server, a read-back, a join started later), for every Bot,
 * built-in or connected over AG-UI, since all of them reach the screen through this agent. So the
 * rule lives here, on the agent, and not in the order of each caller's reads and joins:
 *
 * - The first START of a message in a run, for a message the agent already holds, starts its text
 *   again, as the AI SDK's chat does with a resumed stream (it "resets the interrupted response and
 *   rebuilds it from the replay") and as the SDK here does for a tool call. A second START of the
 *   same message in the same run (text, a step, more text under one id) goes on from where it was.
 * - A piece of text the held copy already has at exactly that place is not added again. That is a
 *   join that resumes part way through a reply, after a store read put the whole of it in place.
 *
 * Reasoning messages are kept the same way. Nothing changes for a stream heard live, where what
 * the agent holds is exactly what the events built.
 */
export function rebuildsReplayedMessages(agent: AbstractAgent): () => void {
  /** The text each message's events have built on this agent, start to now. */
  const built = new Map<string, string>();
  /** The messages a START has named in the run going now. */
  const started = new Set<string>();

  const start = (
    messageId: string,
    messages: ReadonlyArray<Readonly<Message>>,
  ) => {
    if (started.has(messageId)) return;
    started.add(messageId);
    built.set(messageId, "");
    const held = messages.find((message) => message.id === messageId);
    if (!held || typeof held.content !== "string" || held.content === "")
      return;
    return {
      messages: messages.map((message) =>
        message.id === messageId ? { ...message, content: "" } : message,
      ) as Message[],
    };
  };

  const content = (messageId: string, delta: string, held: string) => {
    const before = built.get(messageId);
    // A message whose start this agent never heard: the SDK's own way.
    if (before === undefined) return;
    const after = `${before}${delta}`;
    built.set(messageId, after);
    // Exactly what the events built: the stream as heard live.
    if (held === before) return;
    // The held copy already has this piece at this place: not added again.
    if (held.startsWith(after)) return { stopPropagation: true };
  };

  const subscription = agent.subscribe({
    onRunInitialized: () => {
      started.clear();
    },
    onTextMessageStartEvent: ({ event, messages }) =>
      start(event.messageId, messages),
    onReasoningMessageStartEvent: ({ event, messages }) =>
      start(event.messageId, messages),
    onTextMessageContentEvent: ({ event, textMessageBuffer }) =>
      content(event.messageId, event.delta, textMessageBuffer),
    onReasoningMessageContentEvent: ({ event, reasoningMessageBuffer }) =>
      content(event.messageId, event.delta, reasoningMessageBuffer),
  });
  return () => subscription.unsubscribe();
}
