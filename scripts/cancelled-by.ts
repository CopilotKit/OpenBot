#!/usr/bin/env bun
/**
 * What cancelled a run: the check on the same commit that failed and stopped the pull request's
 * other checks (.github/actions/stop-on-failure), named with its workflow, the step it failed at and
 * its log; or a newer run of the same workflow that replaced it; or, when neither, that a newer push
 * or a person cancelled it.
 *
 * FOUND ON CI (11 Dec 2026): a run whose test shards another check's stop-on-failure cancelled had
 * `tests` say "The test shards finished with cancelled ... The shard that failed names the test in its
 * own log", though no shard had failed a test, and the reader went looking for a culprit that was
 * not there. CI run 48799773761 is the other side of it: its `verify` said only that it was
 * "cancelled from outside it, by a failure in another of the pull request's checks, a newer push or
 * a person", and the first check on its commit with a stop, "API spec", failed only after a newer CI
 * run on the same commit had replaced it. A cancelled run names what cancelled it
 * (scripts/cancelled-by.test.ts replays that run).
 *
 * How it is found, from the check runs on the commit (every workflow, every attempt):
 *
 * 1. When this run was cancelled: the earliest end of its own cancelled checks.
 * 2. The checks that failed having started before then, by when they ended: the first whose
 *    annotations hold stop-on-failure's "Stopped at the first failure" stopped it. A check that
 *    started after (this run's own `tests` and `verify` reading the cancelled jobs, a later run's
 *    stop) did not, however early it ended. A check of this run counts too: a static check of the
 *    same run that stopped it is named the same way.
 * 3. Else a newer run of this workflow on this commit, started within minutes: it replaced this one (the
 *    workflow's concurrency).
 * 4. Else nothing on the commit stopped it: a newer push or a person cancelled it.
 *
 * Requests: the commit's check runs (a page per 100), the annotations of each failed check read
 * until the stop is found, and a run's name for each run named. A read that fails is a warning
 * saying it could not tell: the job is red either way.
 *
 * Usage (a job of a pull request's run; GH_TOKEN with `checks: read` and `actions: read`):
 *   HEAD_SHA=<sha> bun scripts/cancelled-by.ts   prints one ::error line naming the cause
 * Reads GITHUB_REPOSITORY and GITHUB_RUN_ID.
 */
import { GH } from "./gh";

export const STOP_TITLE = "Stopped at the first failure";

interface CheckRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  started_at: string | null;
  completed_at: string | null;
  html_url: string | null;
}

interface Annotation {
  title?: string | null;
  message?: string | null;
}

export type Gh = (args: string[]) => string;

function exec(cmd: string[]): string {
  const result = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0)
    throw new Error(
      `${cmd.slice(0, 4).join(" ")} failed: ${result.stderr.toString().trim().slice(0, 300)}`,
    );
  return result.stdout.toString();
}

export const ghApi: Gh = (args) => exec([...GH, "api", ...args]);

function runOf(check: CheckRun): string | undefined {
  return check.html_url?.match(/\/actions\/runs\/(\d+)\//)?.[1];
}

/** The commit's check runs, every attempt's, page by page. */
function checkRuns(gh: Gh, repository: string, sha: string): CheckRun[] {
  const all: CheckRun[] = [];
  for (let page = 1; page <= 20; page++) {
    const { check_runs } = JSON.parse(
      gh([
        `repos/${repository}/commits/${sha}/check-runs?filter=all&per_page=100&page=${page}`,
      ]),
    ) as { check_runs: CheckRun[] };
    all.push(...check_runs);
    if (check_runs.length < 100) break;
  }
  return all;
}

/** The start of the answer when no check on the commit stopped the run. */
export const NOTHING_ON_THE_COMMIT = "No check on this commit failed";

// A newer run's first job can wait minutes for a runner after the run that it replaced was cancelled.
const NEWER_RUN_WINDOW_MS = 10 * 60 * 1000;

/** One line naming what cancelled the run, for a run that was cancelled. */
export function cancelledBy(options: {
  repository: string;
  sha: string;
  runId: string;
  gh?: Gh;
}): string {
  const { repository, sha, runId, gh = ghApi } = options;
  const checks = checkRuns(gh, repository, sha);
  const names = new Map<string, string | undefined>();
  const nameOf = (run: string) => {
    if (!names.has(run))
      names.set(
        run,
        (
          JSON.parse(gh([`repos/${repository}/actions/runs/${run}`])) as {
            name?: string;
          }
        ).name,
      );
    return names.get(run);
  };

  const cancelledAt = checks
    .filter((c) => runOf(c) === runId && c.conclusion === "cancelled")
    .map((c) => c.completed_at)
    .filter((at): at is string => Boolean(at))
    .sort()[0];
  const before = (at: string | null) =>
    Boolean(at) && (!cancelledAt || (at as string) <= cancelledAt);

  const failed = checks
    .filter(
      (c) =>
        c.conclusion === "failure" && c.completed_at && before(c.started_at),
    )
    .sort(
      (a, b) =>
        (a.completed_at as string).localeCompare(b.completed_at as string) ||
        a.id - b.id,
    );
  for (const check of failed.slice(0, 10)) {
    const annotations = JSON.parse(
      gh([`repos/${repository}/check-runs/${check.id}/annotations`]),
    ) as Annotation[];
    const stop = annotations.find((a) => a.title === STOP_TITLE);
    if (!stop) continue;
    const run = runOf(check);
    const workflow = run && run !== runId ? nameOf(run) : undefined;
    const where =
      run === runId
        ? "in this run"
        : `in ${workflow ? `"${workflow}"` : "another workflow"}${run ? ` (run ${run})` : ""}`;
    const step = stop.message?.match(/failed at "([^"]+)"/)?.[1];
    const log = check.html_url ? ` Its log: ${check.html_url}` : "";
    return `Cancelled by "${check.name}" ${where}, which failed${step ? ` at "${step}"` : ""} on this commit and stopped the pull request's other checks. Nothing that was cancelled failed.${log}`;
  }

  if (cancelledAt) {
    const limit = new Date(
      Date.parse(cancelledAt) + NEWER_RUN_WINDOW_MS,
    ).toISOString();
    const newer = [
      ...new Set(
        checks
          .filter((c) => {
            const run = runOf(c);
            return (
              run &&
              Number(run) > Number(runId) &&
              c.started_at &&
              c.started_at <= limit
            );
          })
          .map((c) => runOf(c) as string),
      ),
    ].sort((a, b) => Number(a) - Number(b));
    const me = newer.length > 0 ? nameOf(runId) : undefined;
    for (const run of newer.slice(0, 5))
      if (me && nameOf(run) === me)
        return `Cancelled when a newer run of "${me}" on this commit (run ${run}) replaced it; no check stopped it. That run: https://github.com/${repository}/actions/runs/${run}`;
  }

  return `${NOTHING_ON_THE_COMMIT} before this run was cancelled, so nothing here stopped it: a newer push to the pull request, or a person, cancelled it.`;
}

/**
 * Whether an answer names what cancelled the run (a check's stop, or a newer run), so a later job of
 * the same run can repeat it rather than read the commit's checks again: CI's `tests` reads it when
 * its shards were cancelled and hands it to `verify` as a job output (ci.yml, CANCELLED_BY), so a
 * cancelled run reads the checks once, not twice (12 Dec 2026). "Nothing on the commit" is not: a
 * newer run's checks may not be listed yet when `tests` asks, so `verify` asks again.
 */
export function named(answer: string): boolean {
  return answer.startsWith("Cancelled ");
}

if (import.meta.main) {
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  const sha = process.env.HEAD_SHA || process.env.GITHUB_SHA || "";
  const runId = process.env.GITHUB_RUN_ID ?? "";
  try {
    // An answer an earlier job of this run read already (CANCELLED_BY): no request.
    const known = process.env.CANCELLED_BY ?? "";
    console.log(
      `::error title=What cancelled this run::${named(known) ? known : cancelledBy({ repository, sha, runId })}`,
    );
  } catch (error) {
    console.log(
      `::warning::Could not read which check cancelled this run: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
