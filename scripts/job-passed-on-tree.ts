/**
 * Whether a job already passed on this exact tree, so a run does not do it again: the rule
 * scripts/release-ci-gate.ts holds publishing to (a test is not run again on code that already
 * passed it), for a single job of one workflow.
 *
 * The signing workflows (desktop-macos-signing.yml, desktop-signing.yml) run their regression job
 * before they sign. On a release that job had already passed on the release PR, and on main's push
 * of the release commit, with the very same tree, and it ran again on the critical path to Latest.
 * Their `reuse` job runs this first, and the regression job runs only when it says no.
 *
 * A job counts when:
 * - its run is of the same workflow file, in this repository (not a fork's), finished, and is not
 *   the current run;
 * - the run's head commit has exactly this tree (`head_commit.tree_id`, as the Actions API lists
 *   it). The regression jobs check out that head commit, a pull request's included
 *   (`github.event.pull_request.head.sha`), so a run tested exactly its head's tree;
 * - the job, by name, in the run's latest attempt, concluded `success`. A job that was skipped
 *   (one that reused an earlier pass itself) proves nothing new and never counts, and neither does
 *   one that failed, was cancelled or is missing.
 *
 * Fail closed: anything this cannot read or is not sure of says no, and the job runs.
 *
 * Usage, from the root of a checkout of the commit being signed (any depth):
 *
 *   bun scripts/job-passed-on-tree.ts <workflow file> <job name>
 *
 * Env: GITHUB_REPOSITORY and GH_TOKEN, for `gh`; GITHUB_RUN_ID, the current run, left out. Writes
 * `passed` (`true` or `false`) and `run` (the run that stands in, or empty) to $GITHUB_OUTPUT, and why
 * to $GITHUB_STEP_SUMMARY, when set. Exits 0 either way: a no is an answer, not a failure.
 */
import { appendFileSync } from "node:fs";
import { GH } from "./gh";

// The shapes scripts/release-ci-gate.ts reads (its CiRun and CiJob), written out here so the
// signing workflows' sparse `reuse` checkout needs only this file and scripts/gh.*.

/** A workflow run's fields this reads, as the Actions API lists them, with its head commit's tree. */
export type TreeRun = {
  id: number;
  html_url: string;
  path: string;
  status: string;
  conclusion: string | null;
  head_repository?: { full_name?: string } | null;
  head_commit?: { id?: string; tree_id?: string } | null;
};

/** The fields of a run's job this reads, as the Actions API returns them. */
export type CiJob = { name: string; conclusion: string | null };

/** How many runs of the workflow are listed: its most recent, one page. */
export const RUNS_LISTED = 100;

/** How many of the runs with this tree are asked about, newest first. */
export const MAX_ASKED = 10;

export type TreeState =
  | { state: "passed"; run: TreeRun }
  | { state: "none"; reason: string };

const sameRepository = (run: TreeRun, repository: string) =>
  run.head_repository?.full_name?.toLowerCase() === repository.toLowerCase();

/** The runs of `workflow` that tested exactly `tree`, newest first, the current run left out. */
export function runsOnTree(
  runs: TreeRun[],
  workflow: string,
  tree: string,
  repository: string,
  currentRun?: number,
): TreeRun[] {
  return runs
    .filter(
      (run) =>
        run.id !== currentRun &&
        run.path === `.github/workflows/${workflow}` &&
        run.status === "completed" &&
        sameRepository(run, repository) &&
        run.head_commit?.tree_id === tree,
    )
    .sort((a, b) => b.id - a.id);
}

/** Whether `job` passed, by itself, in a run of `workflow` on exactly `tree`. */
export function passedOnTree(
  runs: TreeRun[],
  workflow: string,
  job: string,
  tree: string,
  repository: string,
  jobsOf: (run: TreeRun) => CiJob[],
  currentRun?: number,
): TreeState {
  if (!/^[0-9a-f]{40}$/.test(tree)) {
    return { state: "none", reason: `${tree} is not a tree` };
  }
  const onTree = runsOnTree(runs, workflow, tree, repository, currentRun);
  if (onTree.length === 0) {
    return {
      state: "none",
      reason: `no finished run of ${workflow} tested tree ${tree}`,
    };
  }
  const outcomes: string[] = [];
  for (const run of onTree.slice(0, MAX_ASKED)) {
    const found = jobsOf(run).find((candidate) => candidate.name === job);
    if (found?.conclusion === "success") return { state: "passed", run };
    outcomes.push(
      `${run.html_url}: ${found ? (found.conclusion ?? "unfinished") : "no such job"}`,
    );
  }
  return {
    state: "none",
    reason: `"${job}" did not pass by itself on tree ${tree} (${outcomes.join("; ")})`,
  };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function run(cmd: string[]): string {
  const result = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) {
    throw new Error(`${cmd.join(" ")}: ${result.stderr.toString().trim()}`);
  }
  return result.stdout.toString();
}

/** The workflow's most recent finished runs, one page, through scripts/gh.sh. */
export function listRuns(repository: string, workflow: string): TreeRun[] {
  const body = JSON.parse(
    run([
      ...GH,
      "api",
      `repos/${repository}/actions/workflows/${workflow}/runs?status=completed&per_page=${RUNS_LISTED}`,
    ]),
  ) as { workflow_runs?: unknown };
  if (!Array.isArray(body.workflow_runs)) {
    throw new Error(`gh api gave no workflow_runs for ${workflow}`);
  }
  return body.workflow_runs as TreeRun[];
}

/** A run's jobs, its latest attempt, through scripts/gh.sh. */
export function listJobs(repository: string, ciRun: TreeRun): CiJob[] {
  const body = JSON.parse(
    run([
      ...GH,
      "api",
      `repos/${repository}/actions/runs/${ciRun.id}/jobs?filter=latest&per_page=100`,
    ]),
  ) as { jobs?: unknown };
  if (!Array.isArray(body.jobs)) {
    throw new Error(`gh api gave no jobs for run ${ciRun.id}`);
  }
  return body.jobs as CiJob[];
}

function writeOutput(name: string, value: string) {
  const file = process.env.GITHUB_OUTPUT;
  if (file) appendFileSync(file, `${name}=${value}\n`);
}

if (import.meta.main) {
  const [workflow, job] = process.argv.slice(2);
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  let state: TreeState;
  try {
    if (!workflow || !job || !repository) {
      throw new Error(
        "Usage: GITHUB_REPOSITORY=<owner/repo> bun scripts/job-passed-on-tree.ts <workflow file> <job name>",
      );
    }
    const tree = run(["git", "rev-parse", "HEAD^{tree}"]).trim();
    state = passedOnTree(
      listRuns(repository, workflow),
      workflow,
      job,
      tree,
      repository,
      (ciRun) => listJobs(repository, ciRun),
      Number(process.env.GITHUB_RUN_ID) || undefined,
    );
  } catch (error) {
    state = {
      state: "none",
      reason: `it could not be read, so it runs: ${message(error)}`,
    };
  }
  const line =
    state.state === "passed"
      ? `"${job}" already passed on this exact tree: ${state.run.html_url}. It does not run again.`
      : `"${job}" runs: ${state.reason}.`;
  console.log(line);
  writeOutput("passed", String(state.state === "passed"));
  writeOutput("run", state.state === "passed" ? state.run.html_url : "");
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
  }
}
