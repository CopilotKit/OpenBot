import { createContext, useContext } from "react";
import { SUBAGENT_TOOL } from "@openbot/shared/subagent";
import {
  CUT_OFF_ANSWER,
  CUT_OFF_SENTENCE,
  cutOffStep,
} from "@/lib/plugins/tool-result";

/**
 * WHAT A CUT-OFF STEP SAYS HAPPENED TO IT: the step says what happened to it.
 *
 * A step that was under way when its run was cut off has no result of its own (`cutOffStep`). Cut
 * off by nobody's choice (the server restarted, the run crashed), it reads "interrupted", and its
 * Bot carried on. Cut off by the person's own Stop, it reads "Stopped", the same word as the job it
 * belonged to, and nothing carried on. Cut off by the person taking the job over, it reads "held":
 * nothing ended, and once they hand it back the job carries on. Derived on read, from the job's state
 * (`stoppedByYou`, `jobHeld`) and the steps its server says a take over cut (`heldSteps`), never
 * stored on the step.
 *
 * SEEN IN REAL USE: a command a take over cut read "Stopped" while the job was held,
 * and "interrupted" once the job had carried on and finished, though nobody stopped it and nothing
 * was lost. A take over is a pause the person chose, as ChatGPT agent's is (it pauses while the person
 * has taken over, and picks the task up when they hand it back).
 *
 * Once they hand it back, the step they cut reads "You took over here" ("took-over"), with no Held
 * mark: the hold is over, and the job's other surfaces say "You took over" for the same moment. The
 * Bot's next step is a new call, with its own ending. SEEN ON STAGING (1.5): after Hand back and a
 * reload, the old step still read "Run a command, held" with its Held badge, under "You handed this
 * back".
 */
export type CutOffWord = "interrupted" | "stopped" | "held" | "took-over";

/**
 * The person stopped the job this conversation's work belongs to. Set by the conversation's screen
 * from the job's state; read by each row of steps (`ToolRow`), which applies it to its own steps
 * only when they are in the conversation's latest turn, the one the Stop cut off.
 */
export const JobStoppedByYou = createContext(false);

/**
 * The job this conversation's work belongs to, as far as a take over goes: whether the person holds
 * it now (`jobHeld`), and the steps a take over cut in it (`heldSteps`), by their call ids. A row of
 * steps holding one of those says "held" for good; a cut step in the latest turn says it while the
 * job is held. Once it is handed back (`now` false), a step the take over cut says "You took over
 * here".
 */
export type JobHeld = { now: boolean; steps: ReadonlySet<string> };

/** A conversation whose job no take over holds or cut: one value, so the context never changes for it. */
export const NOT_HELD: JobHeld = { now: false, steps: new Set() };

export const JobHeldSteps = createContext<JobHeld>(NOT_HELD);

/**
 * A STEP THE JOB'S RECORD NAMES AS CUT IS CUT, WHATEVER CAME BACK FOR IT. The server names the calls
 * a take over cut (`heldSteps`) from what the run left without a real answer; a row drawing one reads
 * it as cut off, in the job's word (`cutOffWordFor`: held), never as the answer its thread holds for
 * it, whichever Bot ran it and whatever its runtime wrote there. FOUND ON STAGING (1.5): a stock
 * AG-UI Bot's step a take over cut opened to its stop closer, raw JSON, with no Held mark, live and
 * after a reload, where the built-in Bot's command read held. A subtask keeps its own answer: its row
 * reads its own ending from it (shared/subtask-ending.ts).
 */
export function cutWhereHeld<
  Step extends {
    result?: string;
    toolCall: { id: string; function: { name: string } };
  },
>(steps: Step[], held: ReadonlySet<string>): Step[] {
  const cut = (step: Step) =>
    held.has(step.toolCall.id) &&
    step.result !== undefined &&
    step.toolCall.function.name !== SUBAGENT_TOOL &&
    !cutOffStep(step.result);
  if (held.size === 0 || !steps.some(cut)) return steps;
  return steps.map((step) =>
    cut(step) ? { ...step, result: CUT_OFF_ANSWER } : step,
  );
}

/**
 * The word for a row's cut-off steps, from the job's state: the one rule every row reads.
 *
 * `sinceLastMessage`: the row is after the last message of the person's, whether or not a run still
 * winds down there. A take over cuts the run under way, and its stream can still be ending, so the
 * conversation reads busy and no row is its latest (`latestFrom`); the step the take over cut is
 * held all the same. FOUND IN 1.5: live, during the take over, the cut command read
 * "interrupted", and "held" only after a reload.
 */
export function cutOffWordFor(input: {
  stepIds: readonly string[];
  latest: boolean;
  sinceLastMessage?: boolean;
  stoppedByYou: boolean;
  held: JobHeld;
}): CutOffWord {
  if (input.stepIds.some((id) => input.held.steps.has(id)))
    return input.held.now ? "held" : "took-over";
  if (input.stoppedByYou && input.latest) return "stopped";
  if (input.held.now && (input.sinceLastMessage ?? input.latest)) return "held";
  return "interrupted";
}

/** The word for a step cut off in the row being drawn. */
export const CutOffWordContext = createContext<CutOffWord>("interrupted");

export function useCutOffWord(): CutOffWord {
  return useContext(CutOffWordContext);
}

/** What a step the person's Stop cut off says, opened. */
export const STOPPED_STEP_SENTENCE =
  "You stopped the work before this step's result came back.";

/** What a step the person's take over cut says, opened. */
export const HELD_STEP_SENTENCE =
  "You took over before this step's result came back, so the Bot held it for you.";

/** What a step the person's take over cut says, opened, once they handed the work back. */
export const TOOK_OVER_STEP_SENTENCE =
  "You took over before this step's result came back.";

/** What a cut-off step says, opened, for the way it was cut off. */
export function cutOffSentence(word: CutOffWord): string {
  switch (word) {
    case "stopped":
      return STOPPED_STEP_SENTENCE;
    case "held":
      return HELD_STEP_SENTENCE;
    case "took-over":
      return TOOK_OVER_STEP_SENTENCE;
    case "interrupted":
      return CUT_OFF_SENTENCE;
  }
}

/**
 * A cut-off step's word as a status beside it: "Stopped", "Held", "You took over here" or
 * "Interrupted".
 */
export function cutOffStatus(word: CutOffWord): string {
  switch (word) {
    case "stopped":
      return "Stopped";
    case "held":
      return "Held";
    case "took-over":
      return "You took over here";
    case "interrupted":
      return "Interrupted";
  }
}

/** A cut-off step's word after its step's name: "Run a command, held", "…, you took over here". */
export function cutOffPhrase(word: CutOffWord): string {
  return word === "took-over" ? "you took over here" : word;
}

/** Cut-off steps counted, after the count: "2 held", "1 step taken over". */
export function cutOffCounted(word: CutOffWord): string {
  return word === "took-over" ? "taken over" : word;
}

/**
 * The steps that ask the person something and wait on their answer: a Bot's question, and its
 * computer asking for their help, a field only they fill in, or their sign-in.
 */
const ASKS_THE_PERSON = new Set([
  "ask_person",
  "computer_request_help",
  "computer_request_secret",
  "computer_request_sign_in",
]);

/**
 * WHETHER AN ASK THE PERSON'S STOP CUT OFF: a step that asked them something, put to them (it has
 * its result), in the latest turn of a job they stopped (`CutOffWordContext` "stopped"). Nothing
 * after it in that turn is theirs, so it was never answered, and the Stop ended it: it reads
 * "Stopped", with nothing to answer, live and after a reload, read from the job's state and never
 * stored on the step. SEEN IN REAL USE: a job stopped while its question was open
 * still read "Asked you {question}" in its subthread, as if it waited on them.
 */
export function askStoppedByYou(
  name: string,
  result: unknown,
  word: CutOffWord,
): boolean {
  return (
    word === "stopped" && result !== undefined && ASKS_THE_PERSON.has(name)
  );
}

/** What an ask the person's Stop cut off says, opened. */
export const STOPPED_ASK_SENTENCE =
  "You stopped the work before this was answered.";
