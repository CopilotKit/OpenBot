/**
 * Main's real-browser jobs run in batches (scripts/ci-settle.ts): the rule, on runs as the API
 * listed them, and ci.yml's jobs as GitHub evaluates them, so a push to main that waits holds only
 * the browser jobs, and a pull request holds nothing.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { data, Evaluator, Lexer, Parser } from "@actions/expressions";
import {
  BATCH_MS,
  LISTING_MS,
  MAIN_PAGE,
  mainBatch,
  mainRuns,
  type Run,
} from "./ci-settle";

// It starts bash for settle's step (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

const root = join(import.meta.dir, "..");

// Main's 25 push runs of CI from 16:00 to 18:00 UTC on 11 December 2026, as the runs API listed
// them: a busy afternoon, 64% of pushes less than 10 minutes after the one before.
const MAIN: Run[] = (
  [
    [48821224998, "2026-12-11T16:06:48Z"],
    [48827739935, "2026-12-11T16:41:11Z"],
    [48827910521, "2026-12-11T16:42:06Z"],
    [48828812673, "2026-12-11T16:46:48Z"],
    [48829241332, "2026-12-11T16:49:06Z"],
    [48829679846, "2026-12-11T16:51:25Z"],
    [48829835553, "2026-12-11T16:52:14Z"],
    [48830159011, "2026-12-11T16:53:57Z"],
    [48830594044, "2026-12-11T16:56:19Z"],
    [48830859537, "2026-12-11T16:57:47Z"],
    [48831853596, "2026-12-11T17:03:01Z"],
    [48832080644, "2026-12-11T17:04:13Z"],
    [48832096622, "2026-12-11T17:04:18Z"],
    [48832646762, "2026-12-11T17:07:12Z"],
    [48832904059, "2026-12-11T17:08:35Z"],
    [48833315234, "2026-12-11T17:10:46Z"],
    [48833385202, "2026-12-11T17:11:08Z"],
    [48834962770, "2026-12-11T17:19:32Z"],
    [48835465698, "2026-12-11T17:22:12Z"],
    [48837887135, "2026-12-11T17:35:07Z"],
    [48838404285, "2026-12-11T17:37:53Z"],
    [48838925767, "2026-12-11T17:40:43Z"],
    [48839633082, "2026-12-11T17:44:38Z"],
    [48840573815, "2026-12-11T17:49:50Z"],
    [48842079294, "2026-12-11T17:58:07Z"],
  ] as const
).map(([id, created_at]) => ({
  id,
  event: "push",
  head_sha: String(id).padStart(40, "0"),
  created_at,
}));

/** Whether a run goes ahead: it waits for nothing, or no newer push lands before its wait ends. */
function goesAhead(runs: Run[], id: number): boolean {
  const { untilMs } = mainBatch(runs, id);
  const at = Date.parse(runs.find((run) => run.id === id)?.created_at ?? "");
  const next = runs
    .map((run) => Date.parse(run.created_at))
    .filter((time) => time > at)
    .sort((a, b) => a - b)[0];
  return untilMs === 0 || next === undefined || next > untilMs;
}

describe("main's real-browser jobs run at most once in 20 minutes, on the newest commit", () => {
  const until = (id: number) => mainBatch(MAIN, id).untilMs;
  const time = (iso: string) => Date.parse(iso);

  test("a push 20 minutes or more after the last run that went ahead goes ahead at once", () => {
    expect(until(48821224998)).toBe(0);
    expect(until(48827739935)).toBe(0); // 34 minutes later
  });

  test("a push sooner waits until 20 minutes after the last run that went ahead", () => {
    // 16:41:11 went ahead at once; 16:57:47 waited until 17:01:11 and, main still at it, went
    // ahead then; 17:19:32 likewise at 17:21:11.
    expect(until(48827910521)).toBe(time("2026-12-11T16:41:11Z") + BATCH_MS);
    expect(until(48830859537)).toBe(time("2026-12-11T16:41:11Z") + BATCH_MS);
    expect(until(48831853596)).toBe(time("2026-12-11T17:01:11Z") + BATCH_MS);
    expect(until(48835465698)).toBe(time("2026-12-11T17:21:11Z") + BATCH_MS);
  });

  test("of the afternoon's 25 pushes, 6 run their browser jobs, and the newest always does", () => {
    const ahead = MAIN.filter((run) => goesAhead(MAIN, run.id)).map(
      (run) => run.created_at,
    );
    expect(ahead).toEqual([
      "2026-12-11T16:06:48Z",
      "2026-12-11T16:41:11Z",
      "2026-12-11T16:57:47Z",
      "2026-12-11T17:19:32Z",
      "2026-12-11T17:40:43Z",
      "2026-12-11T17:58:07Z",
    ]);
  });

  test("no commit waits more than 20 minutes for a run that tests it", () => {
    for (const run of MAIN) {
      const at = time(run.created_at);
      const tester = MAIN.filter(
        (other) => time(other.created_at) >= at && goesAhead(MAIN, other.id),
      )[0];
      if (!tester) throw new Error(`nothing tests ${run.created_at}`);
      const starts =
        mainBatch(MAIN, tester.id).untilMs || time(tester.created_at);
      expect(starts - at).toBeLessThanOrEqual(BATCH_MS);
    }
  });

  test("runs listed out of order, pull request runs and later runs change nothing", () => {
    const noisy = [
      ...[...MAIN].reverse(),
      {
        id: 49068934727,
        event: "pull_request",
        head_sha: "5491eae9dabe2af69139f74376e28a8ea9df57c5",
        created_at: "2026-12-11T16:44:00Z",
      },
    ];
    for (const run of MAIN)
      expect(mainBatch(noisy, run.id).untilMs).toBe(until(run.id));
  });

  test("a run missing from the listing waits for nothing", () => {
    expect(mainBatch(MAIN, 42).untilMs).toBe(0);
  });

  /**
   * Each run reads only the newest page of main's runs, as it stood when it decided: older runs
   * fall off it. Codex's review of this change found that, replayed from the oldest run on the page,
   * a long burst moved each run's deadline as the page slid, so every run could stand down for one
   * whose deadline had moved too.
   */
  const push = (id: number, at: number): Run => ({
    id,
    event: "push",
    head_sha: `sha${id}`,
    created_at: new Date(at).toISOString(),
  });
  // What each run decides from the page it read, and whether it went ahead: it waits for nothing,
  // or no newer push landed by the end of its wait.
  const sliding = (runs: Run[]) =>
    runs.map((run, index) => {
      const page = runs.slice(Math.max(0, index + 1 - MAIN_PAGE), index + 1);
      const { untilMs } = mainBatch(page, run.id);
      const next = runs[index + 1];
      const at = Date.parse(run.created_at);
      return {
        at,
        untilMs,
        ahead: untilMs === 0 || !next || Date.parse(next.created_at) > untilMs,
      };
    });

  test("a burst longer than a page never postpones main's browser jobs", () => {
    // A push a minute for 5 hours, three pages of runs.
    const start = Date.parse("2026-12-11T08:00:00Z");
    const runs = Array.from({ length: 300 }, (_, i) =>
      push(i + 1, start + i * 60_000),
    );
    const ahead = sliding(runs).filter((run) => run.ahead);
    expect(ahead.length).toBeGreaterThan(0);
    for (const [i, run] of ahead.entries()) {
      const before = ahead[i - 1];
      if (before)
        expect(run.at - before.at).toBeLessThanOrEqual(BATCH_MS + 60_000);
    }
  });

  test("after a quiet 40 minutes, a sliding page gives every run the answer the whole history gives", () => {
    // A push a minute for 50 minutes, 45 quiet, then a push a minute for 90 minutes: the second
    // burst's runs see the first slide off their page, and the gap stay on it.
    const start = Date.parse("2026-12-11T08:00:00Z");
    const runs = [
      ...Array.from({ length: 50 }, (_, i) => push(i + 1, start + i * 60_000)),
      ...Array.from({ length: 90 }, (_, i) =>
        push(100 + i, start + (95 + i) * 60_000),
      ),
    ];
    const paged = sliding(runs);
    for (const [index, run] of runs.entries())
      expect(paged[index]?.untilMs).toBe(
        // The whole history, never cut short by a page.
        mainBatch(runs, run.id, Number.POSITIVE_INFINITY).untilMs,
      );
    // The second burst: its first run goes ahead at once, then one every 20 minutes.
    expect(paged.filter((run) => run.ahead).length).toBeGreaterThanOrEqual(5);
  });

  test("main's push runs are read in one request", () => {
    const calls: string[][] = [];
    expect(
      mainRuns("CopilotKit/OpenBot", "ci.yml", (cmd) => {
        calls.push(cmd);
        return JSON.stringify({ workflow_runs: MAIN });
      }),
    ).toEqual(MAIN);
    expect(calls.map((cmd) => cmd.at(-1))).toEqual([
      "repos/CopilotKit/OpenBot/actions/workflows/ci.yml/runs?branch=main&event=push&per_page=100",
    ]);
    expect(
      mainRuns("CopilotKit/OpenBot", "ci.yml", () => {
        throw new Error("HTTP 502");
      }),
    ).toBeUndefined();
  });

  test("a listing that hangs is cut off at its time, and gives no runs", () => {
    // The real command `changes` passes, run on a `gh` that never answers: the bound is the
    // command's own, so a stalled request cannot hold the run's other jobs. Uncut, its 30 seconds
    // would outlast this test's own 15.
    const asked: number[] = [];
    const runs = mainRuns(
      "CopilotKit/OpenBot",
      "ci.yml",
      (_cmd, timeoutMs) => {
        asked.push(timeoutMs);
        const result = Bun.spawnSync(["sleep", "30"], { timeout: timeoutMs });
        if (result.exitCode !== 0) throw new Error("timed out");
        return result.stdout.toString();
      },
      300,
    );
    expect(runs).toBeUndefined();
    expect(asked).toEqual([300]);
    expect(LISTING_MS).toBeLessThanOrEqual(15_000);
  });
});

type Job = {
  needs?: string | string[];
  if?: string;
  steps?: { run?: string; env?: Record<string, string> }[];
};
const ci = Bun.YAML.parse(
  readFileSync(join(root, ".github/workflows/ci.yml"), "utf8"),
) as { jobs: Record<string, Job> };

const BROWSER_JOBS = [
  "app-browser",
  "app-browser-webkit",
  "app-browser-desktop",
  "app-browser-soak",
];

/** A job's `if` as GitHub evaluates it, for a run of an event that is cancelled or not. */
function runs(
  job: Job,
  needs: Record<string, unknown>,
  cancelled = false,
  event = "push",
): boolean {
  const status = (name: string, value: boolean) => ({
    name,
    minArgs: 0,
    maxArgs: 0,
    call: () => new data.BooleanData(value),
  });
  const functions = [
    status("always", true),
    status("success", !cancelled),
    status("failure", false),
    status("cancelled", cancelled),
  ];
  const tree = new Parser(
    new Lexer(job.if ?? "success()").lex().tokens,
    ["needs", "github"],
    functions,
  ).parse();
  const values = JSON.parse(
    JSON.stringify({ needs, github: { event_name: event } }),
    data.reviver,
  ) as data.Dictionary;
  const result = new Evaluator(
    tree,
    values,
    new Map(functions.map((f) => [f.name, f])),
  ).evaluate();
  return (result as data.BooleanData).value === true;
}

const changes = (settleUntil: string) => ({
  result: "success",
  outputs: {
    app_browser: "true",
    app_browser_webkit: "true",
    draft: "false",
    settle_until: settleUntil,
  },
});

describe("ci.yml: only the real-browser jobs wait, and only on main's push", () => {
  test("settle starts only on a push that changes gave a time, never on a pull request", () => {
    const job = ci.jobs.settle as Job;
    expect(job.needs).toBe("changes");
    expect(runs(job, { changes: changes("1765600000") })).toBe(true);
    expect(runs(job, { changes: changes("") })).toBe(false);
    expect(
      runs(job, { changes: changes("1765600000") }, false, "pull_request"),
    ).toBe(false);
  });

  test.each(BROWSER_JOBS)(
    "%s needs settle, and runs after it waited or was skipped",
    (id) => {
      const job = ci.jobs[id] as Job;
      expect([job.needs].flat()).toEqual(["changes", "settle"]);
      for (const result of ["success", "skipped"])
        expect(runs(job, { changes: changes(""), settle: { result } })).toBe(
          true,
        );
      // A run cancelled while it waited (it stood down for a newer commit) starts none of them.
      expect(
        runs(
          job,
          { changes: changes("1"), settle: { result: "success" } },
          true,
        ),
      ).toBe(false);
      // Nor does a settle that failed or was cancelled, nor a decision that did not succeed.
      for (const result of ["failure", "cancelled"])
        expect(runs(job, { changes: changes("1"), settle: { result } })).toBe(
          false,
        );
      expect(
        runs(job, {
          changes: { ...changes(""), result: "failure" },
          settle: { result: "skipped" },
        }),
      ).toBe(false);
    },
  );

  test("no other job waits for settle, and verify reads its result", () => {
    const waiting = Object.entries(ci.jobs)
      .filter(([, job]) => [job.needs ?? []].flat().includes("settle"))
      .map(([id]) => id)
      .sort();
    expect(waiting).toEqual([...BROWSER_JOBS, "verify"].sort());
  });
});

type Step = { name?: string; run?: string; if?: string };
const settleSteps = ((ci.jobs.settle as Job).steps as Step[] | undefined) ?? [];

/**
 * Runs settle's steps in order, as GitHub does: each with a `run`, a step whose `if` reads
 * `steps.wait.outputs.stood_down` only when the wait step wrote `stood_down=true`. Fakes on PATH:
 * `date` (each call 30 seconds on, from `now`), `sleep` (records its seconds), `timeout` (records
 * its bound; with `hang`, a read of main's tip runs out of it, as a hung one would), `git` (main's
 * tip, from a list the test gives), and scripts/gh.sh (records its arguments; a listing of the
 * run's jobs answers the next of `open`, "<not finished> <did not pass>", then "0 0", or fails
 * with `down`) and scripts/retry.sh
 * (runs its command) in the steps' working directory.
 */
function step(
  until: string,
  now: number,
  tips: string[] = [],
  options: { open?: string[]; hang?: boolean; down?: boolean } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "ci-settle-"));
  const bin = join(dir, "bin");
  const at = (name: string) => join(dir, name);
  Bun.spawnSync(["mkdir", "-p", bin, join(dir, "scripts")]);
  writeFileSync(at("clock"), String(now));
  for (const name of ["slept", "gh", "bounds", "output", "summary"])
    writeFileSync(at(name), "");
  writeFileSync(at("tips"), tips.join("\n"));
  writeFileSync(at("open"), (options.open ?? []).join("\n"));
  const script = (name: string, body: string) => {
    writeFileSync(name, `#!/bin/bash\n${body}\n`);
    chmodSync(name, 0o755);
  };
  script(
    join(bin, "date"),
    `t=$(cat "${at("clock")}"); echo "$t"; echo $((t + 30)) > "${at("clock")}"`,
  );
  script(join(bin, "sleep"), `echo "$1" >> "${at("slept")}"`);
  script(
    join(bin, "timeout"),
    `echo "$1" >> "${at("bounds")}"; shift; ${options.hang ? `[[ "$*" == *"git ls-remote"* ]] && exit 124; ` : ""}exec "$@"`,
  );
  // Each call reads main's next tip; the last stays.
  script(
    join(bin, "git"),
    `tip=$(head -n1 "${at("tips")}"); [ "$(wc -l < "${at("tips")}")" -gt 0 ] && sed -i.bak 1d "${at("tips")}"; [ -n "$tip" ] && printf '%s\trefs/heads/main\n' "$tip"; exit 0`,
  );
  script(
    join(dir, "scripts/gh.sh"),
    `echo "$*" >> "${at("gh")}"; if [[ "$*" == *"/jobs?"* ]]; then ${options.down ? "exit 1; " : ""}n=$(head -n1 "${at("open")}"); sed -i.bak 1d "${at("open")}"; echo "\${n:-0 0}"; fi`,
  );
  script(join(dir, "scripts/retry.sh"), `exec "$@"`);
  const ran: string[] = [];
  for (const one of settleSteps) {
    if (!one.run) continue;
    if (one.if) {
      expect(one.if).toBe("steps.wait.outputs.stood_down == 'true'");
      if (!readFileSync(at("output"), "utf8").includes("stood_down=true"))
        continue;
    }
    const result = Bun.spawnSync(["bash", "-c", one.run], {
      cwd: dir,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        UNTIL: until,
        SHA: "a".repeat(40),
        REPOSITORY: "CopilotKit/OpenBot",
        RUN_ID: "7",
        GITHUB_OUTPUT: at("output"),
        GITHUB_STEP_SUMMARY: at("summary"),
      },
    });
    expect({ step: one.name, exit: result.exitCode }).toEqual({
      step: one.name,
      exit: 0,
    });
    ran.push(one.name ?? "");
  }
  const lines = (name: string) =>
    readFileSync(at(name), "utf8").split("\n").filter(Boolean);
  return {
    ran,
    slept: lines("slept"),
    gh: lines("gh"),
    bounds: lines("bounds").map(Number),
    summary: readFileSync(at("summary"), "utf8"),
  };
}

const listsJobs = (call: string) =>
  call.startsWith(
    "api --paginate repos/CopilotKit/OpenBot/actions/runs/7/jobs?filter=latest&per_page=100 ",
  );
const CANCEL = "api -X POST repos/CopilotKit/OpenBot/actions/runs/7/cancel";

describe("settle's step on main waits for its batch, and stands down if main moves on", () => {
  const self = "a".repeat(40);
  const newer = "b".repeat(40);

  test("main still at this commit when the wait ends: it goes ahead, and asks nothing", () => {
    const { ran, slept, gh } = step("1765600090", 1765600000, [self]);
    // Main's tip read every 30 seconds until the wait is over.
    expect(slept).toEqual(["30", "30"]);
    expect(gh).toEqual([]);
    expect(ran).toEqual(["Wait for main's batch"]);
  });

  test("main moves on: every other job of the run finishes and passes first, then the run is marked and cancels itself", () => {
    // Review of this change: a stand-down that cancelled at once cut off the commit's other checks.
    // Two jobs still running, then none, twice: the mark, then one cancel.
    const { ran, gh, summary } = step(
      "1765601000",
      1765600000,
      [self, self, newer],
      { open: ["2 0", "0 0", "0 0"] },
    );
    expect(ran).toEqual([
      "Wait for main's batch",
      "Stood down for main's batch",
      "Cancel this run's real-browser jobs",
    ]);
    expect(gh.map((call) => (listsJobs(call) ? "jobs" : call))).toEqual([
      "jobs",
      "jobs",
      "jobs",
      CANCEL,
    ]);
    expect(summary).toContain("Stood down");
  });

  test("a job that starts between two reads is waited for too", () => {
    const { gh } = step("1765601000", 1765600000, [newer], {
      open: ["0 0", "1 0", "0 0", "0 0"],
    });
    expect(gh.filter(listsJobs)).toHaveLength(4);
    expect(gh).toContain(CANCEL);
  });

  test("a failed shard on a superseded push keeps the run going: no mark, no cancel, and its browser jobs run", () => {
    // Review of this change: on main a failed shard does not stop the run
    // (.github/actions/stop-on-failure stops pull requests' runs only), and a stand-down then would
    // have ended the run cancelled, its failure read as a batch's.
    const { ran, gh } = step("1765601000", 1765600000, [newer], {
      open: ["1 0", "0 1"],
    });
    expect(ran).toEqual(["Wait for main's batch"]);
    expect(gh.filter(listsJobs)).toHaveLength(2);
    expect(gh).not.toContain(CANCEL);
  });

  test("the run's jobs unreadable: after 10 minutes the browser jobs go ahead, unmarked", () => {
    const { ran, gh, slept } = step("1765601000", 1765600000, [newer], {
      down: true,
    });
    expect(ran).toEqual(["Wait for main's batch"]);
    expect(gh.filter(listsJobs).length).toBeGreaterThan(1);
    expect(gh).not.toContain(CANCEL);
    expect(slept.filter((one) => one === "60").length).toBeLessThanOrEqual(20);
  });

  test("the jobs a stand-down waits for are every job that can finish before settle", () => {
    // The listing leaves out the jobs that need settle, however far down: such a job never
    // finishes first (review of this change: `verify` was counted).
    const jobs = ci.jobs as Record<string, Job & { name?: string }>;
    const needs = (id: string) => [jobs[id]?.needs ?? []].flat();
    const after = new Set(["settle"]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const id of Object.keys(jobs))
        if (!after.has(id) && needs(id).some((need) => after.has(need))) {
          after.add(id);
          grew = true;
        }
    }
    const left = (id: string) => {
      const name = jobs[id]?.name ?? id;
      return name === "verify" || name.startsWith("app (real browser");
    };
    for (const id of Object.keys(jobs))
      if (id !== "settle")
        expect({ id, left: left(id) }).toEqual({ id, left: after.has(id) });
    const run =
      settleSteps.find((one) => one.name === "Wait for main's batch")?.run ??
      "";
    expect(run).toContain('.name != "settle"');
    expect(run).toContain('.name != "verify"');
    expect(run).toContain('startswith("app (real browser")');
    expect(run).toContain("--paginate");
  });

  test("main's tip unreadable: it waits out its time and goes ahead", () => {
    const { slept, gh } = step("1765600060", 1765600000, []);
    expect(slept).toEqual(["30"]);
    expect(gh).toEqual([]);
  });

  test("a read of main's tip that hangs ends by the end of the wait, and the browser jobs go ahead", () => {
    // Review of this change: an unbounded read could hold `settle` to its time limit, and the
    // browser jobs, which need it to succeed, then never ran.
    const { ran, bounds, gh } = step("1765600300", 1765600000, [newer], {
      hang: true,
    });
    expect(ran).toEqual(["Wait for main's batch"]);
    expect(gh).toEqual([]);
    expect(bounds.length).toBeGreaterThan(0);
    for (const bound of bounds) expect(bound).toBeLessThanOrEqual(300);
  });

  test("no time waits not at all", () => {
    expect(step("", 1765600000, [self]).slept).toEqual([]);
  });

  test("never more than 20 minutes, whatever the clock says", () => {
    const { slept } = step("1765699999", 1765600000, [self]);
    expect(slept.reduce((sum, seconds) => sum + Number(seconds), 0)).toBe(
      1200 - 30,
    );
  });
});
