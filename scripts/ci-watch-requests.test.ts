import { afterAll, describe, expect, test, setDefaultTimeout } from "bun:test";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fold,
  type Ledger,
  type Recorded,
  readLedger,
  readTree,
  runMinutes,
  type Tree,
  writeLedger,
} from "./ci-budget";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (214 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

/**
 * CI watch runs after every run of CI, and the Actions token it uses has 1,000 API requests an
 * hour for the whole repository, shared with every other workflow. So each run of it makes a few
 * requests, whatever the history: it reads the run it watches, and keeps the last runs' times in
 * the record issue rather than reading those runs again. And when GitHub refuses (a rate limit), it
 * warns and stops green rather than failing for GitHub's sake.
 *
 * scripts/ci-watch.ts runs here as it runs in CI, against a stand-in for `gh api`
 * (ci-watch.fixtures/fake-gh.ts) that answers from real runs of this repository's CI and counts
 * every request.
 */

const ROOT = join(import.meta.dir, "..");
const REPOSITORY = "CopilotKit/OpenBot";
const runs = (file: string) =>
  JSON.parse(
    readFileSync(join(import.meta.dir, "ci-budget.fixtures", file), "utf8"),
  ) as Recorded[];
/**
 * The merge queue's runs, as main's runs are now: with the queue gone, every push to main runs the
 * full suite the queue ran, on the same runners. Only where they ran is changed.
 */
const onMain = (recorded: Recorded[]): Recorded[] =>
  recorded.map(({ run, jobs }) => ({
    run: { ...run, event: "push", head_branch: "main" },
    jobs,
  }));
const mainRuns = onMain(runs("merge-queue-runs.json"));
const pullRequests = runs("pull-request-runs.json");
/**
 * This repository's .github, which these runs are taken as held to: each run is handed over with it
 * (`--tree`), and the record's runs are stamped with it.
 */
const current = readTree(ROOT);
/**
 * A ledger of these runs, oldest folded first, as CI watch kept it while main held them to `own`:
 * each stamped with it, and counted then.
 */
const ledgerOf = (earlier: Recorded[], own: Tree = current): Ledger =>
  [...earlier]
    .reverse()
    .reduce<Ledger>((so, { run, jobs }) => fold(so, run, jobs, own, own), {
      jobs: {},
    });

const dir = mkdtempSync(join(tmpdir(), "ci-watch-requests-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
writeFileSync(
  join(dir, "gh"),
  `#!/bin/sh\nexec bun "${join(import.meta.dir, "ci-watch.fixtures", "fake-gh.ts")}" "$@"\n`,
);
chmodSync(join(dir, "gh"), 0o755);

type Issue = {
  number: number;
  title: string;
  state: string;
  body?: string;
  labels: string[];
};

/** Runs CI watch on one run, as the workflow_run event hands it over; its requests and its exit. */
function watch(
  watched: Recorded,
  world: {
    issues?: Issue[];
    fail?: boolean;
    earlier?: Recorded[];
    /** The earlier failed runs of its commit as the sweep hands them over, already listed. */
    handed?: unknown[];
  } = {},
  args: string[] = [],
) {
  const name = `${watched.run.id}-${Math.random().toString(36).slice(2)}`;
  const worldFile = join(dir, `${name}.world.json`);
  const log = join(dir, `${name}.log`);
  const event = join(dir, `${name}.event.json`);
  writeFileSync(
    worldFile,
    JSON.stringify({
      runs: [watched, ...(world.earlier ?? [])],
      issues: world.issues ?? [],
      fail: world.fail,
    }),
  );
  writeFileSync(log, "");
  const output = join(dir, `${name}.output`);
  writeFileSync(output, "");
  writeFileSync(
    event,
    JSON.stringify({
      workflow_run: watched.run,
      ...(world.handed ? { earlier_failed_runs: world.handed } : {}),
    }),
  );
  // The run's own .github, as the sweep hands it over: this repository's, unless a test gives one.
  const tree = args.includes("--tree") ? [] : ["--tree", ROOT];
  const result = Bun.spawnSync(
    ["bun", "scripts/ci-watch.ts", ...args, ...tree],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        GITHUB_REPOSITORY: REPOSITORY,
        GITHUB_EVENT_PATH: event,
        GITHUB_STEP_SUMMARY: "",
        GITHUB_OUTPUT: output,
        FAKE_GH_WORLD: worldFile,
        FAKE_GH_LOG: log,
        // The fake answers the same every time, so scripts/gh.sh tries once here; its retries are
        // held to scripts/ci-downloads.test.ts.
        GH_ATTEMPTS: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const requests = readFileSync(log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as string[]);
  return {
    exit: result.exitCode,
    /** The step's outputs, as the `ci budget` job reads them. */
    outputs: readFileSync(output, "utf8"),
    out: result.stdout.toString(),
    err: result.stderr.toString(),
    requests,
  };
}

const [newest, ...older] = mainRuns as [Recorded, ...Recorded[]];
const ledger: Ledger = ledgerOf(older);
const record: Issue = {
  number: 3001,
  title: "CI budget record: CI",
  state: "open",
  body: `The record.\n\n${writeLedger(ledger)}`,
  labels: ["ci-budget"],
};
const webkit: Issue = {
  number: 2790,
  title: "CI over budget: CI / app (real browser, WebKit) (shard N of N)",
  state: "open",
  labels: ["ci-budget"],
};
const setupWindow: Issue = {
  number: 2643,
  title: "CI over budget: CI / app (real browser, desktop setup window)",
  state: "open",
  labels: ["ci-budget"],
};

/**
 * The issues of the jobs these runs have over budget, already open. The test shards among them:
 * these runs are from before each shard ran its files side by side, at about 6 minutes a shard
 * against today's budget of 3. The browser jobs too: these runs are from before a long browser
 * file ran its tests side by side (#3587), at about 6 minutes against today's 4.
 */
const overIssues: Issue[] = [
  webkit,
  setupWindow,
  {
    number: 3004,
    title: "CI over budget: CI / app (real browser)",
    state: "open",
    labels: ["ci-budget"],
  },
  {
    number: 3003,
    title: "CI over budget: CI / tests (shard N of N)",
    state: "open",
    labels: ["ci-budget"],
  },
  {
    number: 3002,
    title: "CI over budget: CI / (whole run on main)",
    state: "open",
    labels: ["ci-budget"],
  },
];

/**
 * Eight of the merge queue's runs of CI on 10 December 2026 (as main's), as the Actions API gave them, with
 * each job's `created_at`: when its needs were done and it began to wait for a runner.
 */
const withQueue = onMain(runs("merge-queue-runs-with-queue.json"));

/** A record issue holding these runs' times, oldest folded first. */
function recordOf(earlier: Recorded[], own: Tree = current): Issue {
  return {
    ...record,
    body: `The record.\n\n${writeLedger(ledgerOf(earlier, own))}`,
  };
}

describe("the ci budget check, after a run on main", () => {
  test("fails when the whole run's median is over its budget", () => {
    // 5 December 2026's merge queue: its last five green runs took 14.9, 13.4, 16.4, 16.5 and 14.2
    // minutes from first job to last, a median of 14.9, over CI's run budget of 12. Before, CI watch
    // only warned and every check stayed green.
    const { exit, outputs, out } = watch(newest, {
      issues: [record, ...overIssues],
    });
    expect(outputs).toContain(
      "over_budget=CI over budget: whole run on main median 14.9 over 5 runs, budget 12",
    );
    // Its runner minutes, a median of 103.5, are within 135: not named.
    expect(outputs).not.toContain("runner minutes on main");
    // The watch itself stays green: its flakes are reported either way.
    expect(exit).toBe(0);
    expect(out).toContain("still over, #3002");
  });

  test("does not judge a budget by the runs from before its last change", () => {
    // The same runs, but the four older ones were held to a whole-run budget of 20 that has since
    // come down to 12, as #3545 lowered the test shards' from 7 to 3 on 11 December 2026 and the
    // sweep failed on the runs from before it. One run since the change: nothing to say yet.
    const before: Tree = structuredClone(current);
    (before.file?.workflows.CI as { run: number }).run = 20;
    const { exit, outputs, out, requests } = watch(newest, {
      issues: [recordOf(older, before), ...overIssues],
    });
    expect(outputs).toBe("over_budget=\n");
    expect(exit).toBe(0);
    expect(out).not.toContain("still over, #3002");
    // The older runs leave the record: they will never count against this budget again.
    const body =
      requests
        .find((r) => r.includes(`repos/${REPOSITORY}/issues/3001`))
        ?.find((a) => a.startsWith("body=")) ?? "";
    const kept = readLedger(body).jobs["(whole run on main)"] ?? [];
    expect(kept.map((s) => s.run)).toEqual([newest.run.id]);
    // Two more green runs since, and the median is taken over those three alone: 14.9, 13.4 and
    // 16.4 minutes, still over 12, and the check fails on them.
    const green = older.filter(
      ({ run }) => run.conclusion === "success" && run.run_attempt === 1,
    );
    const after = green.slice(0, 2);
    const since = watch(newest, {
      issues: [
        {
          ...record,
          body: `The record.\n\n${writeLedger(
            [...after].reverse().reduce<Ledger>(
              (so, { run, jobs }) => fold(so, run, jobs, current, current),
              ledgerOf(
                older.filter((r) => !after.includes(r)),
                before,
              ),
            ),
          )}`,
        },
        ...overIssues,
      ],
    });
    expect(since.outputs).toContain(
      "whole run on main median 14.9 over 3 runs, budget 12",
    );
  });

  test("a job over its own budget is a warning, not a failed check", () => {
    const { outputs, out } = watch(newest, { issues: [record, ...overIssues] });
    expect(out).toContain(
      "::warning title=CI over budget::CI / app (real browser, WebKit)",
    );
    expect(outputs).not.toContain("WebKit");
  });

  test("passes when the whole run is within its budget", () => {
    // 10 December 2026's merge queue, five days and several fixes later: green runs of 10.4 to 11.3
    // minutes and 122 to 129 runner minutes, under 12 and 135.
    const [latest, ...before] = withQueue as [Recorded, ...Recorded[]];
    const { exit, outputs, out } = watch(latest, {
      issues: [recordOf(before)],
    });
    // Measured and within budget: an empty verdict, which a sweep takes over an earlier run's.
    expect(outputs).toBe("over_budget=\n");
    expect(out).not.toContain("whole run on main)");
    expect(exit).toBe(0);
  });

  test("time waiting for a runner is not counted", () => {
    // Run 48589392177: 14.1 minutes from its first job's creation to its last job's end, over the
    // budget of 12, but 3.5 of them a leg waited for a 16-core runner. Without the wait, 10.7.
    const queued = withQueue.find((r) => r.run.id === 48589392177) as Recorded;
    const ran = queued.jobs.filter(
      (j) => j.run_attempt === 1 && j.conclusion !== "skipped",
    );
    const first = Math.min(
      ...ran.map((j) => Date.parse(j.created_at as string)),
    );
    const last = Math.max(
      ...ran.map((j) => Date.parse(j.completed_at as string)),
    );
    expect((last - first) / 60_000).toBeGreaterThan(12);
    expect(runMinutes(ran).busy).toBeCloseTo(10.7, 1);
    // And what the record holds for it, which the median is taken over.
    const sample = fold({ jobs: {} }, queued.run, queued.jobs).jobs[
      "(whole run on main)"
    ]?.[0];
    expect(sample?.minutes).toBeCloseTo(10.7, 1);
    // The job's own minutes never had queue in them: runner minutes are the same either way.
    expect(runMinutes(ran).runner).toBeCloseTo(128.7, 1);
  });
});

describe("a run on main", () => {
  test("is measured from the record, in four requests, however many runs the medians span", () => {
    // Every earlier run is there to be read, as on GitHub; CI watch must not need to.
    const { exit, requests, out, err } = watch(newest, {
      issues: [record, ...overIssues],
      earlier: older,
    });
    // The run's jobs, an earlier failed run of its commit (for flakes), the open ci-budget issues,
    // and the record's update. No other run's jobs.
    expect(requests).toHaveLength(4);
    expect(err).not.toContain("gh:");
    expect(
      requests.filter((r) => r.some((a) => /\/runs\/\d+\/jobs/.test(a))),
    ).toHaveLength(1);
    const update = requests.find((r) =>
      r.includes(`repos/${REPOSITORY}/issues/3001`),
    );
    const body = update?.find((a) => a.startsWith("body=")) ?? "";
    // The record now holds this run's time first.
    expect(body).toContain(`"run":${newest.run.id}`);
    // Over budget, its issues already open: CI watch says so without a request more, as a warning
    // and the issue, and stays green. A red CI watch marks main not green, and Staging deploys only
    // a green commit of main (backend's scripts/staging-green.ts reads this repository too).
    expect(out).toContain("still over, #2790");
    expect(out).toContain("::warning title=CI over budget::");
    expect(exit).toBe(0);
  });

  // The sweep hands every run it watches over with the failed runs it already listed, so a watch
  // from the sweep does not list its commit's failed runs again: on 10 Dec 2026 that read, once for
  // every run in every tick, helped spend the token's 1,000 requests an hour. Run on its own (a
  // workflow_run event, `--run`), it still reads them. .github/api-budgets.json holds both.
  test("from the sweep, with its commit's failed runs handed over, a run costs one request fewer", () => {
    const budgets = JSON.parse(
      readFileSync(join(ROOT, ".github/api-budgets.json"), "utf8"),
    ) as Record<string, { rest: number }>;
    const alone = watch(newest, { issues: [record, ...overIssues] });
    const swept = watch(newest, {
      issues: [record, ...overIssues],
      handed: [],
    });
    expect(alone.requests.length).toBeLessThanOrEqual(
      budgets["ci-watch per run"]?.rest ?? -1,
    );
    expect(swept.requests.length).toBeLessThanOrEqual(
      budgets["ci-watch per run, from the sweep"]?.rest ?? -1,
    );
    expect(swept.requests.length).toBe(alone.requests.length - 1);
    expect(
      swept.requests.some((r) => r.some((a) => a.includes("status=failure"))),
    ).toBe(false);
    expect(swept.exit).toBe(0);
  });

  test("a failed run the sweep handed over is a flake source, as the one it would have read", () => {
    // A failed earlier run of the same commit: what the watch would have listed is what it is given.
    const failed = {
      ...newest.run,
      id: newest.run.id - 1,
      conclusion: "failure",
    };
    const alone = watch(newest, {
      issues: [record, ...overIssues],
      earlier: [{ run: failed, jobs: newest.jobs } as unknown as Recorded],
    });
    const swept = watch(newest, {
      issues: [record, ...overIssues],
      earlier: [{ run: failed, jobs: newest.jobs } as unknown as Recorded],
      handed: [failed],
    });
    const read = (r: ReturnType<typeof watch>) =>
      r.requests.filter((q) =>
        q.some((a) => a.includes(`/runs/${failed.id}/jobs`)),
      ).length;
    expect(read(swept)).toBe(read(alone));
  });

  test("a record from the merge queue's days drops the queue's whole-run times, which would never move again", () => {
    // The record as CI watch kept it while the queue ran: the same times, its whole-run keys named
    // for the queue. Over budget there (a median of 14.9 against 12), they would have failed every
    // sweep for good, as no queue run will ever add to them.
    const queued: Ledger = {
      jobs: Object.fromEntries(
        Object.entries(ledger.jobs).map(([key, list]) => [
          key.replace(" on main)", " in the merge queue)"),
          list,
        ]),
      ),
    };
    const read = readLedger(writeLedger(queued));
    expect(Object.keys(read.jobs).some((k) => k.includes("merge queue"))).toBe(
      false,
    );
    // Each job's own times stay: the same jobs main runs now.
    const job = Object.keys(ledger.jobs).find((k) => !k.startsWith("("));
    expect(job).toBeDefined();
    expect(read.jobs[job as string]).toEqual(ledger.jobs[job as string]);
    const { outputs } = watch(newest, {
      issues: [{ ...record, body: `The record.\n\n${writeLedger(queued)}` }],
    });
    expect(outputs).not.toContain("merge queue");
  });

  test("with no record yet, starts one, and closes nothing it has not measured", () => {
    const { requests } = watch(newest, { issues: [webkit] });
    expect(requests).toHaveLength(4);
    const created = requests.find((r) =>
      r.includes("title=CI budget record: CI"),
    );
    expect(created).toBeDefined();
    expect(requests.some((r) => r.includes("state=closed"))).toBe(false);
  });

  test("closes at most five stale issues in one run", () => {
    const stale = Array.from({ length: 12 }, (_, i) => ({
      number: 4000 + i,
      title: `CI over budget: CI / a pull request's own job ${i}`,
      state: "open",
      labels: ["ci-budget"],
    }));
    const { requests } = watch(newest, {
      issues: [record, ...overIssues, ...stale],
    });
    const closed = requests.filter((r) => r.includes("state=closed"));
    expect(closed).toHaveLength(5);
    // Four, then a comment and a close for each of the five: 14, never two per stale issue.
    expect(requests).toHaveLength(4 + 2 * 5);
  });

  test("a job newly over budget costs three requests, once: its issue is opened", () => {
    const { requests } = watch(newest, { issues: [record] });
    // Every job these runs have over budget is newly over: for each, the ci-budget issues (to
    // reopen one closed), the new issue, and the check for one opened at the same moment.
    expect(requests).toHaveLength(4 + overIssues.length * 3);
  });
});

test("a pull request's run reads its own jobs, and adds its whole-run times to the record", () => {
  const [run] = pullRequests as [Recorded];
  const { exit, requests } = watch(run, { issues: [record, ...overIssues] });
  // Its jobs, an earlier failed run of its commit (for flakes), the open ci-budget issues, the
  // record's update: no other run's jobs.
  expect(requests).toHaveLength(4);
  const body =
    requests
      .find((r) => r.includes(`repos/${REPOSITORY}/issues/3001`))
      ?.find((a) => a.startsWith("body=")) ?? "";
  expect(body).toContain("(runner minutes on pull requests)");
  expect(exit).toBe(0);
});

test("a pull request from a branch older than the budget's limits is not counted, and does not crash", () => {
  // In another repository running this CI process, a run crashed CI watch: the pull request's own
  // .github/ci-budgets.json, from a branch cut before the limits (#2988 here), had none ("undefined
  // is not an object (evaluating 'file.limits[key]')"). This is this repository's file as it was
  // then, with this repository's workflows beside it.
  const [run] = pullRequests as [Recorded];
  const tree = mkdtempSync(join(dir, "old-branch-"));
  mkdirSync(join(tree, ".github"), { recursive: true });
  cpSync(
    join(ROOT, ".github", "workflows"),
    join(tree, ".github", "workflows"),
    {
      recursive: true,
    },
  );
  writeFileSync(
    join(tree, ".github", "ci-budgets.json"),
    readFileSync(
      join(import.meta.dir, "ci-budget.fixtures", "budgets-before-limits.json"),
      "utf8",
    ),
  );
  const { exit, out, err } = watch(run, {}, ["--tree", tree]);
  expect(err).not.toContain("TypeError");
  expect(exit).toBe(0);
  expect(out).toContain("predates them");
});

test("when GitHub refuses (a rate limit), CI watch warns and stops green", () => {
  const { exit, out, requests } = watch(newest, { fail: true });
  expect(exit).toBe(0);
  expect(out).toContain("::warning title=CI watch stopped::");
  expect(out).toContain("rate limit");
  expect(requests).toHaveLength(1);
});
