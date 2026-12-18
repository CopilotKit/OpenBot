/**
 * A JOB THAT HIT ITS TIME LIMIT IS RED, though GitHub says `cancelled`.
 *
 * FOUND 12 DECEMBER 2026. A job that runs past its `timeout-minutes` is stopped, and GitHub records
 * the job, its check run and the whole run as `cancelled`, not `timed_out`; its one sign is the
 * check run's annotation, "The job has exceeded the maximum execution time of ...". Date bomb's
 * nightly on main of 11 December 2026 (run 48714282861, 21537cc7c) is one: two of its test shards
 * ran their whole 25 minutes (04:34:46 to 05:00:01) and the run ended `cancelled`. Every watcher
 * here read `cancelled` as "no verdict", the same as a run cancelled by hand or replaced while it
 * waited, and passed over it, so a nightly that hung reached nobody until the next night's run.
 *
 * WHY WE MISSED IT. Each watcher was written on the belief that `timeout-minutes` fails the job, and
 * listed `timed_out` among the red conclusions (main-red's RED, main-red-revert's; CI watch's header
 * said the limit "fails the job"). GitHub documents `timed_out` as a conclusion but gives a job that
 * hits its limit `cancelled`: WordPress core's changeset 63310 says the same of its workflows ("all
 * timed out runs are considered cancelled"), and GitHub's own cancellation reference describes only
 * cancelling. The tests built their red runs from our own list of conclusions, never from a real
 * timed-out run, so they held our belief rather than GitHub's behaviour.
 *
 * THE RULE, for every watcher (main-red's scheduled runs, and the revert's culprit search): a finished
 * run with conclusion `cancelled` is red when one of its jobs ended because it hit its time limit,
 * which the job's check-run annotation says ("exceeded the maximum execution time"). Such a run is
 * given the conclusion `timed_out`, which every watcher already counts red, and names the job. Two
 * cancels stay "no verdict", as before:
 *
 * - a run replaced while it waited in its concurrency group: GitHub cancels a pending run when a
 *   newer one joins the group (docs.github.com, workflow syntax, `concurrency`), before any job
 *   starts, so it has no jobs. Its cancel lands as the newer run is created, so
 *   `replacedWhileWaiting` knows it from the listing alone, for no request;
 * - a run cancelled by hand: its jobs are cancelled before their limit, with no such annotation.
 *
 * WHY ANNOTATIONS AND NOT THE CLOCK. A job's minutes against its `timeout-minutes` would cost no
 * request (scripts/ci-budget.ts reads each job's limit), but it is not exact: a timed-out job runs on
 * past its limit while the runner cleans up, so a job cancelled by hand a few minutes before its limit
 * would read as timed out, and a limit set by an expression or a matrix has no number to read. The
 * annotation is GitHub's own statement of the cause, the way others tell the two apart after the
 * fact (zenn.dev/snowcait, "タイムアウトと手動キャンセルを区別したかった", 23 Feb 2022).
 *
 * THE COST. Only a cancelled run that can be the verdict is read: newer than every run that passed or
 * failed, and not replaced while it waited. One request for its jobs, which is empty for a run that
 * never started, and one for the annotations of each cancelled job, longest first, at most
 * ANNOTATED_PER_RUN. A run once found timed out is recorded by the watcher (main-red's issue), so
 * later ticks read nothing more for it.
 */
import { byNewest, isNewer, olderFirst } from "./run-order";

/** What a check run's annotation says when its job hit `timeout-minutes`. */
export const EXCEEDED = /exceeded the maximum execution time/i;

/** How many cancelled jobs of one run have their annotations read: one request each. */
export const ANNOTATED_PER_RUN = 3;

/** A newer run created this long before a cancelled run's last update replaced it while it waited. */
export const REPLACED_WITHIN_MS = 5_000;

export interface ListedRun {
  id: number;
  status: string;
  conclusion: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface ListedJob {
  name: string;
  conclusion: string | null;
  started_at?: string | null;
  completed_at?: string | null;
  check_run_url?: string;
}

export interface Annotation {
  message?: string | null;
}

/** The job that hit its limit, and GitHub's words for it. */
export interface TimedOut {
  job: string;
  message: string;
}

/**
 * Whether a cancelled run was replaced while it waited in its concurrency group: the next run of the
 * same workflow in the listing (by creation) was created at most REPLACED_WITHIN_MS before this one
 * was last updated, which is when GitHub cancelled it. Only the next run: a pending run is replaced
 * by the run that joins the group after it, never by a later one. From the listing alone.
 */
export function replacedWhileWaiting(
  run: ListedRun,
  sameWorkflow: ListedRun[],
): boolean {
  if (run.conclusion !== "cancelled" || !run.created_at || !run.updated_at)
    return false;
  // The next by creation, then id: a run created in the same second with a lower id came before it
  // (scripts/run-order.ts).
  const next = sameWorkflow
    .filter(
      (other) =>
        other.id !== run.id &&
        other.created_at !== undefined &&
        isNewer(other, run),
    )
    .sort(olderFirst)[0];
  if (!next?.created_at) return false;
  const gap = Date.parse(run.updated_at) - Date.parse(next.created_at);
  return gap >= 0 && gap <= REPLACED_WITHIN_MS;
}

/**
 * The cancelled runs worth reading, newest first, from one workflow's runs listed newest first (every
 * status: a run still going may be what replaced the one before it): those before the first run that
 * is a verdict (`isVerdict`), not replaced while they waited, at most `cap`.
 */
export function cancelledToRead(
  newestFirst: ListedRun[],
  isVerdict: (run: ListedRun) => boolean,
  cap: number,
): ListedRun[] {
  const out: ListedRun[] = [];
  // Sorted here too: GitHub lists runs created in one second in no fixed order.
  const sorted = byNewest(newestFirst);
  for (const run of sorted) {
    if (out.length >= cap) break;
    if (isVerdict(run)) break;
    if (run.status !== "completed" || run.conclusion !== "cancelled") continue;
    if (replacedWhileWaiting(run, sorted)) continue;
    out.push(run);
  }
  return out;
}

/** A job's minutes, for reading the longest cancelled jobs first. */
const ran = (job: ListedJob) =>
  job.started_at && job.completed_at
    ? Date.parse(job.completed_at) - Date.parse(job.started_at)
    : 0;

/**
 * The job of a run that hit its time limit, from the run's jobs and each cancelled job's check-run
 * annotations (`annotationsOf`, one request each; the longest cancelled jobs first, at most
 * ANNOTATED_PER_RUN). None for a run with no jobs (replaced while it waited) or whose jobs were
 * cancelled before their limit (by hand).
 */
export function timedOutJob(
  jobs: ListedJob[],
  annotationsOf: (checkRun: string) => Annotation[],
): TimedOut | undefined {
  const cancelled = jobs
    .filter((job) => job.conclusion === "cancelled" && job.check_run_url)
    .sort((a, b) => ran(b) - ran(a))
    .slice(0, ANNOTATED_PER_RUN);
  for (const job of cancelled) {
    const checkRun = /\/repos\/[^/]+\/[^/]+\/check-runs\/\d+$/.exec(
      job.check_run_url ?? "",
    )?.[0];
    if (!checkRun) continue;
    const message = annotationsOf(checkRun.slice(1))
      .map((annotation) => annotation.message?.trim() ?? "")
      .find((text) => EXCEEDED.test(text));
    if (message) return { job: job.name, message };
  }
  return undefined;
}

/** "tests (+30 days, shard 5 of 5) hit its time limit (...)": for issues and messages. */
export const timedOutText = (timedOut: TimedOut) =>
  `${timedOut.job} hit its time limit (${timedOut.message.replace(/\.$/, "")})`;
