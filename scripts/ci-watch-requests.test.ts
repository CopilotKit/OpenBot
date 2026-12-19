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
  type Job,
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

/** A sweep's tick (scripts/ci-tick.ts): what its processes share, and the world they all see. */
type Tick = { dir: string; world: string };

/** A run as the Actions listing gives it, with its check suite's GraphQL id. */
const suited = (recorded: Recorded): Recorded => ({
  ...recorded,
  run: {
    ...recorded.run,
    check_suite_node_id: `CS_${recorded.run.id}`,
  } as Recorded["run"],
});

/** A new tick over these runs and issues, as a sweep starts one. */
function startTick(recorded: Recorded[], issues: Issue[]): Tick {
  const tickDir = mkdtempSync(join(dir, "tick-"));
  const world = join(tickDir, "..", `${tickDir.split("/").at(-1)}.world.json`);
  writeFileSync(world, JSON.stringify({ runs: recorded.map(suited), issues }));
  return { dir: tickDir, world };
}

/** `ci-watch.ts --prefetch` or `--flush` in the tick, as the sweep runs them: their requests. */
function tickStep(tick: Tick, args: string[]): string[][] {
  const log = join(dir, `step-${Math.random().toString(36).slice(2)}.log`);
  writeFileSync(log, "");
  const result = Bun.spawnSync(["bun", "scripts/ci-watch.ts", ...args], {
    cwd: ROOT,
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      GITHUB_REPOSITORY: REPOSITORY,
      GITHUB_STEP_SUMMARY: "",
      FAKE_GH_WORLD: tick.world,
      FAKE_GH_LOG: log,
      GH_ATTEMPTS: "1",
      CI_WATCH_TICK: tick.dir,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(result.exitCode).toBe(0);
  return readFileSync(log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as string[]);
}

/** Reads the tick's runs up front, as the sweep does before handing any over. */
function prefetchTick(tick: Tick, recorded: Recorded[]): string[][] {
  const file = join(tick.dir, "..", `${tick.dir.split("/").at(-1)}.runs.json`);
  writeFileSync(
    file,
    JSON.stringify(
      recorded.map(({ run }) => ({
        id: run.id,
        run_attempt: run.run_attempt,
        check_suite_node_id: `CS_${run.id}`,
      })),
    ),
  );
  return tickStep(tick, ["--prefetch", file]);
}

/** A request to GitHub's REST API (anything but `gh api graphql`). */
const rest = (requests: string[][]) =>
  requests.filter((r) => r[0] !== "graphql");

/** Runs CI watch on one run, as the workflow_run event hands it over; its requests and its exit. */
function watch(
  watched: Recorded,
  world: {
    issues?: Issue[];
    fail?: boolean;
    earlier?: Recorded[];
    /** The earlier failed runs of its commit as the sweep hands them over, already listed. */
    handed?: unknown[];
    /** A sweep's tick (scripts/ci-tick.ts): its directory, and the world it shares. */
    tick?: Tick;
  } = {},
  args: string[] = [],
) {
  const name = `${watched.run.id}-${Math.random().toString(36).slice(2)}`;
  const worldFile = world.tick?.world ?? join(dir, `${name}.world.json`);
  const log = join(dir, `${name}.log`);
  const event = join(dir, `${name}.event.json`);
  if (!world.tick)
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
        CI_WATCH_TICK: world.tick?.dir ?? "",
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

  test("a job that only waits for main's batch is counted as a wait, in the run and on its own", () => {
    // The same run, with main's `settle` (scripts/ci-settle.ts) between its first job and the rest,
    // sleeping 15 minutes, and every job after it 15 minutes later: ci-budgets.json lists it under
    // CI's `waits`.
    const queued = withQueue.find((r) => r.run.id === 48589392177) as Recorded;
    const attempt = queued.jobs.filter((j) => j.run_attempt === 1);
    const firstDone = Math.min(
      ...attempt
        .filter((j) => j.completed_at)
        .map((j) => Date.parse(j.completed_at as string)),
    );
    const wait = 15 * 60_000;
    const at = (ms: number) => new Date(ms).toISOString();
    const later = <T extends string | null | undefined>(iso: T): T =>
      (iso ? at(Date.parse(iso) + wait) : iso) as T;
    const settle = {
      ...(attempt[0] as (typeof attempt)[number]),
      id: 1,
      name: "settle",
      conclusion: "success",
      created_at: at(firstDone),
      started_at: at(firstDone + 5_000),
      completed_at: at(firstDone + wait),
    };
    const jobs: Job[] = [
      ...queued.jobs.map((j) =>
        Date.parse(j.created_at ?? j.started_at ?? "") >= firstDone
          ? {
              ...j,
              created_at: later(j.created_at),
              started_at: later(j.started_at),
              completed_at: later(j.completed_at),
            }
          : j,
      ),
      settle,
    ];
    expect(current.file?.workflows.CI?.waits?.jobs).toContain("settle");
    const ran = jobs.filter(
      (j) => j.run_attempt === 1 && j.conclusion !== "skipped",
    );
    expect(runMinutes(ran).busy).toBeGreaterThan(20);
    expect(runMinutes(ran, new Set(["settle"])).busy).toBeCloseTo(10.7, 1);
    const ledger = fold({ jobs: {} }, queued.run, jobs, current);
    expect(ledger.jobs["(whole run on main)"]?.[0]?.minutes).toBeCloseTo(
      10.7,
      1,
    );
    expect(ledger.jobs.settle).toBeUndefined();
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

// 12 Dec 2026: one tick of the backend's sweep read 138 runs at about 3.3 REST requests each (each
// run's jobs, the open ci-budget issues, the record's update, a window job's log), and the token's
// 5,000 an hour ran out twice that night. In a sweep's tick (scripts/ci-tick.ts) every run's jobs
// are read up front in one GraphQL query of many runs, the open issues once, and each workflow's
// record written once at the tick's end, with the same runs in it as run by run.
describe("in a sweep's tick", () => {
  const budgets = JSON.parse(
    readFileSync(join(ROOT, ".github/api-budgets.json"), "utf8"),
  ) as Record<string, { rest: number; graphql: number }>;
  const limit = (key: string) => {
    const line = budgets[key];
    if (!line) throw new Error(`.github/api-budgets.json has no "${key}".`);
    return line;
  };

  test("each run's jobs come from the tick's one query; the record is written once, holding what run by run would", () => {
    // Eight of main's runs as one tick reads them, oldest first: five green, a failure and two
    // cancelled, with each job's `created_at` (when it began to wait for a runner).
    const oldestFirst = [...withQueue].reverse();
    const start = recordOf([]);
    const tick = startTick(withQueue, [start]);
    const ahead = prefetchTick(tick, withQueue);
    const upFront = limit(
      "ci-watch per tick, reading every run up front, per 50 runs",
    );
    expect(rest(ahead)).toHaveLength(upFront.rest);
    expect(ahead.filter((r) => r[0] === "graphql")).toHaveLength(
      upFront.graphql,
    );

    const watched = oldestFirst.map((recorded) =>
      watch(recorded, { tick, handed: [] }),
    );
    for (const [i, result] of watched.entries()) {
      const { run } = oldestFirst[i] as Recorded;
      expect({ run: run.id, exit: result.exit }).toEqual({
        run: run.id,
        exit: 0,
      });
      // Its jobs by REST only where the whole run's time is taken: their queue is left out of it,
      // and only REST says when each job began to wait (`created_at`).
      const own = rest(result.requests).filter((r) =>
        r.some((a) => a.includes(`/runs/${run.id}/jobs`)),
      );
      const wholeRun = run.conclusion === "success";
      expect({ run: run.id, jobs: own.length }).toEqual({
        run: run.id,
        jobs: wholeRun ? 1 : 0,
      });
      // Nothing put off is written before the tick's end: the record, and comments.
      expect({
        run: run.id,
        written: rest(result.requests).filter(
          (r) =>
            r.includes(`repos/${REPOSITORY}/issues/3001`) ||
            r.some((a) => a.endsWith("/comments")),
        ),
      }).toEqual({ run: run.id, written: [] });
      expect(
        limit(
          wholeRun
            ? "ci-watch per run, in a sweep's tick, taking the whole run's time"
            : "ci-watch per run, in a sweep's tick",
        ).rest,
      ).toBeGreaterThanOrEqual(own.length);
    }

    // Each label's issues listed once in the tick (the open ones, and all of them for an issue to
    // open or reopen), however many runs read them.
    const all = watched.flatMap((r) => rest(r.requests));
    const lists = all.filter((r) =>
      r.some((a) => a.includes("issues?labels=")),
    );
    expect(new Set(lists.map((r) => r.join(" "))).size).toBe(lists.length);
    // What the tick's runs found over budget opens its issue, once each.
    const opened = all.filter(
      (r) => r.includes(`repos/${REPOSITORY}/issues`) && r.includes("POST"),
    );
    expect(
      new Set(opened.map((r) => r.find((a) => a.startsWith("title=")))).size,
    ).toBe(opened.length);

    const flushed = tickStep(tick, ["--flush"]);
    const updates = flushed.filter((r) =>
      r.includes(`repos/${REPOSITORY}/issues/3001`),
    );
    expect(updates).toHaveLength(1);
    // The tick's shared reads and writes: the issue lists and the record, once.
    expect(lists.length + rest(flushed).length).toBeLessThanOrEqual(
      limit("ci-watch per tick, the issue lists and each workflow's record")
        .rest,
    );
    // The same ledger as eight runs each read and written on their own, from REST's jobs.
    const body = updates[0]?.find((a) => a.startsWith("body=")) ?? "";
    const runByRun = oldestFirst.reduce<Ledger>(
      (so, { run, jobs }) => fold(so, run, jobs, current, current),
      readLedger(start.body),
    );
    expect(readLedger(body)).toEqual(runByRun);
    // And the newest run's verdict is the one run by run gives: within budget.
    expect(watched.at(-1)?.outputs).toBe("over_budget=\n");
    // Eight runs: five green runs' jobs, the issue lists, the record, and each issue opened, where
    // run by run took 3 each and every issue list again.
    const jobReads = all.filter((r) =>
      r.some((a) => /\/runs\/\d+\/jobs/.test(a)),
    );
    expect(jobReads).toHaveLength(5);
    expect(all.length + rest(flushed).length).toBe(
      jobReads.length + lists.length + opened.length + rest(flushed).length,
    );
  });

  test("a run the query could not read is read by REST, as before", () => {
    // A run whose check suite GitHub does not resolve: the query fails for its batch, and CI watch
    // reads that run's jobs itself.
    const failed = withQueue.find(
      (r) => r.run.conclusion === "failure",
    ) as Recorded;
    const tick = startTick([], [recordOf([])]);
    const world = JSON.parse(readFileSync(tick.world, "utf8"));
    world.runs = [failed];
    writeFileSync(tick.world, JSON.stringify(world));
    const ahead = prefetchTick(tick, [failed]);
    expect(ahead.filter((r) => r[0] === "graphql")).toHaveLength(1);
    const result = watch(failed, { tick, handed: [] });
    expect(result.exit).toBe(0);
    expect(
      result.requests.some((r) =>
        r.some((a) => a.includes(`/runs/${failed.run.id}/jobs`)),
      ),
    ).toBe(true);
  });
});
