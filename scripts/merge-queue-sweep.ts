/**
 * Cancel the merge queue's abandoned runs (.github/workflows/merge-queue-sweep.yml).
 *
 * The merge queue builds each group on a ref of its own (gh-readonly-queue/main/pr-<n>-<sha>). When
 * a group is rebuilt (a pull request merged past the queue, a group ahead of it failing or leaving),
 * the queue deletes its ref and starts a new group, but GitHub leaves the old group's runs queued.
 * Each is a full CI run, so they took the 16-core runners from everything else: on 2 December 59 of
 * them were queued at once, for groups the queue had already dropped. This cancels every active
 * merge_group run whose ref no longer exists. A run on a live ref is never touched.
 *
 * Usage: bun scripts/merge-queue-sweep.ts [--dry-run]
 *
 * Env: GITHUB_REPOSITORY and GH_TOKEN (contents: read, actions: write).
 */

export type Run = {
  id: number;
  name: string;
  event: string;
  status: string;
  head_branch: string | null;
};

/** The prefix of every merge queue ref, as a branch name. */
export const QUEUE_PREFIX = "gh-readonly-queue/";

const ACTIVE = ["queued", "in_progress", "pending", "waiting", "requested"];

/** The active merge_group runs whose queue ref is gone: the ones to cancel. */
export function abandoned(runs: Run[], liveRefs: Set<string>): Run[] {
  return runs.filter(
    (run) =>
      run.event === "merge_group" &&
      ACTIVE.includes(run.status) &&
      run.head_branch?.startsWith(QUEUE_PREFIX) === true &&
      !liveRefs.has(run.head_branch),
  );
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
  const dryRun = process.argv.includes("--dry-run");
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  if (!repository) {
    console.error("GITHUB_REPOSITORY is not set.");
    process.exit(2);
  }
  // The runs first, then the refs: a group's ref exists before its runs do, so every run read here
  // has its ref in the list read after it, unless the queue has dropped that group since.
  const runs: Run[] = [];
  for (const status of ACTIVE) {
    const pages = JSON.parse(
      gh([
        `repos/${repository}/actions/runs?event=merge_group&status=${status}&per_page=100`,
        "--paginate",
        "--slurp",
      ]),
    ) as { workflow_runs: Run[] }[];
    for (const page of pages) runs.push(...page.workflow_runs);
  }
  const refs = JSON.parse(
    gh([
      `repos/${repository}/git/matching-refs/heads/${QUEUE_PREFIX}`,
      "--paginate",
      "--slurp",
    ]),
  ) as { ref: string }[][];
  const live = new Set(
    refs.flat().map((ref) => ref.ref.replace(/^refs\/heads\//, "")),
  );
  const targets = abandoned(runs, live);
  console.log(
    `${live.size} live queue refs; ${runs.length} active merge_group runs; ${targets.length} abandoned.`,
  );
  let failed = 0;
  for (const run of targets) {
    console.log(
      `${dryRun ? "Would cancel" : "Cancelling"} run ${run.id} (${run.name}, ${run.head_branch}).`,
    );
    if (dryRun) continue;
    try {
      // Force: a dropped group's `verify` runs always() and would otherwise still take a runner.
      gh([
        "-X",
        "POST",
        `repos/${repository}/actions/runs/${run.id}/force-cancel`,
      ]);
    } catch (error) {
      // A run that ended between the read and the cancel answers 409; anything else is reported.
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes("409")) {
        failed++;
        console.error(`::warning::Could not cancel run ${run.id}: ${message}`);
      }
    }
  }
  if (failed > 0) process.exit(1);
}
