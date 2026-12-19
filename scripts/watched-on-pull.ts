#!/usr/bin/env bun
/**
 * EVERY WORKFLOW "MAIN IS GREEN" WATCHES HOLDS A PULL REQUEST TOO. A pull request's CI runs the job
 * `watched workflows` (ci.yml), which `verify` needs: for each workflow main-is-green.ts watches on
 * main (WATCHED) other than CI itself, it finds that workflow's run on the pull request's head, waits
 * for it to finish, and fails when it did not pass. So a job that turns main red when it fails there
 * cannot merge red from a pull request.
 *
 * FOUND 16 DECEMBER 2026. Pull request 4112 merged with Desktop's `app / tests (windows, rust)` red,
 * and main went red. Desktop is a workflow of its own, started by its paths, and no required check
 * read it: `verify` needs only CI's jobs, and passed at 04:34:36; the Rust tests failed at 04:36:47;
 * the pull request merged at 04:37:31. A `needs:` list cannot see another workflow's jobs, and a
 * workflow started by its paths cannot be a required check of its own: on a pull request that leaves
 * its paths alone it never reports, and GitHub holds the pull request "waiting for status"
 * (docs.github.com, "Troubleshooting required status checks": "Avoid requiring workflows that can
 * be skipped"). So the one check that is required reads the other workflow's run on the same commit,
 * through the API, as poseidon/wait-for-status-checks does for every check on a commit.
 *
 * A WORKFLOW THAT DID NOT RUN on the head (none of its paths changed) holds nothing: a skip is not a
 * failure. A run still going is waited for, looking about once a minute (scripts/api-polls.ts). A
 * run that finished success, skipped or neutral passes; anything else (failure, timed out, cancelled,
 * failed to start) holds the pull request, naming the jobs that failed. A run re-run later to green
 * is read again when this job is re-run, or at the pull request's next push.
 *
 * The list is main-is-green.ts's own, so a workflow added there holds pull requests here with no
 * second list to keep (scripts/watched-on-pull.test.ts holds the two together).
 *
 * Usage (GH_TOKEN, GITHUB_REPOSITORY): bun scripts/watched-on-pull.ts <head sha>
 *   WATCHED_ON_PULL_MINUTES  how long to wait for a run still going (default 25)
 */
import { spawnSync } from "node:child_process";
import { GH, RATE_LIMITED } from "./gh";
import { type Run, type Watched, WATCHED } from "./main-is-green";
import { resultOf } from "./run-order";

/** The workflow this runs in: `verify` needs each of its jobs, so it is not read here. */
export const OWN = "ci.yml";

/** The watched workflows a pull request's `watched workflows` job reads: every one but CI. */
export const others = (watched: readonly Watched[] = WATCHED) =>
  watched.filter((workflow) => workflow.file !== OWN);

/** A finished run's conclusions that pass. Anything else holds the pull request. */
export const PASSES = new Set(["success", "skipped", "neutral"]);

export type Job = {
  name: string;
  status: string;
  conclusion: string | null;
};

export type Verdict =
  | { state: "pass"; message: string }
  | { state: "wait"; message: string; run: Run }
  | { state: "fail"; message: string; run: Run };

/**
 * One watched workflow's verdict on the head, from its runs there. `jobs` reads the run's jobs, and
 * is asked only for a run that did not pass, to name what failed.
 *
 * The run that decides is the workflow's result on the head (scripts/run-order.ts): the newest by
 * creation and then id, passing over a cancelled run that a later run on the head replaced. Two runs
 * created in the same second (a push, then ready for review at once) are told apart by their ids,
 * never by the order GitHub lists them in (17 Dec 2026, pull request 4274).
 */
export function verdict(
  workflow: Watched,
  runs: Run[],
  jobs: (run: Run) => Job[],
): Verdict {
  const run = resultOf(runs);
  if (!run)
    return {
      state: "pass",
      message: `${workflow.name} did not run on this commit: none of the files it runs for changed.`,
    };
  if (run.status !== "completed")
    return {
      state: "wait",
      run,
      message: `${workflow.name} is still running on this commit: ${run.html_url}`,
    };
  if (PASSES.has(run.conclusion ?? ""))
    return {
      state: "pass",
      message: `${workflow.name} passed on this commit: ${run.html_url}`,
    };
  const failed = jobs(run)
    .filter(
      (job) =>
        job.status === "completed" &&
        !PASSES.has(job.conclusion ?? "") &&
        job.conclusion !== "cancelled",
    )
    .map((job) => job.name);
  const named = failed.length ? `: ${failed.join(", ")}` : "";
  return {
    state: "fail",
    run,
    message: `${workflow.name} ${run.conclusion} on this commit${named} (${run.html_url}). It turns main red when it fails there, so it holds this pull request too. Fix it and push, or re-run its failed jobs and then this check.`,
  };
}

// ---- GitHub, through scripts/gh.sh ----

class RateLimited extends Error {}

function api<T>(path: string): T {
  const run = spawnSync(GH[0] as string, [...GH.slice(1), "api", path], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (run.status === RATE_LIMITED)
    throw new RateLimited(`GET ${path}: GitHub's rate limit.`);
  if (run.status !== 0)
    throw new Error(
      `GET ${path}: ${(run.stderr ?? "").trim() || `gh exited ${run.status}`}`,
    );
  return JSON.parse(run.stdout) as T;
}

/** A workflow's pull request runs on one commit. */
export function runsOn(
  repository: string,
  workflow: Watched,
  sha: string,
  get: <T>(path: string) => T = api,
): Run[] {
  return get<{ workflow_runs: Run[] }>(
    `repos/${repository}/actions/workflows/${workflow.file}/runs?head_sha=${sha}&event=pull_request&per_page=20`,
  ).workflow_runs;
}

/** A run's jobs, of its latest attempt (one page: a watched workflow has well under 100). */
export function jobsOf(
  repository: string,
  run: Run,
  get: <T>(path: string) => T = api,
): Job[] {
  return get<{ jobs: Job[] }>(
    `repos/${repository}/actions/runs/${run.id}/jobs?per_page=100`,
  ).jobs;
}

/**
 * Every watched workflow's verdict on the head, waiting while one is still running. `sleep` and
 * `now` are the clock (a test's own); a wait past `minutes` fails.
 */
export async function judge(
  repository: string,
  sha: string,
  options: {
    watched?: readonly Watched[];
    minutes?: number;
    get?: <T>(path: string) => T;
    sleep?: (seconds: number) => Promise<void>;
    now?: () => number;
    say?: (line: string) => void;
  } = {},
): Promise<Verdict[]> {
  const get = options.get ?? api;
  const now = options.now ?? Date.now;
  const say = options.say ?? console.log;
  const sleep =
    options.sleep ??
    ((seconds: number) =>
      new Promise((done) => setTimeout(done, seconds * 1000)));
  const deadline = now() + (options.minutes ?? 25) * 60_000;
  const out: Verdict[] = [];
  for (const workflow of others(options.watched)) {
    for (;;) {
      const v = verdict(
        workflow,
        runsOn(repository, workflow, sha, get),
        (run) => jobsOf(repository, run, get),
      );
      if (v.state !== "wait") {
        out.push(v);
        break;
      }
      if (now() >= deadline) {
        out.push({
          state: "fail",
          run: v.run,
          message: `${workflow.name} had not finished on this commit after ${options.minutes ?? 25} minutes (${v.run.html_url}). Re-run this check once it has.`,
        });
        break;
      }
      say(v.message);
      // A minute and up to half a minute more at random, so waiting jobs do not ask on one beat.
      await sleep(60 + Math.floor(Math.random() * 31));
    }
  }
  return out;
}

if (import.meta.main) {
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  const sha = process.argv[2] ?? "";
  try {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repository))
      throw new Error("GITHUB_REPOSITORY is not set.");
    if (!/^[0-9a-f]{40}$/.test(sha))
      throw new Error("Usage: watched-on-pull.ts <head sha>");
    const minutes = Number(process.env.WATCHED_ON_PULL_MINUTES || 25);
    const verdicts = await judge(repository, sha, { minutes });
    for (const v of verdicts)
      console.log(v.state === "fail" ? `::error::${v.message}` : v.message);
    if (verdicts.some((v) => v.state === "fail")) process.exit(1);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.log(
      `::error::${message}${error instanceof RateLimited ? " Could not read the watched workflows' runs; run this check again." : ""}`,
    );
    process.exit(1);
  }
}
