import type { RunStopReason } from "@/lib/api/generated/model";

/*
 * A run OpenBot stopped before its Bot finished: a routine's, a goal's, a task's turn or a proactive
 * check, stopped at the step limit of a run nobody watches or because the Bot kept repeating itself.
 * It is its own outcome, never a success and never a failure, as Claude Code ends a run that reached
 * its turn limit with its own result (`error_max_turns`) and the OpenAI Agents SDK with its own
 * exception (`MaxTurnsExceeded`). What the Bot got done is in the conversation, and a reply there
 * carries it on, so it is drawn in the tone of what needs the person.
 *
 * One place for the words, so every list, page and card says a stop alike.
 */

/**
 * A stop in a few words, by why: the step limit, or a Bot that kept repeating itself or kept turning
 * up nothing new. A reason a newer server sends that this app doesn't know is a plain stop. Never a
 * word about raising the limit: it is fixed.
 */
export function stoppedLabel(reason: RunStopReason | null | undefined): string {
  if (reason === "step_limit") return "Stopped at the step limit";
  if (reason === "repeating" || reason === "no_progress")
    return "Stopped: kept repeating";
  return "Stopped";
}

/** The status the server gives a run OpenBot stopped (routine and goal runs, tasks, a check's Bot). */
export const STOPPED_STATUS = "stopped";

/**
 * Whether a proactive check's last run was stopped by OpenBot. Its outcome is `failed` (the outcome
 * is a closed list), and `stopReason` set is what says it was a stop and not a failure.
 */
export function checkStopped(
  run:
    | { outcome: string; stopReason?: RunStopReason | null }
    | null
    | undefined,
): boolean {
  return run?.outcome === "failed" && Boolean(run.stopReason);
}
