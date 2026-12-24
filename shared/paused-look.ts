/**
 * Whether a look nobody watches is paused at its limit, waiting on the person, or still under way: the
 * one rule every screen, card and phone row that says so reads, so no two of them can disagree. Copied
 * to OpenBot Mobile by scripts/generate-mobile-shared.ts.
 *
 * A look paused at its limit reads `running` (the outcome is a closed list) with the id it is answered
 * by, `pausedRunId`, on the person's Tasks list. Never a look under way: nothing is looking until the
 * person answers. Claude Code's agent view lists a session that needs input apart from the ones
 * working; Cursor marks an agent waiting on you apart from one at work.
 *
 * FOUND BY THE PAUSE-AND-ASK JOURNEY (12 Dec 2026): a Chief of Staff's look paused at its limit read
 * "Looking" on its Activity screen, while the Bot's own check-in line read it as waiting. The line read
 * the check-in's `LastCheckIn`, which carried `pausedRunId`; the Activity screen read the activity
 * log's look, which said only `running`. Every record of a look now carries `pausedRunId`, and every
 * reader asks this rule.
 */

/** A look's run, as much of it as says whether it waits on the person (`LastCheckIn`, or an Activity look by {@link activityLookRun}). */
export type LookRun = {
  outcome: string;
  /** Set while it is paused at its limit, waiting on the person; null or absent otherwise. */
  pausedRunId?: string | null;
};

/** Whether the look is paused at its limit, waiting on the person: `running`, with the id it is answered by. */
export function lookWaitsOnYou(run: LookRun | null | undefined): boolean {
  return run?.outcome === "running" && Boolean(run.pausedRunId);
}

/** Whether the look is under way now: `running`, and not paused waiting on the person. */
export function lookRunning(run: LookRun | null | undefined): boolean {
  return run?.outcome === "running" && !run.pausedRunId;
}

/**
 * An Activity look (the API's `ProactivityLook`) as the same rule reads it: its outcome's state and
 * `pausedRunId`. A server that predates the field sends none, and its paused look reads as running.
 */
export function activityLookRun(look: {
  outcome: { state: string; pausedRunId?: string | null };
}): LookRun {
  return {
    outcome: look.outcome.state,
    pausedRunId: look.outcome.pausedRunId ?? null,
  };
}
