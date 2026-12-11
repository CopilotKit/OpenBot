import {
  RUN_PAUSED_TOOL,
  type RunPausedArgs,
  type RunPausedChoice,
  type RunPausedReason,
  type RunPausedVerdict,
  runPausedAnswerOf,
} from "@openbot/shared/run-paused";
import { z } from "zod";
import { toolResultText } from "@/lib/plugins/tool-result";

/**
 * A run nobody was watching, paused at its step or spending limit to ask the person whether to go on.
 * The contract (the call's name, its arguments, its answer and their readers) is
 * `@openbot/shared/run-paused`; this is what the app adds to it to register the card.
 *
 * THE HARNESS PUTS THIS CALL ON THE RUN, NEVER THE MODEL. At the limit the server ends the run as a
 * wait on the person with this one call on it, the way a run ends on an approval card, so every Bot
 * gets it: a built-in one, an engine and a Bot connected over plain AG-UI. The person's answer is the
 * call's result, `{ choice }`, sent in the conversation's next run, which the server reads to carry
 * the turn on or to have the Bot write its answer from what it has.
 */
export { RUN_PAUSED_TOOL, type RunPausedArgs };

export type PauseReason = RunPausedReason;
export type PauseVerdict = RunPausedVerdict;
export type PauseChoice = RunPausedChoice;

export const PAUSE_REASONS = [
  "step_limit",
  "cost_limit",
] as const satisfies readonly PauseReason[];
export const PAUSE_VERDICTS = [
  "progressing",
  "found",
  "looping",
] as const satisfies readonly PauseVerdict[];
export const PAUSE_CHOICES = [
  "keep_going",
  "stop",
] as const satisfies readonly PauseChoice[];

/**
 * The call's arguments as a schema, for the tool's registration. It is never offered to a model
 * (`available: false`); the card reads its arguments with the contract's `runPausedArgsOf`.
 */
export const RunPausedSchema = z.object({
  reason: z.enum(PAUSE_REASONS),
  verdict: z.enum(PAUSE_VERDICTS),
  summary: z.string(),
  found: z.string().optional(),
  repeated: z.string().optional(),
  steps: z.number(),
  inputTokens: z.number().optional(),
});

/**
 * The person's choice, read from the call's result however it arrived: as the browser sent it, as a
 * string of JSON read back from the thread, or as a connected Bot's list of parts. Anything else (the
 * person wrote a message instead, or the wait was stopped) is no choice.
 */
export function readPauseChoice(result: unknown): PauseChoice | undefined {
  const value =
    result && typeof result === "object" && !Array.isArray(result)
      ? result
      : toolResultText(result);
  return runPausedAnswerOf(value)?.choice;
}
