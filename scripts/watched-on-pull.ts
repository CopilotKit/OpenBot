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
 * A workflow outside its paths holds nothing. An applicable Desktop plan must have run for this
 * ready pull request and target, including when its head did not change. A run still going is
 * waited for, looking about once a minute (scripts/api-polls.ts). A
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
import { readFileSync } from "node:fs";
import {
  lifecycle,
  predatesLifecycle,
  type Pull,
  requireLifecycle,
  validationOrigin,
} from "./ci-ready";
import {
  attemptOrder,
  checkedAttempt,
  completeList,
  eventScope,
  exactPull,
  type Job as EvidenceJob,
  possiblePull,
  type Run as EvidenceRun,
  sameAttempt,
  workflowPath,
} from "./ci-evidence";
import { desktopProof } from "./desktop-ci-jobs";
import { GH, RATE_LIMITED } from "./gh";
import { type Run, WATCHED, type Watched } from "./main-is-green";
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
  steps?: { name: string; conclusion: string | null }[];
};

export type Verdict =
  | { state: "pass"; message: string; run?: Run }
  | { state: "wait"; message: string; run?: Run }
  | { state: "fail"; message: string; run?: Run };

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
  let run = resultOf(runs);
  if (workflow.file === "desktop.yml") {
    // A skipped planner has no Desktop evidence. Read the prior applicable run instead.
    while (
      run?.status === "completed" &&
      jobs(run).some(
        (job) => job.name === "changes" && job.conclusion === "skipped",
      )
    ) {
      const skipped = run.id;
      runs = runs.filter((item) => item.id !== skipped);
      run = resultOf(runs);
    }
  }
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
      run,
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

export function desktopPaths(paths: string[], cwd = process.cwd()) {
  // CI checks out the PR merge. The first parent removes changes made on the target alone;
  // retaining both sides of a rename catches a Desktop file moved outside its trigger scope.
  const diff = spawnSync(
    "git",
    ["diff", "--no-renames", "--name-only", "-z", "HEAD^1", "HEAD"],
    { cwd, encoding: "utf8" },
  );
  if (diff.status !== 0)
    throw new Error(
      "Could not read the complete pull request diff for Desktop.",
    );
  const globs = paths.map((path) => ({
    include: !path.startsWith("!"),
    glob: new Bun.Glob(path.replace(/^!/, "")),
  }));
  return diff.stdout
    .split("\0")
    .some((file) =>
      globs.reduce(
        (matched, { include, glob }) => (glob.match(file) ? include : matched),
        false,
      ),
    );
}

type DesktopPolicy = {
  pull: Pull;
  expected: boolean;
  history: ReturnType<typeof lifecycle>;
};
type DesktopRun = Run & EvidenceRun;

function desktopVerdict(
  repository: string,
  { pull, expected, history }: DesktopPolicy,
  get: <T>(path: string) => T,
): Verdict {
  if (!expected)
    return {
      state: "pass",
      message: "Desktop paths are outside the pull request diff.",
    };
  const wait = {
    state: "wait",
    message:
      "Waiting for Desktop validation for this ready pull request and target.",
  } as const;
  const prefix = `repos/${repository}/actions`;
  const latest = (timeline: typeof history) => {
    const page = get<{ workflow_runs: DesktopRun[]; total_count: number }>(
      `${prefix}/workflows/desktop.yml/runs?head_sha=${pull.head.sha}&event=pull_request&per_page=100`,
    );
    const runs = completeList(
      page.workflow_runs,
      page.total_count,
      "Desktop workflow history",
    );
    for (const run of attemptOrder(
      runs.filter((candidate) => possiblePull(pull, candidate)),
    )) {
      if (predatesLifecycle(timeline, run.created_at)) continue;
      if (
        workflowPath(run) !== ".github/workflows/desktop.yml" ||
        !Number.isSafeInteger(run.workflow_id) ||
        (run.workflow_id ?? 0) < 1
      )
        throw new Error(
          "Likely-current Desktop run has conflicting workflow identity.",
        );
      const jobs = checkedAttempt(
        run,
        get<{ jobs: EvidenceJob[]; total_count: number }>(
          `${prefix}/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`,
        ),
      );
      const event = eventScope(run, jobs, pull);
      if (
        event &&
        (event.kind === "metadata" ||
          event.kind === "draft" ||
          predatesLifecycle(timeline, validationOrigin(run, event.updatedAt)))
      )
        continue;
      return { run: run as DesktopRun, jobs };
    }
  };
  const evidence = latest(history);
  if (!evidence) return wait;
  const { run, jobs } = evidence;
  if (run.status !== "completed") return { ...wait, run };
  try {
    if (!exactPull(pull, run))
      throw new Error(
        "Likely-current Desktop evidence has incomplete or conflicting PR or target identity.",
      );
    const proof = desktopProof(run, jobs, pull);
    const origin = validationOrigin(run, proof.updatedAt);
    requireLifecycle(origin, history, proof.action);
    const fresh = get<DesktopRun>(`${prefix}/runs/${run.id}`);
    const refreshed = lifecycle(
      `repos/${repository}/issues/${pull.number}/timeline`,
      get,
    );
    const current = latest(refreshed)?.run;
    if (!sameAttempt(run, fresh) || !current || !sameAttempt(run, current))
      throw new Error(
        "Desktop validation changed while its evidence was read.",
      );
    const live = get<Pull>(`repos/${repository}/pulls/${pull.number}`);
    if (
      live.number !== pull.number ||
      live.state !== "open" ||
      live.draft !== false ||
      live.head.sha !== pull.head.sha ||
      live.head.ref !== pull.head.ref ||
      live.head.repo.full_name !== pull.head.repo.full_name ||
      live.base.ref !== pull.base.ref
    )
      throw new Error(
        "The ready pull request or its target changed during Desktop validation.",
      );
    requireLifecycle(origin, refreshed, proof.action);
    return {
      state: "pass",
      run,
      message: `Desktop passed in attempt ${run.run_attempt}: ${run.html_url}`,
    };
  } catch (error) {
    return {
      state: "fail",
      run,
      message: error instanceof Error ? error.message : String(error),
    };
  }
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
    desktop?: DesktopPolicy;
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
    const desktop =
      workflow.file === "desktop.yml" ? options.desktop : undefined;
    for (;;) {
      const v = desktop
        ? desktopVerdict(repository, desktop, get)
        : verdict(workflow, runsOn(repository, workflow, sha, get), (run) =>
            jobsOf(repository, run, get),
          );
      if (v.state !== "wait") {
        out.push(v);
        break;
      }
      if (now() >= deadline) {
        out.push({
          state: "fail",
          run: v.run,
          message: `${workflow.name} had not finished current validation on this commit after ${options.minutes ?? 25} minutes${v.run ? ` (${v.run.html_url})` : ""}.`,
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
    let desktop: DesktopPolicy | undefined;
    if (process.env.GITHUB_EVENT_NAME === "pull_request") {
      const { pull_request: pull } = JSON.parse(
        readFileSync(process.env.GITHUB_EVENT_PATH ?? "", "utf8"),
      ) as { pull_request: Pull };
      if (pull.head.sha !== sha)
        throw new Error("The Desktop lookup does not match this pull request.");
      const workflow = Bun.YAML.parse(
        readFileSync(".github/workflows/desktop.yml", "utf8"),
      ) as { on: { pull_request: { paths: string[] } } };
      const expected = desktopPaths(workflow.on.pull_request.paths);
      desktop = {
        pull,
        expected,
        history: expected
          ? lifecycle(`repos/${repository}/issues/${pull.number}/timeline`, api)
          : [],
      };
    }
    const verdicts = await judge(repository, sha, { minutes, desktop });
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
