import type { Message } from "@ag-ui/core";
import { frameBrief, readBrief } from "@openbot/shared/orchestration";
import { readLiveCheckIn } from "@openbot/shared/live-check-in";
import { frameFiring, readFiring } from "@openbot/shared/routine-firing";
import { TURN_ORIGIN_ACTIVITY } from "@openbot/shared/turn-origin";
import type { RefusedTurn } from "./queries";

/** What the screen holds of the conversation the refused turns go back into. */
type Showing = {
  /** Older messages than these are still to load, as the person scrolls back. */
  olderToLoad?: boolean;
  /**
   * The message each refused turn was last seen under at the end of the conversation, by the turn's
   * id. Written here when a turn is drawn last, and read when more has been said since: a page left
   * open keeps the turn where it was. Absent while what is on screen is a copy being replaced.
   */
  lastSeen?: Map<string, string>;
};

/**
 * The conversation as the transcript draws it, with the turns the server refused put back.
 *
 * Nothing of a refused turn reaches the thread: the run was refused before it started. So after a
 * reload the person's message was gone, and the notice that said why with it. The server keeps
 * each refused turn (`listRefusedTurns`), and this puts it back where it was sent:
 *
 * - its message where `placeOf` says, never below a turn that came after it. Refused turns in the
 *   same place go oldest first, and a turn sent after an earlier refused one follows it.
 * - the person's message as a message they sent; what a routine asked as the transcript draws a
 *   routine's turn ("Routine ran." and its instruction, `readFiring`); what a task asked as a
 *   task's brief (sent from the Bot, `readBrief`). Each is framed the way its own turn is when it
 *   does run, so the transcript's own readers draw it.
 * - a message the thread already holds (the live turn, before a reload) is not drawn twice.
 * - the refusal, by the id of the message it answers (`refusals`), drawn under that message. A
 *   turn with no message has its notice under the message it came after.
 * - but not the refusal of a message sent again since, as itself (`askAgain`), once that send
 *   started (`sentAgain`, here) or was answered (anywhere): it is over. A turn that had run before it
 *   was refused (`ranFirst`) keeps its notice: what follows its message is what it got done, not an
 *   answer to a later send.
 */
export function withRefusedTurns(
  messages: readonly Message[],
  turns: readonly RefusedTurn[],
  /** The messages this page sent again as themselves. */
  sentAgain: ReadonlySet<string> = new Set(),
  showing: Showing = {},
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
  /** The messages to draw after each message, by its id, and before the first and after the last. */
  const after = new Map<string, Message[]>();
  const first: Message[] = [];
  const last: Message[] = [];
  const oldestFirst = [...turns].sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt),
  );
  for (const turn of oldestFirst) {
    const id = turn.message?.id ?? `refused-turn:${turn.id}`;
    // One the thread holds itself is where it is; any other goes where it happened.
    const place =
      turn.message !== null && held.has(id)
        ? null
        : placeOf(turn, messages, held, showing);
    if (place === "not-loaded") continue;
    const end = messages.at(-1)?.id;
    if (place === "last" && end !== undefined)
      showing.lastSeen?.set(turn.id, end);
    if (turn.message === null) {
      // Nothing was said: the notice goes under the message the turn came after.
      const under =
        place === "first"
          ? messages[0]?.id
          : place === null || place === "last"
            ? end
            : place.after;
      if (under !== undefined && !refusals.has(under))
        refusals.set(under, turn.detail);
      continue;
    }
    if (place !== null) {
      const drawn: Message = {
        id,
        role: "user",
        content: asked(turn.initiator, turn.message.text),
      };
      if (place === "first") first.push(drawn);
      else if (place === "last") last.push(drawn);
      else after.set(place.after, [...(after.get(place.after) ?? []), drawn]);
      held.add(id);
    }
    if (ranFirst(turn) || !(answered.has(id) || sentAgain.has(id)))
      refusals.set(id, turn.detail);
  }
  const shown: Message[] = [];
  const emit = (message: Message) => {
    shown.push(message);
    for (const next of after.get(message.id) ?? []) emit(next);
  };
  for (const message of [...first, ...messages, ...last]) emit(message);
  return { messages: shown, refusals };
}

const isPersons = (message: Message) => message.role === "user";

/** The refusal's code for a turn that was running when it was cut off. */
const RUN_CUT_OFF = "RUN_CUT_OFF";

/**
 * Whether a refused turn had already run, so the thread may hold its message and part of an answer.
 *
 * MOST REFUSED TURNS NEVER RAN, BUT NOT ALL. A turn whose server went away while it answered, and
 * that can't safely be made again, is kept as refused too; so is one refused as it was carried on
 * after a step or an approval. Taken for a message sent again and answered, such a turn lost its
 * notice, and half an answer read as a whole one.
 *
 * The server says which it was: `afterMessageIds` names the message each run started before the
 * refusal was answering. This turn's own message among them means a run had taken it by then. A
 * message sent again was refused first and ran after, so its refusal doesn't name it.
 */
function ranFirst(turn: RefusedTurn): boolean {
  if (turn.code === RUN_CUT_OFF) return true;
  const id = turn.message?.id;
  return !!id && !!turn.afterMessageIds?.includes(id);
}

/** Where a refused turn goes among the messages on screen. */
type Place =
  /** Right after this message. */
  | { after: string }
  /** Before the conversation's first message. */
  | "first"
  /** After everything: nothing is known to have come after it. */
  | "last"
  /** Among older messages that aren't loaded yet: drawn once they are. */
  | "not-loaded";

/**
 * Where a refused turn is drawn.
 *
 * A TURN THAT DIDN'T HAPPEN NEVER SITS BELOW ONES THAT DID. Found on staging in the key loop, 14 Dec
 * 2026: the one message a refused turn named never reached the thread, so it was drawn after
 * everything, below the later turn that worked. The same happened to a routine whose runs were
 * refused and then allowed: a long conversation opens at its newest page, which held none of the
 * messages before the refusals, so they stayed below every later reply. So the server says both
 * sides of it, the messages the turn came after (`afterMessageIds`, newest first) and the first ones
 * since (`beforeMessageIds`, oldest first), and the turn goes:
 *
 * 1. right after the very message it came after, where that is held;
 * 2. before the turn of the first message since that is held;
 * 3. at the end of the turn of the newest other message it came after: what came between either never
 *    reached the thread or is kept there under another id, and was all part of that turn;
 * 4. after the message it was last seen under, on a page left open while more was said (`lastSeen`);
 * 5. nowhere yet, where it belongs among older messages that aren't loaded;
 * 6. before everything, where something is known to have come since and none of it is held;
 * 7. after everything. A refusal that has just happened is one of these.
 *
 * A server from before `beforeMessageIds` doesn't say what came since. There a turn that names
 * messages, none of them held while older ones are still to load, is taken to be among those.
 */
function placeOf(
  turn: Pick<
    RefusedTurn,
    "id" | "afterMessageId" | "afterMessageIds" | "beforeMessageIds"
  >,
  messages: readonly Message[],
  held: ReadonlySet<string>,
  { olderToLoad, lastSeen }: Showing,
): Place {
  const named =
    turn.afterMessageIds && turn.afterMessageIds.length > 0
      ? turn.afterMessageIds
      : turn.afterMessageId !== null
        ? [turn.afterMessageId]
        : [];
  const newest = named[0];
  if (newest !== undefined && held.has(newest)) return { after: newest };

  const at = new Map(messages.map((message, index) => [message.id, index]));
  const cameAfter = named.find((id) => held.has(id));
  const cameAfterAt = cameAfter === undefined ? -1 : (at.get(cameAfter) ?? -1);

  const since = turn.beforeMessageIds?.find((id) => at.has(id));
  if (since !== undefined) {
    let start = at.get(since) ?? 0;
    // Never above a message it is known to have come after: a watched check-in's turn has no line
    // saying where it starts.
    while (start > cameAfterAt + 1 && !startsATurn(messages[start])) start -= 1;
    const before = messages[start - 1];
    if (before) return { after: before.id };
    return olderToLoad ? "not-loaded" : "first";
  }

  if (cameAfter !== undefined) {
    // A refused message already placed: its turn has nothing more in it.
    if (cameAfterAt < 0) return { after: cameAfter };
    let end = cameAfterAt;
    while (end + 1 < messages.length && !startsATurn(messages[end + 1]))
      end += 1;
    return { after: messages[end]?.id ?? cameAfter };
  }

  const seen = lastSeen?.get(turn.id);
  if (seen !== undefined && at.has(seen)) return { after: seen };

  const overtaken =
    turn.beforeMessageIds === undefined
      ? named.length > 0 && olderToLoad
      : turn.beforeMessageIds.length > 0;
  if (overtaken) return olderToLoad ? "not-loaded" : "first";
  return "last";
}

/**
 * Whether a turn starts at this message: the person's own, or the app's line for one nobody typed (a
 * routine, a goal, a task, a hand-off: `turn-origin.ts`). Read as the person's messages only, a turn
 * was taken to run on through every routine run after it, to the end of the conversation.
 */
const startsATurn = (message: Message | undefined) =>
  message !== undefined &&
  (isPersons(message) ||
    (message.role === "activity" &&
      message.activityType === TURN_ORIGIN_ACTIVITY));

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
