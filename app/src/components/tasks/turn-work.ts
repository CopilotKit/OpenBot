import { isSendFileTool } from "@openbot/shared/send-file";
import { SUBAGENT_TOOL } from "@openbot/shared/subagent";
import { isPlanStep } from "@/components/channels/plan-turns";
import {
  asksThePerson,
  type TranscriptItem,
} from "@/components/channels/tool-activity";
import { isPersonSentMessage } from "@/components/channels/transcript-turns";
import { readOutcome } from "@/lib/computers/activity";
import { sentFileOf } from "@/lib/computers/sent-file";
import { claudeCodeCall } from "@/lib/copilot/coding-calls";

/*
 * A task's thread, read the way dots reads one: what it was asked, one "Worked for 2m" row, and
 * what it came back with. The steps it took and the lines it said on the way fold into that row,
 * which opens to them.
 *
 * Only work folds: a run of tool lines (`tools`), a step the app draws as a card of its own (a
 * command it ran, a file it changed, a page it opened on its computer, a subtask), and what the Bot
 * said before its answer. What is drawn for the person (a chart, a table, an app's card, a
 * question, a request for help, an approval still waiting) stays where it is, because it is either
 * part of the answer or something the person has to act on, and neither may sit behind a
 * disclosure. A turn still running keeps its newest line out, since it may be the answer arriving.
 */

/** One turn's work, folded: where it is drawn, what it answered, and the rows inside it. */
export type TurnWork = {
  /** The row's own key: `work:` and the first folded row's id, kept for the turn's whole life. */
  id: string;
  /** The person's message (or the Bot's brief) the turn answered, as the thread names it. */
  askId: string;
  /** The rows it holds, in order, each with its place among the transcript's items. */
  rows: { item: TranscriptItem; index: number }[];
  /** The turn is still under way. */
  running: boolean;
  /**
   * In a conversation, the row the turn's line is drawn after: the person's message it answers. The
   * line is there from the moment they send, before the Bot has done anything (`TurnLine`).
   */
  afterId?: string;
  /** The Bot's last words in the turn are outside the line, below it: what it came back with. */
  answered?: boolean;
};

export type TurnWorkFolds = {
  /** Each fold, by the id of the first row it holds, which is where it is drawn. */
  at: Map<string, TurnWork>;
  /** A conversation's turn lines, by the id of the person's row each is drawn after. */
  after?: Map<string, TurnWork>;
  /** Every row inside a fold, drawn there and not on its own. */
  inside: Set<string>;
};

/** No folds: a thread that is not a task's. */
export const NO_TURN_WORK: TurnWorkFolds = { at: new Map(), inside: new Set() };

/**
 * Whether a call drawn on its own is a step of the work: Claude Code's own tools, the Bot computer's
 * (but not its requests to the person, nor a file it sent them), an app's call, a subtask. Finished,
 * and asking nothing.
 *
 * A FILE SENT TO THE PERSON IS PART OF THE ANSWER, NOT A STEP. Folded with the rest, the card for
 * the CSV a task made sat behind "Worked for 13s", and the thread showed only the answer's words
 * (found by the end-to-end pass). A send that did not go through is a step like any other.
 */
function isWorkStep(item: Extract<TranscriptItem, { kind: "tool" }>): boolean {
  if (item.result === undefined || asksThePerson(item.result)) return false;
  return isWorkCall(item);
}

/** `isWorkStep`'s question about the call alone, answered or not. */
function isWorkCall(item: Extract<TranscriptItem, { kind: "tool" }>): boolean {
  const { name, arguments: args } = item.toolCall.function;
  if (isSendFileTool(name) && sentFileOf(readOutcome(item.result)))
    return false;
  if (name.startsWith("mcp__") || name === SUBAGENT_TOOL) return true;
  // A Bot's plan is how the work went, folded with it once the answer is in.
  if (isPlanStep(item)) return true;
  if (name.startsWith("computer_"))
    return !name.startsWith("computer_request_");
  return claudeCodeCall(name, args);
}

/**
 * Whether a run of tool lines still waits on the person: a step held for their approval (`waiting`,
 * the approval inbox's open requests by tool call; its card is drawn under the run's line), a step
 * with no answer in a turn that is over, and a step whose answer asks them to connect or consent.
 * Any of these stays out of the fold, card and all. FOUND BY THE APPROVALS JOURNEYS: a payment's
 * approval card folded into "Worked for 5s", so the thread showed nothing to answer, in a task's
 * turn and in a turn the person typed into the thread alike.
 */
function waitsOnThePerson(
  item: Extract<TranscriptItem, { kind: "tools" }>,
  inFlight: boolean,
  waiting: ReadonlySet<string>,
): boolean {
  return item.steps.some(
    (step) =>
      waiting.has(step.toolCall.id) ||
      (step.result === undefined && !inFlight) ||
      asksThePerson(step.result),
  );
}

function isPersons(item: TranscriptItem): boolean {
  return (
    (item.kind === "text" && isPersonSentMessage(item.role, item.text)) ||
    item.kind === "attachments"
  );
}

/**
 * The folds of a task thread's turns. `running` says the last turn is still under way: the person's
 * browser is streaming it, or the task reads Working. `waiting` is the tool calls held for the
 * person's approval (`useWaitingToolCalls`).
 */
export function foldTurnWork(
  items: readonly TranscriptItem[],
  running: boolean,
  waiting: ReadonlySet<string> = new Set(),
  scope: "task" | "conversation" = "task",
  /** A conversation's turns watched while they ran on this page, by the person's message. */
  watched: ReadonlySet<string> = new Set(),
): TurnWorkFolds {
  const folds: TurnWorkFolds = { at: new Map(), inside: new Set() };
  // Where each turn starts: just after what the person (or the brief) said.
  const starts: { askId: string; at: number; from: number }[] = [];
  items.forEach((item, index) => {
    if (!isPersons(item)) return;
    const previous = starts.at(-1);
    // A caption and its files are one ask: the turn answers the text, when there is text.
    if (previous && previous.from === index) {
      if (item.kind === "text") previous.askId = item.id;
      previous.from = index + 1;
      return;
    }
    starts.push({ askId: item.id, at: index, from: index + 1 });
  });
  starts.forEach((start, turn) => {
    const end = starts[turn + 1]?.at ?? items.length;
    const inFlight = running && turn === starts.length - 1;
    if (scope === "conversation") {
      foldConversationTurn(
        items,
        start,
        end,
        inFlight,
        waiting,
        folds,
        watched.has(start.askId),
      );
      return;
    }
    const said: number[] = [];
    for (let index = start.from; index < end; index += 1) {
      const item = items[index];
      if (item?.kind === "text" && item.role === "assistant") said.push(index);
    }
    // What it came back with: its last line, once the turn is over; while it runs, the newest line
    // only when it is the newest row, since that may be the answer arriving.
    const answer = inFlight
      ? said.at(-1) === end - 1
        ? end - 1
        : -1
      : (said.at(-1) ?? -1);
    const rows: TurnWork["rows"] = [];
    for (let index = start.from; index < end; index += 1) {
      const item = items[index];
      if (!item || index === answer) continue;
      // The plan stays in view while its turn runs: it is how the person sees how far along it is.
      if (inFlight && isPlanStep(item)) continue;
      if (
        (item.kind === "tools" && !waitsOnThePerson(item, inFlight, waiting)) ||
        (item.kind === "tool" && isWorkStep(item)) ||
        (item.kind === "text" && item.role === "assistant")
      )
        rows.push({ item, index });
    }
    const first = rows[0];
    if (!first) return;
    const work: TurnWork = {
      id: `work:${first.item.id}`,
      askId: start.askId,
      rows,
      running: inFlight,
    };
    folds.at.set(first.item.id, work);
    for (const row of rows) folds.inside.add(row.item.id);
  });
  return folds.at.size || folds.after?.size ? folds : NO_TURN_WORK;
}

/**
 * Whether a row of a conversation's turn goes in its line: a step of the work, or what the Bot said
 * on the way (`fold`); a plan, which keeps its own place and changes nothing (`skip`); or something
 * drawn for the person, a chart, a card, a question, which stays in view, and ends what the line
 * holds there (`stop`): anything after it is drawn as it happened, below it, so nothing is ever
 * drawn above something that happened before it.
 */
function inConversationLine(
  item: TranscriptItem,
  inFlight: boolean,
  waiting: ReadonlySet<string>,
): "fold" | "skip" | "stop" {
  if (item.kind === "tools")
    return waitsOnThePerson(item, inFlight, waiting) ? "stop" : "fold";
  if (item.kind === "tool") {
    if (isPlanStep(item)) return "skip";
    if (waiting.has(item.toolCall.id) || asksThePerson(item.result))
      return "stop";
    // A step still under way is work while its turn runs: it is in the line from its first frame.
    const work =
      item.result === undefined
        ? inFlight && isWorkCall(item)
        : isWorkStep(item);
    return work ? "fold" : "stop";
  }
  return item.kind === "text" && item.role === "assistant" ? "fold" : "stop";
}

/*
 * A CONVERSATION'S TURN, ONE LINE FROM SEND TO DONE. Its line is made when the person sends, under
 * their message, and is never moved or rebuilt: "Thinking…", then the step under way, then "Worked
 * through 2 steps". While the turn runs it is open, and each step and each thing the Bot says on the
 * way is added under it in order. The Bot's newest words stay out, below it, since they may be its
 * answer; when a next step starts they join the line, where they already were. When the turn ends,
 * the line folds up over what it holds, and the answer is what is left under it.
 */
function foldConversationTurn(
  items: readonly TranscriptItem[],
  start: { askId: string; from: number },
  end: number,
  inFlight: boolean,
  waiting: ReadonlySet<string>,
  folds: TurnWorkFolds,
  /** Watched while it ran: a turn with no steps keeps its line a moment more, to fold it away. */
  watched: boolean,
): void {
  const rows: TurnWork["rows"] = [];
  let cut = end;
  for (let index = start.from; index < end; index += 1) {
    const item = items[index];
    if (!item) continue;
    const verdict = inConversationLine(item, inFlight, waiting);
    if (verdict === "skip") continue;
    if (verdict === "stop") {
      cut = index;
      break;
    }
    rows.push({ item, index });
  }
  // The Bot's words just before what stays in view, or its newest: its answer, or what introduces it.
  const last = rows.at(-1);
  const trailing =
    last !== undefined &&
    last.index === cut - 1 &&
    last.item.kind === "text" &&
    last.item.role === "assistant";
  if (trailing) rows.pop();
  // Its answer is outside the line: its newest words, or words after what stays in view (a file it
  // sent, then "Here it is"), so the line folds over the work and leaves the card and the words.
  const answered =
    trailing ||
    items
      .slice(cut, end)
      .some((item) => item.kind === "text" && item.role === "assistant");
  const after = items[start.from - 1];
  /*
   * A FINISHED TURN WITH NO WORDS AFTER ITS WORK HAS NO LINE. Read back, its steps and what it said
   * are drawn as they happened, each on its own, the issues among them in view: with no answer under
   * it, a folded line would leave nothing to read, and an open one says nothing its rows don't.
   */
  if (!after || (!inFlight && (!answered || (!rows.length && !watched))))
    return;
  const work: TurnWork = {
    id: `work:${start.askId}`,
    askId: start.askId,
    rows,
    running: inFlight,
    afterId: after.id,
    answered,
  };
  folds.after ??= new Map();
  folds.after.set(after.id, work);
  for (const row of rows) folds.inside.add(row.item.id);
}

/** How many steps a fold holds: each tool call in it, a run of them counted call by call. */
export function stepsIn(work: TurnWork): number {
  return work.rows.reduce(
    (count, { item }) =>
      count +
      (item.kind === "tools"
        ? item.steps.length
        : item.kind === "tool"
          ? isPlanStep(item)
            ? 0
            : 1
          : 0),
    0,
  );
}
