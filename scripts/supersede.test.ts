/**
 * Supersede (.github/workflows/supersede.yml) ends a pull request's older heads' runs when a newer
 * run is requested, always() jobs included, and touches nothing else.
 *
 * WHY (10 Dec 2026). A newer push's concurrency group cancelled the older head's CI run, but that
 * run's always() jobs (`tests`, `verify`) still waited for a standard runner, 15 and 10 minutes, and
 * the group stayed held: the new head's CI sat pending for 24 minutes. Nothing in the pending new
 * run can run to clear it.
 *
 * Its real script runs against a fake `gh` that lists and force-cancels as GitHub's API does
 * (scripts/fake-gh-runs.ts); the job's own `if` is evaluated with GitHub's expression evaluator.
 */
import { afterAll, describe, expect, test, setDefaultTimeout } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { data, Evaluator, Lexer, Parser } from "@actions/expressions";
import {
  type FakeRun,
  fakeGitHub,
  ours,
  SHA,
  type Step,
  stepEnv,
} from "./fake-gh-runs";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (162 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");
const REPOSITORY = "CopilotKit/OpenBot";
type Job = { if?: string; steps: Step[]; permissions?: Record<string, string> };
const workflow = Bun.YAML.parse(
  readFileSync(join(ROOT, ".github/workflows/supersede.yml"), "utf8"),
) as {
  on: { workflow_run: { workflows: string[]; types: string[] } };
  jobs: { supersede: Job };
};
const job = workflow.jobs.supersede;
const step = job.steps.find((one) => one.run?.includes("force-cancel"));

const fake = fakeGitHub(REPOSITORY);
afterAll(fake.cleanup);
const { run } = fake;

/** The run that started Supersede: the newer head's, requested just now. */
const TRIGGER = 5000;
const NEWER = "9".repeat(40);

function supersede(
  runs: FakeRun[],
  head: { sha?: string; branch?: string } = {},
) {
  const env = stepEnv(step, {
    "github.token": "token",
    "github.repository": REPOSITORY,
    "github.event.workflow_run.id": String(TRIGGER),
    "github.event.workflow_run.head_sha": head.sha ?? NEWER,
    "github.event.workflow_run.head_branch": head.branch ?? ours.head_branch,
  });
  return fake.bash(step?.run ?? "", env, runs);
}

/** A run of an older head that was cancelled but whose always() jobs still wait for a runner. */
const stale = (id: number, file: string) =>
  run(id, file, {
    status: "in_progress",
    jobs: [
      fake.job("tests (shard 1 of 5)", "cancelled", ["success", "cancelled"]),
      fake.job("verify", null, [null], { ends_at_look: 1000 }),
    ],
  });

describe("a newer head's run ends the older heads' runs", () => {
  test("an older head's run whose always() jobs still wait is force-cancelled; the newer head's and everyone else's are not", () => {
    const after = supersede([
      stale(100, "ci.yml"),
      run(101, "desktop.yml", { status: "queued" }),
      // The newer head's own runs, the one that started this among them.
      run(TRIGGER, "ci.yml", { head_sha: NEWER, status: "pending" }),
      run(TRIGGER + 1, "desktop.yml", { head_sha: NEWER }),
      // Created after the trigger: never an older head's, whatever its commit.
      run(TRIGGER + 2, "ci.yml", { head_sha: SHA, status: "queued" }),
      // Already over.
      run(102, "ci.yml", { status: "completed" }),
      // Another pull request's, and a fork's of the same branch name.
      run(103, "ci.yml", { head_branch: "fix/theirs" }),
      run(104, "ci.yml", { repo: "someone/OpenBot" }),
    ]);
    expect(after.forceCancelled).toEqual(["100", "101"]);
    expect(after.cancelled).toEqual([]);
    const ended = after.runs.find((one) => one.id === 100);
    expect(ended?.status).toBe("completed");
    // The always() job that was waiting never runs.
    expect(ended?.jobs?.find((one) => one.name === "verify")?.conclusion).toBe(
      "cancelled",
    );
  });

  test("a branch name or commit that could break out of the run filter is refused, and nothing is listed or cancelled", () => {
    // A branch name may hold a quote (git check-ref-format allows it); it goes into the jq filter.
    for (const head of [
      { branch: 'x" or true or "' },
      { branch: "x\\" },
      { sha: '" or true or "' },
    ]) {
      const after = supersede([stale(100, "ci.yml")], head);
      expect(after.lists).toBe(0);
      expect(after.forceCancelled).toEqual([]);
    }
  });

  test("with no older head's run left, it does nothing", () => {
    const after = supersede([
      run(TRIGGER, "ci.yml", { head_sha: NEWER, status: "pending" }),
    ]);
    expect(after.forceCancelled).toEqual([]);
  });
});

describe("it runs no pull request's code, and only for this repository's pull requests", () => {
  const evaluate = (expression: string, event: Record<string, unknown>) => {
    const body = expression.replace(/\s+/g, " ").trim();
    const tree = new Parser(
      new Lexer(body).lex().tokens,
      ["github"],
      [],
    ).parse();
    const value = new Evaluator(
      tree,
      JSON.parse(
        JSON.stringify({
          github: {
            event_name: "workflow_run",
            repository: REPOSITORY,
            event: { workflow_run: event },
          },
        }),
        data.reviver,
      ) as data.Dictionary,
      new Map(),
    ).evaluate();
    return (value as data.BooleanData).value;
  };

  test("a pull request of this repository: yes; a fork's, the merge queue's, main's: no", () => {
    const run = (event: string, repo: string) =>
      evaluate(job.if ?? "", {
        event,
        head_repository: { full_name: repo },
      });
    expect(run("pull_request", REPOSITORY)).toBe(true);
    expect(run("pull_request", "someone/OpenBot")).toBe(false);
    expect(run("merge_group", REPOSITORY)).toBe(false);
    expect(run("push", REPOSITORY)).toBe(false);
  });

  test("on a requested run only, with no checkout and only the permission to cancel", () => {
    expect(workflow.on.workflow_run.types).toEqual(["requested"]);
    expect(workflow.on.workflow_run.workflows).toContain("CI");
    expect(
      job.steps.some((one) =>
        (one as { uses?: string }).uses?.startsWith("actions/checkout"),
      ),
    ).toBe(false);
    expect(job.steps).toHaveLength(1);
    expect(job.permissions).toEqual({ actions: "write" });
  });
});
