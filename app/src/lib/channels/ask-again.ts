import type { Message } from "@ag-ui/core";
import type { RefusedTurn } from "./queries";
import { turnDidWork } from "./turn-did-work";

/** The words of a person's message: its text, or the text parts beside its files. */
export function wordsOf(message: Message): string {
  if (typeof message.content === "string") return message.content;
  if (!Array.isArray(message.content)) return "";
  return message.content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n");
}

/**
 * What one press sends once an AI connection that stopped a turn works again, so nobody types their
 * message a second time and no step runs twice.
 *
 * - `send`: the turn was refused before it ran. Nothing of it is in the thread (`withRefusedTurns`),
 *   so the very message goes again: its words, its skill, its files, under its own id, which is how
 *   the server knows a second copy of it from another tab and refuses that one.
 * - `continue`: the turn did something first. Sent again it would repeat what already ran, writes
 *   included, so the Bot is asked to carry on, with all it did in front of it.
 *
 * Undefined where neither is right: a turn that failed before it did anything is sent again from
 * its own notice's Try again (one that never began, from the words back in the message box; one the
 * server began, as the same message run again, `tryTurnAgain` in channel-chat.tsx); a message this
 * tab doesn't hold whole may have had files (`refusedMessageKept`); a routine's or a task's turn
 * isn't the person's to send.
 */
export type AskAgain = {
  kind: "send" | "continue";
  text: string;
  /** The message the turn was for. */
  messageId: string;
  /** The refused message, whole, for `send`. */
  message?: Message;
  /** The server's record says this turn was refused because its AI connection had stopped. */
  stoppedConnection: boolean;
};

/** The refusal's code for a run its AI connection couldn't serve. */
const CONNECTION_STOPPED = "AI_CONNECTION_STOPPED";

export function askAgain({
  messages,
  refusals,
  refusedTurns,
  ended,
  carryOn,
  kept,
}: {
  /** The conversation as it is drawn, refused turns included. */
  messages: readonly Message[];
  /** The refusals by the message each one answered. */
  refusals: ReadonlyMap<string, string>;
  refusedTurns: readonly RefusedTurn[];
  /** The last turn ran and ended without an answer. */
  ended: boolean;
  /** What asks the Bot to carry on. */
  carryOn: string;
  /** A refused message whole, where this tab holds it (`refusedMessageKept`). */
  kept: (id: string) => Message | undefined;
}): AskAgain | undefined {
  const at = messages.findLastIndex((message) => message.role === "user");
  const asked = messages[at];
  if (!asked) return undefined;
  if (ended) {
    const before = new Set(messages.slice(0, at + 1).map(({ id }) => id));
    return turnDidWork(messages, before)
      ? {
          kind: "continue",
          text: carryOn,
          messageId: asked.id,
          stoppedConnection: false,
        }
      : undefined;
  }
  // A later turn got past the refusal: there is nothing left to send again.
  if (!refusals.has(asked.id) || at !== messages.length - 1) return undefined;
  const record = refusedTurns.find(
    (turn) => (turn.message?.id ?? `refused-turn:${turn.id}`) === asked.id,
  );
  if (record && record.initiator !== "person") return undefined;
  const message = kept(asked.id);
  if (!message) return undefined;
  return {
    kind: "send",
    text: wordsOf(message),
    messageId: asked.id,
    message,
    stoppedConnection: record?.code === CONNECTION_STOPPED,
  };
}
