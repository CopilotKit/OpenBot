/**
 * The mark a run of CI on main leaves when it stood down for main's batch (scripts/ci-settle.ts):
 * its `settle` job's step `Stood down for main's batch: run <id>` succeeded, naming the batch's run
 * (the newest in its window), once that run had run its tests in every real-browser job and every
 * other job of this run had passed; then the run cancelled itself before its own real-browser jobs
 * started. The step's name carries the ID (ci.yml evaluates it), so a guard reads exactly which run
 * tested the commit from the jobs it already reads, with `actions: read` and no other request.
 *
 * A cancelled run says nothing either way to every guard. Only one with this mark is part of a
 * batch: main-green.ts names the run it names, and that run's commit to ship. The mark counts only
 * with what must follow it: `settle` itself ended cancelled (the cancel took), and no real-browser
 * job of the run started. A run cancelled for any other reason (a time limit, a person), or one
 * whose cancel failed so that its browser jobs went ahead, is read as before.
 */

/** The job that waits for main's batch, and its step that marks a stand-down (ci.yml). */
export const SETTLE_JOB = "settle";
export const STOOD_DOWN_STEP = "Stood down for main's batch";
/** The prefix of every real-browser job's name (ci.yml), which a stand-down leaves unstarted. */
export const BROWSER_JOB = "app (real browser";

/** A job as the Actions API lists it, with its steps. */
export type JobWithSteps = {
  name: string;
  conclusion?: string | null;
  steps?: { name: string; conclusion: string | null }[] | null;
};

const MARK = new RegExp(
  `^${STOOD_DOWN_STEP.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}: run (\\d+)$`,
);

/**
 * The ID of the run that tested this run's commit for its batch, from its jobs: undefined unless the
 * run stood down for main's batch.
 */
export function batchRun(jobs: JobWithSteps[]): number | undefined {
  const settle = jobs.find((job) => job.name === SETTLE_JOB);
  if (settle?.conclusion !== "cancelled") return undefined;
  // A browser job that started has steps; one cancelled before it started has none.
  if (
    jobs.some(
      (job) =>
        job.name.startsWith(BROWSER_JOB) &&
        ((job.steps ?? []).length > 0 ||
          job.conclusion === "success" ||
          job.conclusion === "failure"),
    )
  )
    return undefined;
  for (const step of settle.steps ?? []) {
    const id = MARK.exec(step.name)?.[1];
    if (id && step.conclusion === "success") return Number(id);
  }
  return undefined;
}

/** Whether a run, from its jobs, stood down for main's batch. */
export function stoodDown(jobs: JobWithSteps[]): boolean {
  return batchRun(jobs) !== undefined;
}
