/**
 * MAIN'S FULL RUN IN BATCHES. Every push to main ran everything, about 130 a day (the CI cost study
 * of 13 December 2026), and 64% of them landed less than 10 minutes after the one before. Now
 * main's real-browser jobs (about 80% of a main run's Linux runner minutes, at Depot's prices) run
 * in batches, as Google's TAP and Chromium's builders batch post-submit testing: a push that
 * lands less than BATCH_MS after the last run that went ahead waits until BATCH_MS after it, the
 * end of its window (`mainBatch`). The window's newest push run
 * tests the batch. An older run in the window is only eligible to stand down: it does so only once
 * that run is confirmed to have tested it (ci.yml, `settle`), a descendant of this commit whose
 * real-browser jobs, and the WebKit checks beside them, all passed, and once every other job of its
 * own run has passed too. Then it marks the run (scripts/main-batch.ts) and cancels it before its
 * real-browser jobs start. A push after the window never takes over a run in it. Anything else (a
 * browser job of the newest run that did not pass, a red batch included; evidence that is missing,
 * inconsistent or late; the API unreadable) makes the older run run its own browser jobs, at its
 * own commit. So on the healthy path the browser jobs run about once in BATCH_MS; a failure or a
 * slow answer costs a duplicate run, never a missed test, except that a cancelled newest run is
 * tested again only by a re-run or a later push.
 *
 * A stood-down run ends `cancelled`, which every guard already reads as untested, not as a
 * verdict: main is green (scripts/main-is-green.ts) and the culprit search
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
 * The decision is made in `changes` (scripts/ci-changes.ts), from this workflow's push runs on
 * main: one request, more only in a burst with no quiet gap on the first page (`mainRuns`).
 * Anything it cannot read waits for nothing, as before.
 */
import { GH } from "./gh";

/**
 * The most one listing may take, its retries included (scripts/gh.sh backs off for up to about 35
 * seconds): `changes` holds every job of the run, and a run that cannot list waits for nothing.
 */
export const LISTING_MS = 15_000;

/** How many of main's push runs one request lists. */
export const MAIN_PAGE = 100;

/**
 * The most pages `mainRuns` reads to find a quiet gap to replay from. One page held no gap of
 * 2 × BATCH_MS for 130 of 459 pushes from 9 to 13 December 2026 (review of this change); five
 * reach back days.
 */
export const MAIN_PAGES = 5;

/** The length of a batch's window: on the healthy path, main's real-browser jobs go ahead about once in this long. */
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
 * page has slid, so a deadline never moves. A listing of `page` runs or more with no such gap has no
 * fixed start: the run waits for the end of its clock window instead (the next multiple of BATCH_MS
 * since the epoch), which every run in that window works out alike. Two runs that work their
 * windows out differently cost a run, never a test: a run stands down only to one confirmed to have
 * tested it (ci.yml, `settle`).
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
    if (runs.length >= page) {
      const window = Math.ceil(at / BATCH_MS) * BATCH_MS;
      return window <= at
        ? {
            untilMs: 0,
            why: `Main has had no quiet ${minutes(2 * BATCH_MS)} in its last ${runs.length} pushes, and this one landed at the turn of its ${minutes(BATCH_MS)} clock window: it goes ahead at once.`,
          }
        : {
            untilMs: window,
            why: `Main has had no quiet ${minutes(2 * BATCH_MS)} in its last ${runs.length} pushes, so its batches follow the clock: this run's real-browser jobs wait for the end of its ${minutes(BATCH_MS)} window. If a newer push lands in the window, this run stands down once that one's run has tested it.`,
          };
    }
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
        why: `The last run on main that went ahead started ${minutes(push.at - (last ?? push.at))} before this push, so its real-browser jobs wait until ${minutes(BATCH_MS)} after that. If a newer push lands by then, this run stands down once that one's run has tested it.`,
      };
    }
    const next = pushes[index + 1];
    if (!next || next.at > wake) last = wake;
  }
  return { untilMs: 0, why: "This run is not among main's pushes: no wait." };
}

/** Whether pushes (any order) hold a quiet gap of 2 × BATCH_MS at or before `self`'s. */
function quietGap(runs: Run[], self: number): boolean {
  const me = runs.find((run) => run.id === self);
  if (!me) return false;
  const at = Date.parse(me.created_at);
  const times = runs
    .filter((run) => run.event === "push" && Date.parse(run.created_at) <= at)
    .map((run) => Date.parse(run.created_at))
    .sort((a, b) => a - b);
  return times.some(
    (time, index) =>
      index > 0 && time - (times[index - 1] ?? 0) >= 2 * BATCH_MS,
  );
}

/**
 * The workflow's push runs on main, newest first, and the `page` to pass `mainBatch`: one request,
 * and another page while the runs read hold no quiet gap to replay from, up to MAIN_PAGES. Each
 * request is cut off at `timeoutMs`. Undefined when the first page is unreadable; a later page
 * that is not read leaves the listing as it stands.
 */
export function mainRuns(
  repository: string,
  workflowFile: string,
  command: (cmd: string[], timeoutMs: number) => string,
  self: number,
  timeoutMs = LISTING_MS,
): { runs: Run[]; page: number } | undefined {
  const runs: Run[] = [];
  for (let page = 1; page <= MAIN_PAGES; page++) {
    let listed: Run[];
    try {
      listed =
        (
          JSON.parse(
            command(
              [
                ...GH,
                "api",
                `repos/${repository}/actions/workflows/${workflowFile}/runs?branch=main&event=push&per_page=${MAIN_PAGE}${page > 1 ? `&page=${page}` : ""}`,
              ],
              timeoutMs,
            ),
          ) as { workflow_runs?: Run[] }
        ).workflow_runs ?? [];
    } catch (error) {
      console.log(
        `Could not read page ${page} of main's runs${page === 1 ? ", so nothing waits" : ""}: ${error instanceof Error ? error.message : String(error)}`,
      );
      if (page === 1) return undefined;
      return { runs, page: MAIN_PAGE * (page - 1) };
    }
    runs.push(...listed);
    if (listed.length < MAIN_PAGE || quietGap(runs, self))
      return { runs, page: Number.POSITIVE_INFINITY };
  }
  return { runs, page: MAIN_PAGE * MAIN_PAGES };
}
