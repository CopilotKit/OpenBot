/**
 * MAIN'S FULL RUN IN BATCHES. Every push to main ran everything, about 130 a day at $1.36 each,
 * and 64% of them landed less than 10 minutes after the one before. Now main's real-browser jobs
 * (about 80% of a main run's cost) run at most once in BATCH_MS, on the newest commit, as Google's
 * TAP and Chromium's builders batch post-submit testing: a push that lands less than BATCH_MS
 * after the last run that went ahead waits until BATCH_MS after it (`mainBatch`). If main moves
 * on while it waits, it stands down: once every other job of its run has finished, so the commit
 * keeps its own result for everything but the browser, it marks the run (scripts/main-batch.ts)
 * and cancels it before its real-browser jobs start, and the newer commit's run tests its change
 * with the rest of the batch. The newest push always goes ahead at the end of its wait, so
 * every commit is tested at most BATCH_MS and one run after it landed.
 *
 * A stood-down run ends `cancelled` (or red, if one of its other jobs failed), which every guard
 * already reads as untested, not as a verdict: main is green (scripts/main-is-green.ts) and the culprit search
 * (scripts/main-red-revert.ts) pass over it, and a red batch names every commit in it as a
 * suspect, from the last green run up to the red one. Nothing ships from a commit that stood down:
 * a later commit in its batch can hide a break in it, so what ships is the batch's own commit, once
 * its run passed (scripts/main-green.ts). Each commit still gets its own
 * run (ci.yml's `concurrency`), and its cheap checks still run on it.
 *
 * GitHub's own concurrency only cancels or queues (https://docs.github.com/en/actions/using-jobs/using-concurrency);
 * it has no batching. A pull request's newer push already cancels its older run, so pull requests
 * are left as they are.
 *
 * The decision is made in `changes` (scripts/ci-changes.ts), from one request: this workflow's
 * push runs on main. Anything it cannot read waits for nothing, as before.
 */
import { GH } from "./gh";

/**
 * The most one listing may take, its retries included (scripts/gh.sh backs off for up to about 35
 * seconds): `changes` holds every job of the run, and a run that cannot list waits for nothing.
 */
export const LISTING_MS = 15_000;

/** How many of main's push runs one request lists. */
export const MAIN_PAGE = 100;

/** Main's real-browser jobs go ahead at most once in this long. */
export const BATCH_MS = 20 * 60_000;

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

const minutes = (ms: number) => `${(ms / 60_000).toFixed(1)} min`;

/**
 * When this push run on main may start its real-browser jobs, from main's push runs (any order,
 * this run among them). Each run decides the same way, so every run can work out from the listing
 * alone which earlier runs went ahead, and when, with no state kept anywhere:
 *
 * - a run waits until BATCH_MS after the last run that went ahead, or not at all if that was
 *   longer ago (or none is listed);
 * - it goes ahead at the end of its wait if no newer push landed by then, and stands down if one
 *   did.
 *
 * The replay starts at the newest quiet gap of 2 × BATCH_MS between two pushes: the run before such
 * a gap went ahead less than BATCH_MS after it landed, so the run after it goes ahead at once,
 * whatever came before. Every run that replays across the same gap gets the same answer however the
 * page has slid, so a deadline never moves. A full page with no such gap (a burst of more than
 * `page` pushes) has no fixed start: the run goes ahead at once, which costs a run and never
 * postpones one.
 */
export function mainBatch(runs: Run[], self: number, page = MAIN_PAGE): Settle {
  const me = runs.find((run) => run.id === self);
  if (!me)
    return { untilMs: 0, why: "This run is not in the listing: no wait." };
  const at = Date.parse(me.created_at);
  const listed = runs
    .filter((run) => run.event === "push" && Date.parse(run.created_at) <= at)
    .map((run) => ({ id: run.id, at: Date.parse(run.created_at) }))
    .sort((a, b) => a.at - b.at || a.id - b.id);
  let start = listed.findLastIndex(
    (push, index) =>
      index > 0 && push.at - (listed[index - 1]?.at ?? 0) >= 2 * BATCH_MS,
  );
  if (start < 0) {
    if (runs.length >= page)
      return {
        untilMs: 0,
        why: `Main has had no quiet ${minutes(2 * BATCH_MS)} in its last ${page} pushes, so no batch can be worked out: this one goes ahead at once.`,
      };
    start = 0;
  }
  const pushes = listed.slice(start);
  let last: number | undefined;
  for (const [index, push] of pushes.entries()) {
    const wake =
      last === undefined ? push.at : Math.max(push.at, last + BATCH_MS);
    if (push.id === self) {
      if (wake <= push.at)
        return {
          untilMs: 0,
          why:
            last === undefined
              ? "No earlier run on main is listed, or main was quiet before this push: this one goes ahead at once."
              : `The last run on main that went ahead started ${minutes(push.at - last)} earlier: this one goes ahead at once.`,
        };
      return {
        untilMs: wake,
        why: `The last run on main that went ahead started ${minutes(push.at - (last ?? push.at))} before this push, so its real-browser jobs wait until ${minutes(BATCH_MS)} after that. If main moves on first, this run stands down and the newer commit's run tests it.`,
      };
    }
    const next = pushes[index + 1];
    if (!next || next.at > wake) last = wake;
  }
  return { untilMs: 0, why: "This run is not among main's pushes: no wait." };
}

/** The workflow's push runs on main, newest first: one request. Undefined when unreadable. */
export function mainRuns(
  repository: string,
  workflowFile: string,
  command: (cmd: string[], timeoutMs: number) => string,
  timeoutMs = LISTING_MS,
): Run[] | undefined {
  try {
    const listed = JSON.parse(
      command(
        [
          ...GH,
          "api",
          `repos/${repository}/actions/workflows/${workflowFile}/runs?branch=main&event=push&per_page=${MAIN_PAGE}`,
        ],
        timeoutMs,
      ),
    ) as { workflow_runs?: Run[] };
    return listed.workflow_runs;
  } catch (error) {
    console.log(
      `Could not read main's runs, so nothing waits: ${error instanceof Error ? error.message : String(error)}`,
    );
    return undefined;
  }
}
