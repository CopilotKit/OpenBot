import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DISCOVERY_SECONDS,
  failedJobs,
  type Run,
  STOP_ARTIFACT,
  stillFinishing,
  toCancel,
  watchedRuns,
  watchIsOver,
} from "./ci-stop";

const ROOT = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const yaml = <T>(path: string) => Bun.YAML.parse(read(path)) as T;

type Step = {
  if?: string;
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
};
type Job = {
  if?: string;
  uses?: string;
  steps?: Step[];
  permissions?: Record<string, string>;
};
type Workflow = {
  on: Record<string, unknown>;
  permissions?: Record<string, string>;
  jobs: Record<string, Job>;
};

const STOP = "$/.github/actions/stop-on-failure";
const watcher = yaml<Workflow>(".github/workflows/ci-stop.yml");
const watchStep = watcher.jobs.watch.steps?.find((step) =>
  step.run?.includes("scripts/ci-stop.ts"),
);
const WATCHED = (watchStep?.env?.WORKFLOWS ?? "").split(",");

// The pull request's head commit, with the shapes the runs API returns.
const SHA = "7a2ebbe0f1e84b98b9a0ebb3fe08c7f6b69ad9ab";
const run = (overrides: Partial<Run>): Run => ({
  id: 46580387524,
  path: ".github/workflows/ci.yml",
  event: "pull_request",
  status: "in_progress",
  head_sha: SHA,
  ...overrides,
});
const ci = run({});
const desktop = run({ id: 46580387530, path: ".github/workflows/desktop.yml" });
const PRIMARY = ".github/workflows/ci.yml";

describe("a pull request's checks stop at the first failure", () => {
  test("a failure in CI cancels CI and the pull request's Desktop run", () => {
    expect(toCancel(ci, [ci, desktop], PRIMARY, new Set())).toEqual([
      ci,
      desktop,
    ]);
  });

  test("a failure in Desktop cancels only Desktop: CI's required check is not made red by it", () => {
    expect(toCancel(desktop, [ci, desktop], PRIMARY, new Set())).toEqual([
      desktop,
    ]);
  });

  test("a run already over, or already cancelled, is not cancelled again", () => {
    const over = { ...desktop, status: "completed" };
    expect(toCancel(ci, [ci, over], PRIMARY, new Set())).toEqual([ci]);
    expect(toCancel(ci, [ci, desktop], PRIMARY, new Set([ci.id]))).toEqual([
      desktop,
    ]);
  });

  test("only this commit's pull request runs of the watched workflows are watched, the newest of each", () => {
    const runs = [
      run({ id: 1 }),
      run({ id: 3 }),
      run({ id: 2, path: ".github/workflows/desktop.yml@refs/pull/9/merge" }),
      run({ id: 4, event: "merge_group" }),
      run({ id: 5, event: "push" }),
      run({ id: 6, head_sha: "66ccfe4428cd9a2fa3181391d465bdda0cfca765" }),
      run({ id: 7, path: ".github/workflows/desktop-upgrade.yml" }),
    ];
    expect(
      watchedRuns(runs, [PRIMARY, ".github/workflows/desktop.yml"], SHA).map(
        (watched) => watched.id,
      ),
    ).toEqual([3, 2]);
  });

  // The jobs API while a failed shard runs its mark: in progress, a failed step, no conclusion yet.
  const finishing = {
    name: "tests (shard 5 of 5)",
    status: "in_progress",
    conclusion: null,
    steps: [
      { conclusion: "success" },
      { conclusion: "failure" },
      { conclusion: null },
    ],
  };
  const others = [
    { name: "tests (shard 1 of 5)", status: "in_progress", conclusion: null },
    { name: "API spec", status: "completed", conclusion: "success" },
  ];

  test("the log names the failed job while it is still running its mark", () => {
    const failed = {
      name: "static",
      status: "completed",
      conclusion: "failure",
    };
    expect(failedJobs([finishing, ...others, failed])).toEqual([
      "tests (shard 5 of 5)",
      "static",
    ]);
  });

  // Cancelled while it ran its last steps, a failed job is recorded as cancelled, and the pull
  // request shows no red job naming the failure (seen on the first live run).
  test("the run is not cancelled while its failed job is still finishing", () => {
    expect(stillFinishing([finishing, ...others])).toBe(true);
    const done = { ...finishing, status: "completed", conclusion: "failure" };
    expect(stillFinishing([done, ...others])).toBe(false);
  });

  test("the watch ends once every run is over or cancelled, and not before a late run could appear", () => {
    const over = { ...ci, status: "completed" };
    expect(watchIsOver([over], new Set(), DISCOVERY_SECONDS - 1)).toBe(false);
    expect(watchIsOver([over], new Set(), DISCOVERY_SECONDS)).toBe(true);
    expect(watchIsOver([ci], new Set(), DISCOVERY_SECONDS)).toBe(false);
    expect(watchIsOver([ci], new Set([ci.id]), DISCOVERY_SECONDS)).toBe(true);
    expect(watchIsOver([], new Set(), DISCOVERY_SECONDS)).toBe(true);
  });
});

describe("the workflows stop a pull request's checks, and nothing else", () => {
  test("ci-stop.yml: runs on pull requests only, never from a fork, and may cancel", () => {
    expect(Object.keys(watcher.on)).toEqual(["pull_request"]);
    expect(watcher.permissions).toEqual({});
    expect(watcher.jobs.watch.if).toBe(
      "github.event.pull_request.head.repo.full_name == github.repository",
    );
    expect(watcher.jobs.watch.permissions).toEqual({
      actions: "write",
      contents: "read",
    });
    expect(watchStep?.env?.GH_TOKEN).toMatch(/^\$\{\{ github\.token \}\}$/);
    expect(watchStep?.env?.HEAD_SHA).toMatch(
      /^\$\{\{ github\.event\.pull_request\.head\.sha \}\}$/,
    );
  });

  test("ci-stop.yml: watches CI first, as the primary workflow, then Desktop, both run on pull requests", () => {
    expect(WATCHED).toEqual([
      ".github/workflows/ci.yml",
      ".github/workflows/desktop.yml",
    ]);
    for (const path of WATCHED)
      expect(Object.keys(yaml<Workflow>(path).on)).toContain("pull_request");
  });

  test("the mark is left only on a pull request from this repository, under the name the watcher reads", () => {
    const action = yaml<{ runs: { using: string; steps: Step[] } }>(
      ".github/actions/stop-on-failure/action.yml",
    );
    expect(action.runs.using).toBe("composite");
    for (const step of action.runs.steps)
      expect(step.if).toBe(
        "always() && github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository",
      );
    const upload = action.runs.steps.find((step) =>
      step.uses?.startsWith("actions/upload-artifact@"),
    );
    expect(upload?.with?.name).toBe(STOP_ARTIFACT);
    expect(upload?.with?.overwrite).toBe(true);
  });

  for (const path of WATCHED) {
    test(`${path}: every job but verify ends by marking its run when it fails`, () => {
      const workflow = yaml<Workflow>(path);
      const missing = Object.entries(workflow.jobs)
        .filter(([id, job]) => id !== "verify" && job.steps)
        .filter(([, job]) => {
          const last = job.steps?.at(-1);
          return last?.uses !== STOP || last.if !== "failure()";
        })
        .map(([id]) => id);
      expect(missing).toEqual([]);
    });

    // The release calls CI and Desktop granting `actions: read`, and a called job cannot ask for
    // more than its caller grants: one that did would stop the release's call from starting.
    test(`${path}: no job asks for more than the release's call grants it`, () => {
      const workflow = yaml<Workflow>(path);
      for (const job of Object.values(workflow.jobs))
        for (const [scope, level] of Object.entries(job.permissions ?? {}))
          expect(`${scope}: ${level}`).not.toMatch(/write/);
      expect(workflow.permissions).toEqual({ contents: "read" });
    });
  }

  test("ci.yml: verify still runs on a cancelled run and counts a cancelled check as a failure", () => {
    const verify = yaml<Workflow>(".github/workflows/ci.yml").jobs.verify;
    expect(verify.if).toBe("always()");
    const script = verify.steps?.find((step) => step.run)?.run ?? "";
    expect(script).toContain("success|skipped) ;;");
    expect(script).toContain('*) echo "::error::A required check reported');
  });
});
