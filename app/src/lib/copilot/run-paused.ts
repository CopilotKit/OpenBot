import { z } from "zod";
import { toolResultText } from "@/lib/plugins/tool-result";

/**
 * A run nobody was watching, paused at its step or spending limit to ask the person whether to go on.
 *
 * THE HARNESS PUTS THIS CALL ON THE RUN, NEVER THE MODEL. At the limit the server ends the run as a
 * wait on the person with this one call on it, the way a run ends on an approval card, so every Bot
 * gets it: a built-in one, an engine and a Bot connected over plain AG-UI. The person's answer is the
 * call's result, `{ choice }`, sent in the conversation's next run, which the server reads to carry
 * the turn on or to have the Bot write its answer from what it has.
 *
 * TODO(run-paused contract): the name and the argument and answer types move to
 * `@openbot/shared` with the contract's own pull request; this file then reads them from there.
 */
export const RUN_PAUSED_TOOL = "openbot_run_paused";

/** Why the run paused: its step limit, or its spending (token) limit. */
export const PAUSE_REASONS = ["step_limit", "cost_limit"] as const;
/** What the progress check found: still getting somewhere, done enough to use, or going in circles. */
export const PAUSE_VERDICTS = ["progressing", "found", "looping"] as const;
/** The answers the card sends back. */
export const PAUSE_CHOICES = ["keep_going", "stop"] as const;

export type PauseReason = (typeof PAUSE_REASONS)[number];
export type PauseVerdict = (typeof PAUSE_VERDICTS)[number];
export type PauseChoice = (typeof PAUSE_CHOICES)[number];

/** The call's arguments, as the contract fixes them. */
export const RunPausedArgs = z.object({
  reason: z.enum(PAUSE_REASONS),
  verdict: z.enum(PAUSE_VERDICTS),
  summary: z.string(),
  found: z.string().optional(),
  repeated: z.string().optional(),
  steps: z.number(),
  inputTokens: z.number().optional(),
});

export type RunPausedArgs = z.infer<typeof RunPausedArgs>;

/** The answer the card sends: the call's result. */
export type RunPausedAnswer = { choice: PauseChoice };

/**
 * The person's choice, read from the call's result however it arrived: as the browser sent it, as a
 * string of JSON read back from the thread, or as a connected Bot's list of parts. Anything else (the
 * person wrote a message instead, or the wait was stopped) is no choice.
 */
export function readPauseChoice(result: unknown): PauseChoice | undefined {
  if (result && typeof result === "object" && !Array.isArray(result)) {
    const choice = (result as { choice?: unknown }).choice;
    return (PAUSE_CHOICES as readonly unknown[]).includes(choice)
      ? (choice as PauseChoice)
      : undefined;
  }
  const text = toolResultText(result);
  if (!text) return undefined;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      return readPauseChoice(parsed);
  } catch {
    // Not JSON: no choice in it.
  }
  return undefined;
}
