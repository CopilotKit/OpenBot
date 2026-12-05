/**
 * Re-run CI's release note check when a pull request's description is edited
 * (.github/workflows/release-note-edited.yml).
 *
 * A pull request's release note is in its description (scripts/release-note-check.ts), and editing a
 * description starts no CI run. So when CI's run of the pull request's head has finished with its
 * `release note` check failed or cancelled, this re-runs that run's failed jobs: the check reads the
 * description again, and `verify` follows it.
 *
 * Usage: bun scripts/release-note-edited.ts
 *
 * Env: REPOSITORY, HEAD_SHA and GH_TOKEN (actions: write).
 */

export type Job = { name: string; conclusion: string | null };

/** The conclusion of the run's `release note` job, or "" when it has none or did not run. */
export function releaseNote(jobs: Job[]): string {
  return jobs.find((job) => job.name === "release note")?.conclusion ?? "";
}

/**
 * Whether a `release note` check that ended so is re-run when the description is edited. A failing
 * check stops its own run (.github/actions/stop-on-failure), and the stop cancels the check's job
 * too, so a failed check most often reports "cancelled". `gh run rerun --failed` re-runs cancelled
 * jobs as well as failed ones.
 */
export function rerunsOnEdit(conclusion: string): boolean {
  return conclusion === "failure" || conclusion === "cancelled";
}

// ---------------------------------------------------------------------------------------------

function gh(args: string[]): string {
  const result = Bun.spawnSync(["gh", "api", ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0)
    throw new Error(
      `gh api ${args.join(" ")}: ${result.stderr.toString().trim()}`,
    );
  return result.stdout.toString();
}

if (import.meta.main) {
  const repository = process.env.REPOSITORY ?? "";
  const head = process.env.HEAD_SHA ?? "";
  if (!repository || !head) {
    console.error("REPOSITORY and HEAD_SHA must be set.");
    process.exit(2);
  }
  const runs = JSON.parse(
    gh([
      `repos/${repository}/actions/workflows/ci.yml/runs?head_sha=${head}&event=pull_request&per_page=1`,
    ]),
  ) as { workflow_runs: { id: number; status: string }[] };
  const run = runs.workflow_runs[0];
  if (!run) {
    console.log(
      `CI has not run on ${head} yet. Its release note check will read this description.`,
    );
    process.exit(0);
  }
  if (run.status !== "completed") {
    console.log(
      `CI's run ${run.id} is still going. Its release note check runs last and reads this description.`,
    );
    process.exit(0);
  }
  const { jobs } = JSON.parse(
    gh([
      `repos/${repository}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`,
    ]),
  ) as { jobs: Job[] };
  const note = releaseNote(jobs);
  if (!rerunsOnEdit(note)) {
    console.log(
      `CI's run ${run.id} has its release note check at '${note || "not run"}'. Nothing to re-run.`,
    );
    process.exit(0);
  }
  const rerun = Bun.spawnSync(
    ["gh", "run", "rerun", String(run.id), "--failed", "--repo", repository],
    { stdout: "inherit", stderr: "inherit" },
  );
  if (rerun.exitCode !== 0) process.exit(rerun.exitCode ?? 1);
  console.log(
    `Re-ran the failed jobs of CI's run ${run.id}, so the release note check reads the edited description.`,
  );
}
