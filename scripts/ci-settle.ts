/**
 * A BURST OF PUSHES RUNS THE BROWSER JOBS ONCE, AT ITS END.
 *
 * A pull request's newer push cancels the run of the push before it (ci.yml's `concurrency`), but
 * only after that run's real-browser jobs have started: eight Chromium and eight WebKit shards, the
 * desktop setup window and the memory soak, most of what a push costs. An agent fixing its own
 * review often pushes three or four times in a few minutes. On 11 to 13 December 2026, 24% of pull
 * request runs were replaced within 10 minutes, and runs that were cancelled took 31% of what pull
 * request CI cost.
 *
 * So a push that lands less than BURST_MS after the pull request's push before it holds its browser
 * jobs until QUIET_MS after it was pushed (ci.yml's `settle` job, which they need). Another push in
 * that time cancels the run as before, now before the browser jobs start. The run's other checks
 * (format, lint, types, the suite, the build) start at once, as before, so a broken push still says
 * so in a minute or two. A push with no push before it in BURST_MS waits for nothing. A pull request
 * from a fork never waits: its runs share one group and are never cancelled by a newer one.
 *
 * GitHub's own concurrency only cancels or queues (https://docs.github.com/en/actions/using-jobs/using-concurrency);
 * it has no debounce. This is the trailing-edge debounce a merge queue's batch wait gives
 * (https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue,
 * "minimum group size" and "wait time").
 *
 * The decision is made in `changes` (scripts/ci-changes.ts), from one request: this workflow's
 * pull request runs on the head branch. Anything it cannot read waits for nothing, as before.
 */
import { GH } from "./gh";

/** A push this soon after the one before it is part of a burst. */
export const BURST_MS = 10 * 60_000;
/** A burst's browser jobs start this long after its newest push. */
export const QUIET_MS = 5 * 60_000;

/** A run, as the runs API lists it. */
export type Run = {
  id: number;
  event: string;
  head_sha: string;
  created_at: string;
};

export type Settle = {
  /** When the browser jobs may start, in milliseconds since the epoch; 0 for at once. */
  untilMs: number;
  why: string;
};

/**
 * When this run's browser jobs may start, from the workflow's pull request runs on the same head
 * branch (newest first or in any order). The push before this one is the newest run created
 * before it on another head: a label's or a re-run's run of the same head is the same push.
 */
export function settle(runs: Run[], self: number): Settle {
  const me = runs.find((run) => run.id === self);
  if (!me)
    return { untilMs: 0, why: "This run is not in the listing: no wait." };
  const at = Date.parse(me.created_at);
  const before = runs
    .filter(
      (run) =>
        run.id !== self &&
        run.event === "pull_request" &&
        run.head_sha !== me.head_sha &&
        Date.parse(run.created_at) < at,
    )
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
  if (!before)
    return {
      untilMs: 0,
      why: "The pull request's first push in the listing: no wait.",
    };
  const gap = at - Date.parse(before.created_at);
  if (gap >= BURST_MS)
    return {
      untilMs: 0,
      why: `The push before this one was ${minutes(gap)} earlier: no wait.`,
    };
  return {
    untilMs: at + QUIET_MS,
    why: `The push before this one (${before.head_sha.slice(0, 9)}) was ${minutes(gap)} earlier, so the browser jobs wait until ${minutes(QUIET_MS)} after this push. A newer push cancels this run before they start.`,
  };
}

const minutes = (ms: number) => `${(ms / 60_000).toFixed(1)} min`;

/**
 * The workflow's pull request runs on a head branch of this repository: one request. Undefined when
 * they cannot be read.
 */
export function pullRequestRuns(
  repository: string,
  workflowFile: string,
  branch: string,
  command: (cmd: string[]) => string,
): Run[] | undefined {
  try {
    const listed = JSON.parse(
      command([
        ...GH,
        "api",
        `repos/${repository}/actions/workflows/${workflowFile}/runs?branch=${encodeURIComponent(branch)}&event=pull_request&per_page=20`,
      ]),
    ) as { workflow_runs?: Run[] };
    return listed.workflow_runs;
  } catch (error) {
    console.log(
      `Could not read the pull request's runs, so nothing waits: ${error instanceof Error ? error.message : String(error)}`,
    );
    return undefined;
  }
}
