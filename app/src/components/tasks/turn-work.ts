import { isSendFileTool } from "@openbot/shared/send-file";
import { SUBAGENT_TOOL } from "@openbot/shared/subagent";
import { subtaskEnding } from "@openbot/shared/subtask-ending";
import {
  TURN_ORIGIN_ACTIVITY,
  turnOfOriginMessage,
} from "@openbot/shared/turn-origin";
import {
  type GuideCall,
  isGuideTheBotFollowed,
  isGuideTheBotReplaced,
  isLookupCard,
} from "@/components/channels/lookup-cards";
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
};

export type TurnWorkFolds = {
  /** Each fold, by the id of the first row it holds, which is where it is drawn. */
  at: Map<string, TurnWork>;
  /** Every row inside a fold, drawn there and not on its own. */
  inside: Set<string>;
};

/** No folds: a thread that is not a task's. */
export const NO_TURN_WORK: TurnWorkFolds = { at: new Map(), inside: new Set() };

/**
 * Whether a call drawn on its own is a step of the work: Claude Code's own tools, the Bot computer's
 * (but not its requests to the person, nor a file it sent them), a subtask, a plan. Finished, and
 * asking nothing.
 *
 * A FILE SENT TO THE PERSON IS PART OF THE ANSWER, NOT A STEP. Folded with the rest, the card for
 * the CSV a task made sat behind "Worked for 13s", and the thread showed only the answer's words
 * (found by the end-to-end pass). A send that did not go through is a step like any other.
 *
 * A CARD DRAWN FOR THE PERSON IS PART OF THE ANSWER TOO, whichever Bot called its tool. Every call
 * the app draws as a plain line is already in a run of lines (`tools`, from `groupToolSteps`), so a
 * call that stands alone here is one the app draws itself: a guide, a settings or Routines card, an
 * app's access card, a chart, a picture. Only the cards that show how the work went (a command and
 * its terminal, a file changed, a page opened on the Bot's computer, a subtask, a plan) are steps.
 * FOUND IN DOGFOODING: asked "how do I import from ChatGPT?", General Assistant drew the guide card
 * with the steps and "Open Import", and once it answered the card was inside the closed "OpenBot
 * settings worked through 1 step" line, under words that said "The steps are on the card". Every app
 * call alone used to count as a step here. Claude and ChatGPT draw an app's card in the conversation
 * above the words that follow it, and Cursor called its MCP widgets hidden in "Worked for" a bug.
 *
 * BUT A LOOKUP THE BOT DID FOR ITSELF IS A STEP, card and all (`isLookupCard`): its Bots, its
 * settings, a docs search, a list it read before acting. Only the card made to show the person
 * something (a guide, the models to pick from), a change, and a question for them stay in view.
 */
function isWorkStep(item: Extract<TranscriptItem, { kind: "tool" }>): boolean {
  if (item.result === undefined || asksThePerson(item.result)) return false;
  const { name, arguments: args } = item.toolCall.function;
  if (isSendFileTool(name) && sentFileOf(readOutcome(item.result)))
    return false;
  if (name === SUBAGENT_TOOL) return true;
  if (isLookupCard(name, item.result)) return true;
  // A Bot's plan is how the work went, folded with it once the answer is in.
  if (isPlanStep(item)) return true;
  if (name.startsWith("computer_"))
    return !name.startsWith("computer_request_");
  return claudeCodeCall(name, args);
}

/** The tool calls among `items[from..to)`, in order: drawn alone or in a run of lines. */
function callsBetween(
  items: readonly TranscriptItem[],
  from: number,
  to: number,
): GuideCall[] {
  return items
    .slice(from, to)
    .flatMap((item) =>
      item.kind === "tool" ? [item] : item.kind === "tools" ? item.steps : [],
    )
    .map(({ toolCall, result }) => ({ ...toolCall.function, result }));
}

/**
 * Whether a call drawn as a card is a guide the Bot read for itself: it went on to do the job, or
 * asked again and answered from the later one.
 */
function isGuideForTheBot(
  item: Extract<TranscriptItem, { kind: "tool" }>,
  later: readonly GuideCall[],
): boolean {
  const call = { ...item.toolCall.function, result: item.result };
  return (
    isGuideTheBotFollowed(
      call.name,
      call.result,
      later.map(({ name }) => name),
    ) || isGuideTheBotReplaced(call, later)
  );
}

/**
 * Whether a run of tool lines still waits on the person, or holds their answer: a step held for their
 * approval or one they answered (`waiting`, the approvals by tool call; its card, or its "Allowed
 * once" line, is drawn under the run's line, `useWaitingToolCalls`), a step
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

/*
 * A TURN NOBODY TYPED STARTS AT ITS ORIGIN LINE. Work on it sends the Bot the item as its run's
 * instruction and keeps nothing in the person's name (David, 2026-12-08), so a task's thread opens
 * with the app's line naming the item, then the Bot's work. The turn answered that instruction, as
 * the server names it, and the line is written under that turn's name.
 */
function originTurn(item: TranscriptItem): string | null {
  if (
    item.kind !== "activity" ||
    item.message.activityType !== TURN_ORIGIN_ACTIVITY
  )
    return null;
  return turnOfOriginMessage(item.id) ?? item.id;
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
    /*
     * A SUBTASK OPENBOT DIDN'T START IS NOT AN ISSUE (EBNX14): its own limit or rule, not a step that
     * went wrong, so it folds with the rest of the work: Claude Code's subagent panel lists only
     * subagents that ran (code.claude.com/docs/en/sub-agents). A real block still stays in view.
     */
    if (
      toolCall.function.name === SUBAGENT_TOOL &&
      subtaskEnding(asText(result)).kind === "not-started"
    )
      return false;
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
   * The last turn is going now. A failed conversation turn is folded as one still going is, with no
   * answer to stand out (`running`), but once it has ended its line says what it did, never "Thinking".
   */
  live: boolean = running,
): TurnWorkFolds {
  const folds: TurnWorkFolds = { at: new Map(), inside: new Set() };
  // Where each turn starts: just after what the person (or the brief) said.
  const starts: { askId: string; at: number; from: number }[] = [];
  items.forEach((item, index) => {
    const origin = originTurn(item);
    if (origin !== null) {
      starts.push({ askId: origin, at: index, from: index + 1 });
      return;
    }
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
    const said: number[] = [];
    for (let index = start.from; index < end; index += 1) {
      const item = items[index];
      if (item?.kind === "text" && item.role === "assistant") said.push(index);
    }
    // What it came back with: its last line, once the turn is over; while it runs, the newest line
    // only when it is the newest row, since that may be the answer arriving. A conversation's turn
    // still running has no answer yet: what the Bot says is its thinking, drawn on its line.
    const answer = inFlight
      ? scope === "conversation"
        ? -1
        : said.at(-1) === end - 1
          ? end - 1
          : -1
      : (said.at(-1) ?? -1);
    // A finished conversation turn with no last words of its own leaves its work in view.
    if (scope === "conversation" && !inFlight && answer === -1) return;
    const rows: TurnWork["rows"] = [];
    for (let index = start.from; index < end; index += 1) {
      const item = items[index];
      if (!item || index === answer) continue;
      // The plan stays in view while its turn runs: it is how the person sees how far along it is.
      if (inFlight && isPlanStep(item)) continue;
      // Keep existing refusal and issue notices at their original place in conversation replies.
      if (scope === "conversation" && hasVisibleOutcome(item)) continue;
      // A conversation's subtasks stay rows of their own while its turn runs: the person follows them.
      if (
        scope === "conversation" &&
        inFlight &&
        item.kind === "tools" &&
        item.steps.every(
          (step) => step.toolCall.function.name === SUBAGENT_TOOL,
        )
      )
        continue;
      if (
        // A line the Bot said about its work (its progress update) is a status line of the work,
        // folded with its steps: never its answer (`toVisibleChatItems`).
        item.kind === "progress" ||
        (item.kind === "tools" && !waitsOnThePerson(item, inFlight, waiting)) ||
        (item.kind === "tool" &&
          (isWorkStep(item) ||
            isGuideForTheBot(item, callsBetween(items, index + 1, end))) &&
          !waiting.has(item.toolCall.id))
      )
        rows.push({ item, index });
    }
    /*
     * WHAT THE BOT WRITES TO THE PERSON IS NEVER FOLDED AWAY: ONLY ITS STEPS FOLD. In a conversation
     * and in a task's thread alike, every word the Bot said stays in view, in the order it said it,
     * while its turn runs and once it is over, and each run of steps between its words is a line of
     * its own, where it ran. A task's thread used to fold what the Bot said before its last words into
     * its "Worked for" row, as dots does, which hid an answer written before a later step there too.
     *
     * FOUND IN DOGFOODING: asked to total three receipts with a skill's script, a Bot wrote "Total:
     * 22.85 (12.50 + 7.25 + 3.10)", ran two more commands, said it would look for the script, read the
     * skill again, and the turn ended there; the total was folded with the steps. FOUND AGAIN IN THE
     * PARITY RUNS (EA PX-01, 12 Dec 2026): a Bot wrote its whole answer, read one source again and
     * ended on a one-paragraph correction; the correction was taken for the answer and the answer was
     * folded into "Worked through 12 steps". Both came from one rule: the Bot's words between steps
     * folded into its line as thinking, and only its last words stood out. A model doesn't mark which
     * words are its answer, so any of them may be.
     *
     * The leaders keep a reply's words in view and fold the tool activity: Claude Code shows the text
     * between tool calls in the conversation, and text folded under a tool group or hidden by a later
     * tool call is filed as a bug there; Cursor folds completed tool activity into "Worked for"; Codex
     * users ask for commentary to stay visible after the final answer (read 12 Dec 2026).
     */
    {
      let run: TurnWork["rows"] = [];
      const runs: TurnWork["rows"][] = [];
      for (const row of rows) {
        const previous = run.at(-1);
        // Words between two steps end one line and start the next.
        if (
          previous &&
          said.some((at) => at > previous.index && at < row.index)
        ) {
          runs.push(run);
          run = [];
        }
        run.push(row);
      }
      if (run.length > 0) runs.push(run);
      runs.forEach((steps, at) => {
        const [head] = steps;
        const tail = steps.at(-1);
        if (!head || !tail) return;
        const work: TurnWork = {
          id: `work:${head.item.id}`,
          askId: start.askId,
          rows: steps,
          // Only the newest line of a turn still running is under way, until the Bot speaks after it.
          running:
            inFlight &&
            live &&
            at === runs.length - 1 &&
            !said.some((index) => index > tail.index),
        };
        folds.at.set(head.item.id, work);
        for (const row of steps) folds.inside.add(row.item.id);
      });
    }
  });
  return folds.at.size ? folds : NO_TURN_WORK;
}

/**
 * Where a finished reply's actions (Copy) are drawn when its turn ends on a line of steps after its
 * last words: by the id that line is drawn at, the id of the reply's last words, which `replyCopies`
 * keys it on. A reply whose turn ends on words, or on anything but such a line, is not in it.
 *
 * AT THE END OF THE TURN, AS CLAUDE AND CHATGPT PUT IT. A turn that ends on steps keeps its words in
 * view with a line for each run of steps between them (`foldTurnWork`), and the toolbar under its
 * last words then sat mid-turn, with "Worked through 1 step" under it.
 */
export function actionsAfterSteps(
  items: readonly TranscriptItem[],
  replies: ReadonlyMap<string, string>,
  folds: TurnWorkFolds,
): Map<string, string> {
  const after = new Map<string, string>();
  if (folds.at.size === 0) return after;
  for (const id of replies.keys()) {
    const at = items.findIndex((item) => item.id === id);
    if (at < 0) continue;
    // The turn's last row: the one before the next ask, or the end.
    let end = at + 1;
    while (end < items.length) {
      const item = items[end];
      if (item && (isPersons(item) || originTurn(item) !== null)) break;
      end += 1;
    }
    const last = items[end - 1];
    if (!last || end - 1 === at || !folds.inside.has(last.id)) continue;
    for (const [anchor, work] of folds.at)
      if (
        (work.rows[0]?.index ?? -1) > at &&
        work.rows.some((row) => row.item.id === last.id)
      )
        after.set(anchor, id);
  }
  return after;
}

/**
 * Where a finished reply's actions are drawn when its turn ends on a card after its last words: by
 * the card's row id, the id of the reply's last words. The same rule as `actionsAfterSteps`, for a
 * card: found in dogfooding (11 Dec 2026), "Here's your morning brief." had Copy under it, and the
 * brief's card under that, so the toolbar sat between a line and the card it introduces. Only a
 * turn whose rows after its words are all cards drawn in view (not folded into a line of steps).
 */
export function actionsAfterCards(
  items: readonly TranscriptItem[],
  replies: ReadonlyMap<string, string>,
  folds: TurnWorkFolds,
): Map<string, string> {
  const after = new Map<string, string>();
  for (const id of replies.keys()) {
    const at = items.findIndex((item) => item.id === id);
    if (at < 0) continue;
    let end = at + 1;
    while (end < items.length) {
      const item = items[end];
      if (item && (isPersons(item) || originTurn(item) !== null)) break;
      end += 1;
    }
    if (end - 1 === at) continue;
    const rest = items.slice(at + 1, end);
    if (
      rest.every(
        (item) =>
          (item.kind === "tool" || item.kind === "tools") &&
          !folds.inside.has(item.id),
      )
    ) {
      const last = rest.at(-1);
      if (last) after.set(last.id, id);
    }
  }
  return after;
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
