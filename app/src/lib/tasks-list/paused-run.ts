import type {
  TaskListEntry,
  TaskListPausedRun,
} from "@/lib/api/generated/model";
import {
  PAUSE_CHOICES,
  PAUSE_REASONS,
  PAUSE_VERDICTS,
  type PauseChoice,
  type RunPausedArgs,
} from "@/lib/copilot/run-paused";

/*
 * A RUN NOBODY WAS WATCHING, PAUSED AT ITS LIMIT, WAITS ON THE PERSON WHEREVER IT RAN. A scheduled
 * check or a Chief of Staff's look has no conversation to open, so its card is on the Tasks list
 * (`pausedRun` on a `card` entry, api/openapi/tasks.yaml) and is answered there with answerPausedRun.
 * A routine, a goal or a task that paused has a conversation too, and is answered in either place:
 * whichever answer lands first is the answer.
 */

/** A paused run's entry on the Tasks list: a card with its run, still waiting on the person. */
export type PausedEntry = TaskListEntry & { pausedRun: TaskListPausedRun };

/** The entry as a paused run's, or null for every other entry (and every entry an older server sends). */
export function pausedEntry(entry: TaskListEntry): PausedEntry | null {
  return entry.pausedRun ? (entry as PausedEntry) : null;
}

const known = <T extends string>(values: readonly T[], value: unknown) =>
  values.find((one) => one === value);

/**
 * The card's arguments, read from the entry: the run's own words where the server sends them, the
 * entry's line where it doesn't. A verdict or a reason this app doesn't know reads as the plainest
 * one (still getting somewhere, at its step limit), so the card is always drawn and always answerable.
 */
export function pausedArgsOf(entry: PausedEntry): RunPausedArgs {
  return pausedRunArgs(entry.pausedRun, entry.detail);
}

/**
 * The card's arguments for a paused run wherever it waits (the Tasks list, the request dock): the
 * run's own words, with `said` (the entry's line, the request's message) where it sends no summary.
 */
export function pausedRunArgs(
  run: TaskListPausedRun,
  said: string | null | undefined,
): RunPausedArgs {
  const verdict = known(PAUSE_VERDICTS, run.verdict) ?? "progressing";
  const found = run.found?.trim();
  const repeated = run.repeated?.trim();
  return {
    reason: known(PAUSE_REASONS, run.reason) ?? "step_limit",
    verdict,
    summary: run.summary?.trim() || said || "",
    ...(verdict === "found" && found ? { found } : {}),
    ...(verdict === "looping" && repeated ? { repeated } : {}),
    steps: run.steps,
  };
}

/** A choice this app knows, or undefined for anything else (a newer one, or none). */
export function knownChoice(value: unknown): PauseChoice | undefined {
  return known(PAUSE_CHOICES, value);
}

/*
 * Whether a look waits on the person or is under way: one rule for every screen and the phone, in
 * shared/paused-look.ts. A check's newest run (`LastCheckIn`) reads it as it is; an Activity look
 * (`ProactivityLook`) through `activityLookRun`.
 */
export {
  activityLookRun,
  lookRunning,
  lookWaitsOnYou,
} from "@openbot/shared/paused-look";
