/**
 * A run nobody was watching, paused at its step or spending limit to ask the person whether to go on
 * (`openbot_run_paused`): what its card says. The web app's words (app/src/lib/copilot/run-paused-words.ts),
 * which `tests/run-paused-words.test.ts` holds this copy to. The call's name is shared/run-paused.ts's own, in its
 * copy.
 */

export { RUN_PAUSED_TOOL } from "./shared-copy/run-paused";

export type PauseVerdict = "progressing" | "found" | "looping";
export type PauseChoice = "keep_going" | "stop";

export const PAUSE_HEADINGS: Record<PauseVerdict, string> = {
  progressing: "Keep going?",
  found: "Here's what I found",
  looping: "Something's wrong",
};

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

export const PAUSE_ANSWERED: Record<PauseChoice, string> = {
  keep_going: "Kept going",
  stop: "Stopped",
};

/** Answered on the Tasks tab after it had been answered somewhere else, and the line for a reply typed instead. */
export const PAUSE_ANSWERED_BEFORE = "Already answered";
export const PAUSE_ANSWERED_BEFORE_LINE =
  "It was answered in its conversation.";

/** What it was for was deleted, so it can't carry on. */
export const PAUSE_GONE = "Can't carry on";
export const PAUSE_GONE_LINE = "What it was working on was deleted.";

export const PAUSE_ORDER: Record<PauseVerdict, PauseChoice[]> = {
  progressing: ["keep_going", "stop"],
  found: ["stop", "keep_going"],
  looping: ["stop", "keep_going"],
};

export const PAUSE_REPEATED_LABEL = "What it kept doing";

export function isPauseVerdict(value: unknown): value is PauseVerdict {
  return value === "progressing" || value === "found" || value === "looping";
}

/**
 * What a paused run's entry on the Tasks tab says once the person answered it there (answerPausedRun): their answer,
 * that it was answered already somewhere else (409 PAUSED_RUN_ANSWERED), or that it can't carry on (410). Null for a
 * refusal of any other kind, which is said as the screen's error.
 */
export type PausedOutcome =
  | { kind: "taken"; choice: PauseChoice }
  | { kind: "before" }
  | { kind: "gone" };

export function pausedOutcomeOf(
  failure: { status?: number; code?: string } | null,
  choice: PauseChoice,
): PausedOutcome | null {
  if (!failure) return { kind: "taken", choice };
  if (failure.status === 409 && failure.code === "PAUSED_RUN_ANSWERED")
    return { kind: "before" };
  if (failure.status === 410) return { kind: "gone" };
  return null;
}

export function pausedOutcomeSaid(outcome: PausedOutcome): string {
  switch (outcome.kind) {
    case "taken":
      return `${PAUSE_ANSWERED[outcome.choice]}.`;
    case "before":
      return `${PAUSE_ANSWERED_BEFORE}.`;
    case "gone":
      return `${PAUSE_GONE}. ${PAUSE_GONE_LINE}`;
  }
}

export function pausedAfter(args: {
  steps: number;
  reason: "step_limit" | "cost_limit";
}): string {
  const steps = `${args.steps} ${args.steps === 1 ? "step" : "steps"}`;
  return args.reason === "cost_limit"
    ? `Paused after ${steps}, at its spending limit.`
    : `Paused after ${steps}.`;
}
