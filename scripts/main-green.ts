#!/usr/bin/env bun
/**
 * Nothing ships from a commit whose CI is not green. With no merge queue a pull request merges on
 * its own run's checks, so the merged tree is first tested by main's own run of the push; a
 * workflow that publishes, signs, releases or deploys runs this first (.github/actions/main-green).
 *
 * Green means, at exactly <sha>:
 *   - main's own CI run of the push (ci.yml, event `push`, branch main) concluded success; or
 *   - Publish release passed its own gate there (its `checks / verify` or `tag and release` job
 *     concluded success), which is how a commit on a release branch, where main's CI does not run,
 *     is held to green CI before its installers are attached.
 * A matching run still in progress is waited for, up to the deadline. Anything else fails, naming
 * what it found.
 *
 * A commit whose run stood down for a batch (cancelled, with the mark scripts/main-batch.ts reads:
 * scripts/ci-settle.ts, mainBatch) is never green on its own. The batch run that covers it, main's
 * next push run that did not stand down too, tested its change only together with the later
 * commits, and a later commit can hide a break in this one (a fix, a revert). So it names the
 * batch's commit to ship instead. A release cut still goes from it while the batch has not failed
 * (cutVerdict), as the release PR runs CI on its tree. A cancelled run without the mark (a time
 * limit, a person) is no batch's, and red as before: on its own commit, and as the run that covers
 * an earlier stand-down, where it is a batch that failed.
 *
 *   bun scripts/main-green.ts <sha>
 *
 * GITHUB_REPOSITORY names the repository; MAIN_GREEN_WAIT_MINUTES (default 60) and
 * MAIN_GREEN_POLL_SECONDS (default 60) bound the wait. MAIN_GREEN_MODE=cut reads once and waits for
 * nothing (cutVerdict, for Create release PR). Everything goes through `gh api`.
 */
import { spawnSync } from "node:child_process";
import { GH } from "./gh";
import { type JobWithSteps, stoodDown } from "./main-batch";

export type Run = {
  id: number;
  path: string;
  event: string;
  head_branch: string | null;
  head_sha: string;
  status: string;
  conclusion: string | null;
  html_url: string;
  created_at?: string;
};
export type Job = {
  name: string;
  status: string;
  conclusion: string | null;
  steps?: JobWithSteps["steps"];
};

export type Verdict =
  | { state: "green"; why: string }
  | { state: "pending"; why: string }
  | {
      state: "red";
      why: string;
      /** Its run stood down for a batch, and how the batch run that covers it stands. */
      batch?: "passed" | "running" | "failed";
    };

const CI = ".github/workflows/ci.yml";
const PUBLISH = ".github/workflows/publish-release.yml";
/**
 * Publish release's jobs that pass only past its own gate on green CI (scripts/release-ci-gate.ts):
 * its call of CI's checks, and the release it then tagged. A run that was no release skips both.
 */
const RELEASE_PASSED = ["checks / verify", "tag and release"];

/**
 * The verdict for <sha> from its runs, and the jobs of each Publish release run among them.
 * `pushRuns`, main's CI push runs at any commit, is read only for a run that stood down for a batch.
 */
export function verdict(
  sha: string,
  runs: Run[],
  jobsOf: (run: Run) => Job[],
  pushRuns: () => Run[] = () => [],
): Verdict {
  const atSha = runs.filter((run) => run.head_sha === sha);
  const mainCi = atSha.filter(
    (run) =>
      run.path === CI && run.event === "push" && run.head_branch === "main",
  );
  const green = mainCi.find((run) => run.conclusion === "success");
  if (green)
    return { state: "green", why: `main's CI passed: ${green.html_url}` };
  for (const run of atSha.filter((r) => r.path === PUBLISH)) {
    const passed = jobsOf(run).find(
      (job) =>
        RELEASE_PASSED.includes(job.name) && job.conclusion === "success",
    );
    if (passed)
      return {
        state: "green",
        why: `Publish release's \`${passed.name}\` passed: ${run.html_url}`,
      };
  }
  const running = mainCi.find((run) => run.status !== "completed");
  if (running)
    return {
      state: "pending",
      why: `main's CI is still running: ${running.html_url}`,
    };
  const done = mainCi.find((run) => run.status === "completed");
  if (
    done?.conclusion === "cancelled" &&
    done.created_at &&
    stoodDown(jobsOf(done))
  ) {
    const batch = coveringRun(done, pushRuns(), jobsOf);
    const alone = `main's CI at ${sha} stood down for a batch, so this commit was never tested on its own: a later commit in the batch can hide a break in it.`;
    if (batch?.status !== "completed")
      return {
        state: "red",
        batch: "running",
        why: `${alone} The batch run ${batch ? `is still going: ${batch.html_url}` : `has not started yet (${done.html_url})`}. Ship the batch's commit once it is green.`,
      };
    if (batch.conclusion === "success")
      return {
        state: "red",
        batch: "passed",
        why: `${alone} The batch run at ${batch.head_sha} passed: ship ${batch.head_sha}, or a later green commit. ${batch.html_url}`,
      };
    return {
      state: "red",
      batch: "failed",
      why: `main's CI at ${sha} stood down for a batch, and the batch run that tested it at ${batch.head_sha} concluded ${batch.conclusion}: ${batch.html_url}. Fix main forward, then ship from a green commit.`,
    };
  }
  if (done)
    return {
      state: "red",
      why: `main's CI at ${sha} concluded ${done.conclusion}: ${done.html_url}. Fix main forward, then ship from a green commit.`,
    };
  return {
    state: "red",
    why: `No run of main's CI, nor Publish release's checks, passed at ${sha}. Ship only a commit on main whose CI is green.`,
  };
}

/**
 * The run that tested a stood-down run's commit: main's first CI push run created after it that did
 * not stand down too (a run in between that did is part of the same batch). Only a confirmed
 * stand-down is passed over: a run cancelled for any other reason, such as a time limit, is the
 * batch's run, and a batch that did not pass. Reads the jobs of each cancelled run it passes.
 */
export function coveringRun(
  stoodDownRun: Run,
  pushRuns: Run[],
  jobsOf: (run: Run) => Job[],
): Run | undefined {
  const after = stoodDownRun.created_at ?? "";
  return pushRuns
    .filter(
      (run) =>
        run.path === CI &&
        run.event === "push" &&
        run.head_branch === "main" &&
        (run.created_at ?? "") > after,
    )
    .sort((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? ""))
    .find((run) => !(run.conclusion === "cancelled" && stoodDown(jobsOf(run))));
}

/**
 * At a release cut (Create release PR), nothing ships yet: the release PR's own required checks run
 * CI on its tree, and Publish release holds the release to green CI on that tree
 * (scripts/release-ci-gate.ts), reusing main's run when one passed. So the cut does not wait for
 * main's CI. It stops only on what is already known bad: main's CI concluded at this commit, and
 * not in success, with no green result there.
 */
export function cutVerdict(
  sha: string,
  runs: Run[],
  jobsOf: (run: Run) => Job[],
  pushRuns: () => Run[] = () => [],
): { go: boolean; why: string } {
  const result = verdict(sha, runs, jobsOf, pushRuns);
  if (result.state === "green") return { go: true, why: result.why };
  const failed = runs.find(
    (run) =>
      run.head_sha === sha &&
      run.path === CI &&
      run.event === "push" &&
      run.head_branch === "main" &&
      run.status === "completed",
  );
  // A run that stood down for a batch is completed but no verdict: only a failed batch stops the cut.
  if (
    failed &&
    result.state === "red" &&
    result.batch !== "passed" &&
    result.batch !== "running"
  )
    return { go: false, why: result.why };
  if (result.state === "red" && result.batch)
    return {
      go: true,
      why: `${result.why} The release PR's own checks run CI on its tree, and Publish release ships it only on green CI there.`,
    };
  return {
    go: true,
    why: `main's CI has not finished at ${sha}; the release PR's own checks run CI on its tree, and Publish release ships it only on green CI there. ${result.why}`,
  };
}

function api<T>(path: string): T {
  const [bash, ...gh] = GH as [string, ...string[]];
  const run = spawnSync(bash, [...gh, "api", path], { encoding: "utf8" });
  if (run.status !== 0) throw new Error(`gh api ${path}: ${run.stderr.trim()}`);
  return JSON.parse(run.stdout) as T;
}

if (import.meta.main) {
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  const sha = process.argv[2] ?? "";
  if (!repository || !/^[0-9a-f]{40}$/.test(sha)) {
    console.log(
      "::error::Usage: GITHUB_REPOSITORY=<owner/repo> bun scripts/main-green.ts <40-hex sha>",
    );
    process.exit(2);
  }
  const read = () => {
    // By workflow: a commit's runs of every workflow, housekeeping included, run past one page.
    const runs = ["ci.yml", "publish-release.yml"].flatMap(
      (file) =>
        api<{ workflow_runs: Run[] }>(
          `repos/${repository}/actions/workflows/${file}/runs?head_sha=${sha}&per_page=100`,
        ).workflow_runs,
    );
    const jobsOf = (run: Run) =>
      api<{ jobs: Job[] }>(
        `repos/${repository}/actions/runs/${run.id}/jobs?per_page=100`,
      ).jobs;
    // Only for a run that stood down for a batch: one more request.
    const pushRuns = () =>
      api<{ workflow_runs: Run[] }>(
        `repos/${repository}/actions/workflows/ci.yml/runs?branch=main&event=push&per_page=100`,
      ).workflow_runs;
    return { runs, jobsOf, pushRuns };
  };
  if (process.env.MAIN_GREEN_MODE === "cut") {
    const { runs, jobsOf, pushRuns } = read();
    const result = cutVerdict(sha, runs, jobsOf, pushRuns);
    console.log(result.why);
    if (result.go) process.exit(0);
    console.log(`::error title=Main is red at this commit::${result.why}`);
    process.exit(1);
  }
  const deadline =
    Date.now() + Number(process.env.MAIN_GREEN_WAIT_MINUTES ?? "60") * 60_000;
  const poll = Number(process.env.MAIN_GREEN_POLL_SECONDS ?? "60") * 1000;
  for (;;) {
    const { runs, jobsOf, pushRuns } = read();
    const result = verdict(sha, runs, jobsOf, pushRuns);
    console.log(result.why);
    if (result.state === "green") process.exit(0);
    if (result.state === "red" || Date.now() >= deadline) {
      console.log(
        `::error title=Main is not green at this commit::${result.why}`,
      );
      process.exit(1);
    }
    await Bun.sleep(poll);
  }
}
