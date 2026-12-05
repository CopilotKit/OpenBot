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
import {
  asText,
  cutOffStep,
  refusalOf,
  toolResultFailed,
  unofferedTool,
} from "@/lib/plugins/tool-result";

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
   * A conversation's turn: the person's row its line is drawn under, from the moment they send to the
   * answer and after. A task's fold is drawn where its first row is, and has none.
   */
  under?: string;
  /** The Bot has said something after the line's last step: its answer, or what may yet be it. */
  answered?: boolean;
};

export type TurnWorkFolds = {
  /** Each task fold, by the id of the first row it holds, which is where it is drawn. */
  at: Map<string, TurnWork>;
  /** Each conversation turn's line, by the id of the person's row it is drawn under. */
  under: Map<string, TurnWork>;
  /** Every row inside a fold, drawn there and not on its own. */
  inside: Set<string>;
};

/** No folds: a thread that is not a task's. */
export const NO_TURN_WORK: TurnWorkFolds = {
  at: new Map(),
  under: new Map(),
  inside: new Set(),
};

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

function hasVisibleOutcome(item: TranscriptItem): boolean {
  const steps =
    item.kind === "tools" ? item.steps : item.kind === "tool" ? [item] : [];
  return steps.some(({ result, toolCall }) => {
    if (result === undefined) return false;
    return (
      cutOffStep(result) ||
      refusalOf(asText(result)) !== undefined ||
      unofferedTool(result) ||
      toolResultFailed(result) ||
      // A send that sent nothing reads the same whichever of the two tools tried it.
      ((toolCall.function.name.startsWith("computer_") ||
        isSendFileTool(toolCall.function.name)) &&
        readOutcome(result)?.ok === false)
    );
  });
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
  /**
   * A conversation's words on the way fold into its line. Not while the app can't yet tell a card it
   * draws from a step (`useDrawnTool`'s `known`): a picture would read as a step for one render, the
   * words before it would fold, and come back out a render later replaying their arrival.
   */
  foldWords = true,
): TurnWorkFolds {
  const folds: TurnWorkFolds = {
    at: new Map(),
    under: new Map(),
    inside: new Set(),
  };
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
      const work = conversationTurn(
        items,
        start,
        end,
        inFlight,
        waiting,
        foldWords,
      );
      if (!work) return;
      if (work.under !== undefined) folds.under.set(work.under, work);
      for (const row of work.rows) folds.inside.add(row.item.id);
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
  return folds.at.size || folds.under.size ? folds : NO_TURN_WORK;
}

/**
 * A conversation's turn, as one line under the person's message, from the moment they send.
 *
 * ONE LINE, MADE AT SEND, NEVER REBUILT. A turn was drawn one way while the Bot worked ("Thinking",
 * then a line per step, each styled by where it came from) and rebuilt another way once it ended:
 * one "Worked through 2 steps" line that swallowed the steps and moved above what the Bot had said
 * on the way. Filmed from a real run, every frame was plausible and every transition jumped. Now the
 * line is there from the send ("Thinking…"), says what is under way ("Using Google Calendar…"), and
 * ends as what was done, in the same place; the answer is drawn under it.
 *
 * What folds: every step of the work, and what the Bot said before its last step (said on the way,
 * not the answer). What the Bot said after its last step stays out, since it is the answer or may yet
 * be: while the turn runs, its newest words are the answer until a step starts after them, and then
 * they go into the line. What is drawn for the person (a chart, a card, a plan, a question, an
 * approval still waiting, a step that went wrong) stays where it is.
 *
 * A turn that took no step and said nothing yet is still a line while it runs: "Thinking…" is that
 * line, not an element of its own. Once its answer starts with no step taken, it has no line, and
 * its words are drawn where the line was.
 */
function conversationTurn(
  items: readonly TranscriptItem[],
  start: { askId: string; from: number },
  end: number,
  inFlight: boolean,
  waiting: ReadonlySet<string>,
  foldWords: boolean,
): TurnWork | undefined {
  const steps: number[] = [];
  const said: number[] = [];
  for (let index = start.from; index < end; index += 1) {
    const item = items[index];
    if (!item) continue;
    if (item.kind === "text" && item.role === "assistant") said.push(index);
    // A refusal or an issue keeps its place, said where it happened.
    if (hasVisibleOutcome(item)) continue;
    /*
     * Only runs of steps: a call drawn on its own in a conversation is drawn for the person (a
     * card, a chart, a picture, a plan, a change Claude Code made, a command it ran), and stays in
     * view, in its place under the line. Folded at the end, the plan was the turn rebuilt again.
     */
    if (item.kind === "tools" && !waitsOnThePerson(item, inFlight, waiting))
      steps.push(index);
  }
  const lastStep = steps.at(-1) ?? -1;
  const rows: TurnWork["rows"] = [];
  for (let index = start.from; index < end; index += 1) {
    const item = items[index];
    if (!item) continue;
    if (
      steps.includes(index) ||
      (foldWords && index < lastStep && said.includes(index))
    )
      rows.push({ item, index });
  }
  const answered = said.some((index) => index > lastStep);
  // No step and no words yet, while it runs: the line is the turn's "Thinking…".
  if (!rows.length && !(inFlight && !said.length)) return undefined;
  const ask = items[start.from - 1];
  return {
    id: `work:${start.askId}`,
    askId: start.askId,
    rows,
    running: inFlight,
    under: ask?.id,
    answered,
  };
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
