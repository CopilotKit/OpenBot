import type { Message } from "@ag-ui/core";
import { frameBrief, readBrief } from "@openbot/shared/orchestration";
import { readLiveCheckIn } from "@openbot/shared/live-check-in";
import { frameFiring, readFiring } from "@openbot/shared/routine-firing";
import type { RefusedTurn } from "./queries";

/**
 * The conversation as the transcript draws it, with the turns the server refused put back.
 *
 * Nothing of a refused turn reaches the thread: the run was refused before it started. So after a
 * reload the person's message was gone, and the notice that said why with it. The server keeps
 * each refused turn (`listRefusedTurns`), and this puts it back where it was sent:
 *
 * - its message where `refusedTurnAnchor` says, or after the thread's messages where nothing the
 *   turn came after is held. Refused turns after the same message go oldest first, and a turn sent
 *   after an earlier refused one follows it.
 * - the person's message as a message they sent; what a routine asked as the transcript draws a
 *   routine's turn ("Routine ran." and its instruction, `readFiring`); what a task asked as a
 *   task's brief (sent from the Bot, `readBrief`). Each is framed the way its own turn is when it
 *   does run, so the transcript's own readers draw it.
 * - a message the thread already holds (the live turn, before a reload) is not drawn twice.
 * - the refusal, by the id of the message it answers (`refusals`), drawn under that message. A
 *   turn with no message has its notice under the message it came after.
 */
export function withRefusedTurns(
  messages: readonly Message[],
  turns: readonly RefusedTurn[],
): { messages: Message[]; refusals: Map<string, string> } {
  const refusals = new Map<string, string>();
  if (turns.length === 0) return { messages: [...messages], refusals };
  const held = new Set(messages.map((message) => message.id));
  const answered = new Set(
    messages.flatMap((message, at) => {
      const next = messages[at + 1];
      return isPersons(message) && next && !isPersons(next) ? [message.id] : [];
    }),
  );
  /** The messages to draw after each message, by its id; `null` for after the last. */
  const after = new Map<string | null, Message[]>();
  const oldestFirst = [...turns].sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt),
  );
  for (const turn of oldestFirst) {
    const anchor = refusedTurnAnchor(turn, messages, held, isPersons);
    if (turn.message === null) {
      // Nothing was said: the notice goes under the message the turn came after.
      const under = anchor ?? messages.at(-1)?.id;
      if (under !== undefined && !refusals.has(under))
        refusals.set(under, turn.detail);
      continue;
    }
    const id = turn.message.id ?? `refused-turn:${turn.id}`;
    if (!held.has(id)) {
      const drawn: Message = {
        id,
        role: "user",
        content: asked(turn.initiator, turn.message.text),
      };
      after.set(anchor, [...(after.get(anchor) ?? []), drawn]);
      held.add(id);
    }
    // Sent again since, as itself, and answered: the refusal is over (`askAgain`).
    if (!answered.has(id)) refusals.set(id, turn.detail);
  }
  const shown: Message[] = [];
  const emit = (message: Message) => {
    shown.push(message);
    for (const next of after.get(message.id) ?? []) emit(next);
  };
  for (const message of messages) emit(message);
  for (const message of after.get(null) ?? []) emit(message);
  return { messages: shown, refusals };
}

const isPersons = (message: Message) => message.role === "user";

/**
 * The message a refused turn is drawn after, or null for after the thread's messages.
 *
 * NEVER PINNED BELOW LATER TURNS BECAUSE ITS ONE ANCHOR WENT MISSING. Found on staging in the key
 * loop, 14 Dec 2026: "Reply with the word again." failed before its run started, stayed on screen,
 * and went in the next run's body; that run was refused and kept with `afterMessageId` naming the
 * failed copy, which never reached the thread. The refused turn was drawn after everything, below
 * the later working turn, after every reload. So the server says every message the turn came after
 * (`afterMessageIds`, newest first) and the turn goes after the newest the thread holds (`held`, the
 * thread's messages and the refused ones already placed):
 *
 * - right after it where it is the very message the turn came after;
 * - otherwise at the end of that message's turn, before the next message the person sent: what came
 *   between it and the turn either never reached the thread or is kept there under another id (a
 *   reply's stored id can differ from the one streamed), and it was all part of that turn.
 *
 * A server that keeps only `afterMessageId` says that one.
 */
export function refusedTurnAnchor<M extends { id: string }>(
  turn: Pick<RefusedTurn, "afterMessageId" | "afterMessageIds">,
  messages: readonly M[],
  held: ReadonlySet<string>,
  isPersons: (message: M) => boolean,
): string | null {
  const named =
    turn.afterMessageIds && turn.afterMessageIds.length > 0
      ? turn.afterMessageIds
      : turn.afterMessageId !== null
        ? [turn.afterMessageId]
        : [];
  for (const [at, id] of named.entries()) {
    if (!held.has(id)) continue;
    if (at === 0) return id;
    const from = messages.findIndex((message) => message.id === id);
    // A refused message already placed: its turn has nothing more in it.
    if (from < 0) return id;
    let end = from;
    while (end + 1 < messages.length) {
      const next = messages[end + 1];
      if (next === undefined || isPersons(next)) break;
      end += 1;
    }
    return messages[end]?.id ?? id;
  }
  return null;
}

/** What a refused turn asked, framed as its own kind of turn is, so the transcript draws it so. */
function asked(initiator: string, text: string): string {
  // A live check-in's turn is kept framed as it ran, and drawn as one (`readLiveCheckIn`).
  if (readLiveCheckIn(text) !== null) return text;
  if (initiator === "routine")
    return readFiring(text) !== null ? text : frameFiring(text);
  if (initiator === "task")
    return readBrief(text) !== null ? text : frameBrief(text);
  return text;
}
