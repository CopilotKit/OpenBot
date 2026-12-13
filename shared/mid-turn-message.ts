/**
 * A MESSAGE THE PERSON SENT WHILE THE BOT WAS WORKING, TAKEN IN AT THE BOT'S NEXT STEP.
 *
 * A person types to a Bot that is mid-turn. The app used to hold the message until the turn ended
 * and send it as the next turn, which on a long job was ten minutes of the Bot heading the wrong
 * way with the correction sitting unread. Now the message is handed to the server, and the server
 * puts it in front of the Bot at the Bot's next step: after the step's tool calls are answered and
 * before the model is asked again. The turn is not stopped; the Bot reads the message and changes
 * course in the same turn. A turn that reaches no further step keeps the message, and the app sends
 * it as the next turn, as before.
 *
 * WHAT THE LEADERS DO (researched 2026-12-08), AND SO WHAT THIS DOES:
 * - Codex CLI: Enter steers. Pending input is drained into the history before the next model request
 *   of the running turn, as the person's own input (openai/codex PR #9077, codex-rs/core turn.rs).
 * - GitHub Copilot SDK: an "immediate" message is injected before the next model request of the
 *   current turn, after a tool call already under way; if the turn ends first it goes to the normal
 *   queue (docs.github.com/en/copilot/how-tos/copilot-sdk/features/steering-and-queueing).
 * - OpenAI Responses API: a steer waits for the current output item and its tool work, then is
 *   prepended to the continuation's input (developers.openai.com/api/docs/guides/steering).
 * - Claude Code: a queued message reaches the model as soon as the running tool calls finish, within
 *   the same turn, as a system reminder beside the next tool result; if the turn ends first it is
 *   sent as the next turn (code.claude.com/docs/en/interactive-mode,
 *   code.claude.com/docs/en/agent-sdk/streaming-vs-single-mode). Claude Desktop the same: "as soon
 *   as the current action completes" (code.claude.com/docs/en/desktop).
 * - Cursor: "at the next ideal time, usually after a tool call" (cursor.com/changelog/1-4).
 *
 * So: at the next model call after the step's tool calls are answered, as a message of the person's
 * placed right after the step's results (for a Claude model that is the same user turn as the tool
 * results, which is where Claude Code puts it), and the next turn when no step comes. Every one of
 * them also keeps a way to interrupt, which here is Send now.
 *
 * WHAT THE MODEL READS, Claude Code's own words for it (quoted in anthropics/claude-code issues
 * #84389, 2026-08-06, and #106871, 2026-11-03), less the sentence that names Claude Code: the
 * person's words inside a system reminder that says they arrived while it worked and that it should
 * carry on. Without that last line a model reads a new message as a new request and ends the turn
 * answering it, which is the stop the person did not ask for.
 *
 * ONLY THE MODEL READS THE WRAPPER. The conversation keeps the person's words as they typed them, so
 * every screen that draws the conversation (the web app, the phone, the messages API, Slack) shows
 * their message and nothing else. The message is known by its id ({@link midTurnMessageId}), and
 * whoever sends the conversation to a model wraps it on the way ({@link forTheModel}).
 */

/** What a message the person sent mid-turn is called in the conversation: this, then its id. */
export const MID_TURN_MESSAGE_PREFIX = "mid-turn-";

/** The conversation's id for the message the person sent mid-turn under `id`. */
export function midTurnMessageId(id: string): string {
  return `${MID_TURN_MESSAGE_PREFIX}${id}`;
}

/** Whether a conversation's message is one the person sent while the Bot worked. */
export function isMidTurnMessage(message: { id?: unknown }): boolean {
  return (
    typeof message.id === "string" &&
    message.id.startsWith(MID_TURN_MESSAGE_PREFIX)
  );
}

/** The id the person's app gave it, from the conversation's id for it. */
export function midTurnIdOf(messageId: string): string | undefined {
  return messageId.startsWith(MID_TURN_MESSAGE_PREFIX)
    ? messageId.slice(MID_TURN_MESSAGE_PREFIX.length)
    : undefined;
}

const OPEN =
  "<system-reminder>\nThe user sent a new message while you were working:\n";
const CLOSE =
  "\n\nAddress the message above as you continue this turn.\n</system-reminder>";

/** The words the model reads for a message the person sent mid-turn. */
export function midTurnNote(words: string): string {
  return `${OPEN}${words}${CLOSE}`;
}

/** The person's own words, from what the model was sent; the words as they were when not wrapped. */
export function midTurnWords(text: string): string {
  return text.startsWith(OPEN) && text.endsWith(CLOSE)
    ? text.slice(OPEN.length, text.length - CLOSE.length)
    : text;
}

/**
 * A conversation as the model is sent it: every message the person sent mid-turn wrapped in the
 * note, once, and every other message as it was. The same array when there is none, so a step that
 * has nothing to wrap costs nothing.
 */
export function forTheModel<
  M extends { id?: unknown; role?: unknown; content?: unknown },
>(messages: M[]): M[] {
  if (!messages.some((message) => isMidTurnMessage(message))) return messages;
  return messages.map((message) =>
    isMidTurnMessage(message) &&
    message.role === "user" &&
    typeof message.content === "string"
      ? { ...message, content: midTurnNote(midTurnWords(message.content)) }
      : message,
  );
}

/**
 * A conversation as it is kept and drawn: every message the person sent mid-turn back to their own
 * words, should a Bot's snapshot hand one back wrapped. The same array when nothing changed.
 */
export function asTheyWrote<
  M extends { id?: unknown; role?: unknown; content?: unknown },
>(messages: M[]): M[] {
  // Read on every step of a long turn: a conversation with none is not copied.
  if (!messages.some((message) => isMidTurnMessage(message))) return messages;
  let changed = false;
  const kept = messages.map((message) => {
    if (
      !isMidTurnMessage(message) ||
      message.role !== "user" ||
      typeof message.content !== "string"
    )
      return message;
    const words = midTurnWords(message.content);
    if (words === message.content) return message;
    changed = true;
    return { ...message, content: words };
  });
  return changed ? kept : messages;
}
