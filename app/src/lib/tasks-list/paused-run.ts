import type {
  LastCheckIn,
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
  const run = entry.pausedRun;
  const verdict = known(PAUSE_VERDICTS, run.verdict) ?? "progressing";
  const found = run.found?.trim();
  const repeated = run.repeated?.trim();
  return {
    reason: known(PAUSE_REASONS, run.reason) ?? "step_limit",
    verdict,
    summary: run.summary?.trim() || entry.detail || "",
    ...(verdict === "found" && found ? { found } : {}),
    ...(verdict === "looping" && repeated ? { repeated } : {}),
    steps: run.steps,
  };
}

/** A choice this app knows, or undefined for anything else (a newer one, or none). */
export function knownChoice(value: unknown): PauseChoice | undefined {
  return known(PAUSE_CHOICES, value);
}

/** A check's newest run, as much of it as says whether it waits on the person (LastCheckIn). */
type LookRun = Pick<LastCheckIn, "pausedRunId"> & { outcome: string };

/**
 * Whether a check's newest run is paused at its limit, waiting on the person: it reads `running` (the
 * outcome is a closed list) with the id it is answered by. Never a look under way: Look now starts a
 * new one, and its line says it waits on them.
 */
export function lookWaitsOnYou(run: LookRun | null | undefined): boolean {
  return run?.outcome === "running" && Boolean(run.pausedRunId);
}

/** A check's newest run under way now: running, and not paused waiting on the person. */
export function lookRunning(run: LookRun | null | undefined): boolean {
  return run?.outcome === "running" && !run.pausedRunId;
}
