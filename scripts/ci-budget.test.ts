import { describe, expect, test, setDefaultTimeout } from "bun:test";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  budgetFor,
  check,
  EXPRESSION,
  evaluate,
  measure,
  overBudget,
  overCost,
  parseBudgets,
  project,
  pullRequestContext,
  pullRequestJobs,
  type Recorded,
  readBudgets,
  started,
  total,
  truth,
  WINDOW,
  watchedBudgets,
} from "./ci-budget";
import { WEBKIT_SHARDS } from "./ci-changes";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (23 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

/**
 * CI's written budget (.github/ci-budgets.json) holds. On every pull request, from the workflow
 * files: the jobs a push can start and each one's time limit. On real runs (scripts/ci-watch.ts):
 * each job's median over its recent runs on main, held to its budget, so CI that creeps
 * fails while one slow run does not. The runs here are real: eight of the merge queue's runs of CI
 * (held as main's: with the queue gone, main runs the same full suite)
 * on 5 December 2026, and three of pull requests' runs, as the Actions API gave them.
 */

const ROOT = join(import.meta.dir, "..");
const REPOSITORY = "CopilotKit/OpenBot";
const FIXTURES = join(import.meta.dir, "ci-budget.fixtures");
const runs = (file: string) =>
  JSON.parse(readFileSync(join(FIXTURES, file), "utf8")) as Recorded[];
const mergeQueue = runs("merge-queue-runs.json").map(({ run, jobs }) => ({
  run: { ...run, event: "push", head_branch: "main" },
  jobs,
}));
const pullRequests = runs("pull-request-runs.json");

describe("the budget, before a pull request merges", () => {
  const file = readBudgets(ROOT);
  const workflows = join(ROOT, ".github/workflows");

  test("this repository's workflows are within it", () => {
    expect(check(workflows, REPOSITORY, file)).toEqual([]);
  });

  test("a push to a pull request starts no more jobs than the budget", () => {
    const count = pullRequestJobs(workflows, REPOSITORY, file);
    expect(total(count)).toBeLessThanOrEqual(file.limits["pull request jobs"]);
    // CI's own count is the most one of its real pull request runs started, or more.
    for (const { run, jobs } of pullRequests)
      expect(started(jobs)).toBeLessThanOrEqual(total(count, run.name));
  });

  test("a workflow over every limit fails, saying what is over", () => {
    const over = join(FIXTURES, "over-budget");
    const budgets = parseBudgets(
      readFileSync(join(over, "budgets.json"), "utf8"),
    );
    expect(check(join(over, "workflows"), REPOSITORY, budgets)).toEqual([
      "over.yml/slow: timeout-minutes 45 is over the time limit of 30.",
      'over.yml/agents: its matrix is known only once the run starts, and .github/ci-budgets.json gives it no cap under "matrix legs".',
      // plan 1, eight shards, slow 1, agents 1 (uncapped), and build's two legs; not the nightly job.
      "A push to a pull request can start 13 jobs, over the budget of 10.",
      "Over / slow: a budget of 12, over the slowest job's 9.",
    ]);
  });

  test("a matrix known only at run time counts its cap", () => {
    const over = join(FIXTURES, "over-budget");
    const budgets = parseBudgets(
      readFileSync(join(over, "budgets.json"), "utf8"),
    );
    budgets.limits["matrix legs"]["over.yml/agents"] = 6;
    const count = pullRequestJobs(join(over, "workflows"), REPOSITORY, budgets);
    expect(count.problems).toEqual([
      "over.yml/slow: timeout-minutes 45 is over the time limit of 30.",
    ]);
    expect(total(count)).toBe(18);
  });
});

describe("what a push to a pull request costs, priced from its files", () => {
  const over = join(FIXTURES, "over-budget");
  const fixture = () =>
    parseBudgets(readFileSync(join(over, "budgets.json"), "utf8"));

  test("every leg at its job's budget, and the slowest chain of needs", () => {
    const file = fixture();
    file.limits["matrix legs"]["over.yml/agents"] = 1;
    const count = pullRequestJobs(join(over, "workflows"), REPOSITORY, file);
    // plan 1, eight shards at 7, slow 12, agents' one leg at `*` 5, build's two legs at 9 each.
    // Every push: all but agents, whose condition only the run can read.
    expect(project(count)).toEqual({
      "runner minutes": { most: 92, "every push": 87 },
      // slow alone, 12; plan then build, 10; plan then a shard, 8.
      minutes: { most: 12, "every push": 12 },
      unpriced: [],
    });
  });

  test("a push over the cost budget fails, and one within it passes", () => {
    const file = fixture();
    file.limits["matrix legs"]["over.yml/agents"] = 1;
    const count = pullRequestJobs(join(over, "workflows"), REPOSITORY, file);
    const cost = (runner: number, minutes: number) => ({
      "runner minutes": { most: runner, "every push": runner },
      minutes: { most: minutes, "every push": minutes },
      why: "test",
    });
    file.limits["pull request cost"] = cost(92, 12);
    expect(overCost(project(count), file)).toEqual([]);
    file.limits["pull request cost"] = cost(90, 11);
    expect(overCost(project(count), file)).toEqual([
      "A push to a pull request that starts every job it can costs 92 runner minutes, over the budget of 90 (each leg at its job's budget in .github/ci-budgets.json).",
      "A push to a pull request that starts every job it can costs 12 minutes from its first job to its last, over the budget of 11 (each leg at its job's budget in .github/ci-budgets.json).",
      "A push to a pull request that changes anything costs 12 minutes from its first job to its last, over the budget of 11 (each leg at its job's budget in .github/ci-budgets.json).",
    ]);
  });

  test("a pull request that adds a browser engine to CI's matrix fails on its cost", () => {
    // This repository's own workflows, with a third engine in the browser shards: one more leg per
    // shard (WEBKIT_SHARDS), each at the slowest job's 8 minutes since a Firefox leg has no budget of
    // its own, past the runner-minute budget.
    const tree = mkdtempSync(join(tmpdir(), "ci-budget-leg-"));
    try {
      cpSync(join(ROOT, ".github/workflows"), tree, { recursive: true });
      const ci = join(tree, "ci.yml");
      const text = readFileSync(ci, "utf8");
      expect(text).toContain("engine: [Chromium, WebKit]");
      writeFileSync(
        ci,
        text.replace(
          "engine: [Chromium, WebKit]",
          "engine: [Chromium, WebKit, Firefox]",
        ),
      );
      const file = readBudgets(ROOT);
      const before = project(
        pullRequestJobs(join(ROOT, ".github/workflows"), REPOSITORY, file),
      );
      const after = project(pullRequestJobs(tree, REPOSITORY, file));
      expect(after["runner minutes"].most).toBe(
        before["runner minutes"].most + WEBKIT_SHARDS * 8,
      );
      expect(
        check(tree, REPOSITORY, file).filter((p) =>
          p.includes("runner minutes, over the budget"),
        ),
      ).toHaveLength(1);
      expect(check(join(ROOT, ".github/workflows"), REPOSITORY, file)).toEqual(
        [],
      );
    } finally {
      rmSync(tree, { recursive: true, force: true });
    }
  });

  test("a job that runs when another failed counts as one a push can start", () => {
    // Desktop with the job that stops the run when the shared build failed, as a pull request added
    // it on 10 December 2026: its run 48610997755 started eight jobs, the eighth this one, while the
    // files were counted as allowing seven (a `failure()` read as false), and CI watch opened
    // #3380 for every run of it.
    const stop = `
  app-failed:
    name: app failed, stop
    needs: app
    if: failure() && needs.app.result == 'failure'
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - run: "true"
`;
    const started = [
      "changes",
      "live (engines)",
      "core",
      "app / app (macos)",
      "app / app (windows)",
      "app / app (linux)",
      "live (images)",
      "app failed, stop",
    ];
    const tree = mkdtempSync(join(tmpdir(), "ci-budget-stop-"));
    try {
      cpSync(join(ROOT, ".github/workflows"), tree, { recursive: true });
      const desktop = join(tree, "desktop.yml");
      writeFileSync(desktop, `${readFileSync(desktop, "utf8")}${stop}`);
      const count = pullRequestJobs(tree, REPOSITORY, readBudgets(ROOT));
      expect(total(count, "Desktop")).toBe(started.length);
      const job = count.jobs.find((j) => j.where === "desktop.yml/app-failed");
      // Counted, but never as a job every push starts.
      expect(job?.always).toBe(false);
    } finally {
      rmSync(tree, { recursive: true, force: true });
    }
  });

  test("the cost check runs on every push, and verify, the required check, needs it", () => {
    const ci = Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
    ) as {
      jobs: Record<
        string,
        { if?: string; needs?: string[]; steps?: { run?: string }[] }
      >;
    };
    const budget = ci.jobs.budget;
    expect(budget?.if).toBeUndefined();
    expect(budget?.needs).toBeUndefined();
    expect(
      budget?.steps?.some((s) => s.run === "bun scripts/ci-budget.ts"),
    ).toBe(true);
    expect(ci.jobs.verify?.needs).toContain("budget");
  });

  test("the ratchet only comes down", () => {
    const file = readBudgets(ROOT);
    const ratchet = file.limits.ratchet;
    expect(ratchet).toBeDefined();
    if (!ratchet) return;
    ratchet.next.workflows = { CI: { "runner minutes": 9_999 } };
    expect(check(join(ROOT, ".github/workflows"), REPOSITORY, file)).toEqual([
      "The ratchet's next CI runner minutes (9999) is over today's (135): a budget only comes down.",
    ]);
  });
});

describe("a job's condition on a pull request", () => {
  const context = pullRequestContext(REPOSITORY);
  const on = (expression: string) => truth(evaluate(expression, context));

  test("is read as GitHub reads it where the pull request decides it", () => {
    // ci.yml's WebKit time limit: ours, not a fork's.
    expect(
      evaluate(
        `${EXPRESSION} github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name != github.repository && 60 || 30 }}`,
        context,
      ),
    ).toBe(30);
    // Desktop upgrade's leg runs on every pull request.
    expect(
      on(
        `${EXPRESSION} !cancelled() && (github.event_name == 'pull_request' || (needs.legs.result == 'success' && needs.legs.outputs.releases != '[]')) }}`,
      ),
    ).toBe(true);
    // Windows signing runs only by hand or for a label, never for a push.
    expect(
      on(
        "(github.event_name == 'workflow_dispatch' && inputs.signing-mode == 'keyvault') || (github.event_name == 'pull_request' && github.event.action == 'labeled' && github.event.label.name == 'windows-signing' && github.event.pull_request.head.repo.full_name == github.repository)",
      ),
    ).toBe(false);
  });

  test("is unknown, and so counted, where only the run can tell", () => {
    expect(on("needs.changes.outputs.app == 'true'")).toBeUndefined();
    // ci.yml's component list: on a pull request, only with the full-ci label.
    expect(
      on(
        "(github.event_name != 'pull_request' && github.event_name != 'merge_group') || (github.event_name == 'merge_group' && needs.changes.outputs.components == 'true') || contains(github.event.pull_request.labels.*.name, 'full-ci')",
      ),
    ).toBeUndefined();
  });
});

describe("the budget, on real runs", () => {
  const budgets = {
    CI: {
      run: 14,
      jobs: {
        "app (real browser, WebKit) (shard N of N)": 9,
        "app (real browser, desktop setup window)": 9,
        "tests (shard N of N)": 7,
      },
    },
  };

  test("a job over its budget run after run is over, by its median", () => {
    const over = overBudget(measure("CI", mergeQueue, budgets));
    const webkit = over.find(
      (m) => m.job === "app (real browser, WebKit) (shard N of N)",
    );
    // The slowest shard of the five newest runs: 14.2, 12.5, 12.4, 15.8 and 10.2 minutes.
    expect(webkit?.samples.map((s) => Number(s.minutes.toFixed(1)))).toEqual([
      14.2, 12.5, 12.4, 15.8, 10.2,
    ]);
    expect(webkit?.median).toBeCloseTo(12.5, 1);
    expect(over.map((m) => m.job).sort()).toEqual([
      "(whole run on main)",
      "app (real browser, WebKit) (shard N of N)",
      "app (real browser, desktop setup window)",
    ]);
  });

  test("one slow run is not over budget", () => {
    // Under the budget it had, 15 minutes, one run's WebKit shard took 15.8 and was filed as over;
    // its median over five runs is 12.5.
    const lenient = {
      CI: { ...budgets.CI, jobs: { ...budgets.CI.jobs } },
    };
    lenient.CI.jobs["app (real browser, WebKit) (shard N of N)"] = 15;
    const measured = measure("CI", mergeQueue, lenient);
    const webkit = measured.find(
      (m) => m.job === "app (real browser, WebKit) (shard N of N)",
    );
    expect((webkit?.samples ?? []).filter((s) => s.minutes > 15)).toHaveLength(
      1,
    );
    expect(overBudget(measured).map((m) => m.job)).not.toContain(
      "app (real browser, WebKit) (shard N of N)",
    );
    // The unit test shards, every one well under 7 minutes, are never over.
    expect(overBudget(measured).map((m) => m.job)).not.toContain(
      "tests (shard N of N)",
    );
  });

  test("a pull request's runs are never held to it: their times are not steady", () => {
    expect(measure("CI", pullRequests, budgets)).toEqual([]);
  });

  test("a job needs three runs before its median counts", () => {
    expect(measure("CI", mergeQueue.slice(0, 2), budgets)).toEqual([]);
    expect(
      measure("CI", mergeQueue, budgets).every(
        (m) => m.samples.length <= WINDOW,
      ),
    ).toBe(true);
  });

  test("every shard shares one budget, and a matrix read at run time shares its wildcard", () => {
    const jobs = { "tests (shard N of N)": 7, "component dockerfile (*)": 9 };
    expect(budgetFor(jobs, "tests (shard 3 of 5)")).toBe(7);
    expect(budgetFor(jobs, "component dockerfile (agent-adk)")).toBe(9);
  });

  test("every workflow CI watch holds to budget is one in the file", () => {
    expect(Object.keys(watchedBudgets(readBudgets(ROOT))).sort()).toEqual([
      "CI",
      "Desktop",
    ]);
  });
});
