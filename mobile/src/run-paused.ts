/**
 * A run nobody was watching, paused at its step or spending limit to ask the person whether to go on
 * (`openbot_run_paused`): what its card says. The web app's words (app/src/lib/copilot/run-paused-words.ts),
 * which `tests/run-paused-words.test.ts` holds this copy to.
 */

export const RUN_PAUSED_TOOL = "openbot_run_paused";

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

export const PAUSE_NOT_ANSWERED = "Not answered";

export const PAUSE_ORDER: Record<PauseVerdict, PauseChoice[]> = {
  progressing: ["keep_going", "stop"],
  found: ["stop", "keep_going"],
  looping: ["stop", "keep_going"],
};

export const PAUSE_REPEATED_LABEL = "What it kept doing";

export function isPauseVerdict(value: unknown): value is PauseVerdict {
  return value === "progressing" || value === "found" || value === "looping";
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
