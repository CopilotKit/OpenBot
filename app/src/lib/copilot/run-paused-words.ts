import type { PauseChoice, PauseVerdict, RunPausedArgs } from "./run-paused";
import { NOT_ANSWERED, NOT_ANSWERED_LINE } from "./unanswered";

/**
 * What a paused run's card says, in every app that draws it. OpenBot Mobile keeps the same words
 * (mobile/src/run-paused.ts) and `mobile/tests/run-paused-words.test.ts` holds the two together.
 */

/** The heading, by what the progress check found. */
export const PAUSE_HEADINGS: Record<PauseVerdict, string> = {
  progressing: "Keep going?",
  found: "Here's what I found",
  looping: "Something's wrong",
};

/** Each answer: its name, and what it does. */
export const PAUSE_ANSWERS: Record<
  PauseChoice,
  { label: string; description: string }
> = {
  keep_going: {
    label: "Keep going",
    description: "It carries on from where it stopped.",
  },
  stop: {
    label: "Stop here",
    description: "It stops and writes its answer from what it has.",
  },
};

/** What the answer is called once given. */
export const PAUSE_ANSWERED: Record<PauseChoice, string> = {
  keep_going: "Kept going",
  stop: "Stopped",
};

/**
 * Answered from the Tasks list after it had been answered somewhere else (its card in the
 * conversation, Slack, Teams, another window): the badge, and the line when that answer was a reply
 * typed in the conversation rather than a choice.
 */
export const PAUSE_ANSWERED_BEFORE = "Already answered";
export const PAUSE_ANSWERED_BEFORE_LINE =
  "It was answered in its conversation.";

/** What it was for (its Bot, its check, routine or goal, its conversation) was deleted. */
export const PAUSE_GONE = "Can't carry on";
export const PAUSE_GONE_LINE = "What it was working on was deleted.";

/** The wait over with no choice, in the words every waiting card says it (`unanswered.ts`). */
export const PAUSE_NOT_ANSWERED = NOT_ANSWERED;
/** Its line, where an answer's would be. */
export const PAUSE_NOT_ANSWERED_LINE = NOT_ANSWERED_LINE;

/** The answer the verdict points to comes first, so it is the one picked to start with. */
export const PAUSE_ORDER: Record<PauseVerdict, PauseChoice[]> = {
  progressing: ["keep_going", "stop"],
  found: ["stop", "keep_going"],
  looping: ["stop", "keep_going"],
};

/** The label over what it kept doing, for a run going round in circles. */
export const PAUSE_REPEATED_LABEL = "What it kept doing";

/**
 * The new design's line over the heading: how far it got, and the spending limit where that is why
 * it stopped ("14 steps · Spending limit reached").
 */
export function pauseMeta(
  args: Pick<RunPausedArgs, "steps" | "reason">,
): string {
  const steps = `${args.steps} ${args.steps === 1 ? "step" : "steps"}`;
  return args.reason === "cost_limit"
    ? `${steps} · Spending limit reached`
    : steps;
}

/** How far it got, and why it stopped there. */
export function pausedAfter(
  args: Pick<RunPausedArgs, "steps" | "reason">,
): string {
  const steps = `${args.steps} ${args.steps === 1 ? "step" : "steps"}`;
  return args.reason === "cost_limit"
    ? `Paused after ${steps}, at its spending limit.`
    : `Paused after ${steps}.`;
}
