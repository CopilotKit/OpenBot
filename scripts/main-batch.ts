/**
 * The mark a run of CI on main leaves when it stood down for main's batch (scripts/ci-settle.ts):
 * its `settle` job's step `Stood down for main's batch` succeeded, after every other job the run
 * started had finished, and the run then cancelled itself before its real-browser jobs started.
 *
 * A cancelled run says nothing either way to every guard. Only one with this mark is part of a
 * batch, whose later run tested its change: main-green.ts names that run's commit to ship. A run
 * cancelled for any other reason (a time limit, a person) has no mark, and is read as before.
 */

/** The job that waits for main's batch, and its step that marks a stand-down (ci.yml). */
export const SETTLE_JOB = "settle";
export const STOOD_DOWN_STEP = "Stood down for main's batch";

/** A job as the Actions API lists it, with its steps. */
export type JobWithSteps = {
  name: string;
  steps?: { name: string; conclusion: string | null }[] | null;
};

/** Whether a run, from its jobs, stood down for main's batch. */
export function stoodDown(jobs: JobWithSteps[]): boolean {
  return jobs.some(
    (job) =>
      job.name === SETTLE_JOB &&
      (job.steps ?? []).some(
        (step) =>
          step.name === STOOD_DOWN_STEP && step.conclusion === "success",
      ),
  );
}
