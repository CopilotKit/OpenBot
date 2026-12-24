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
  MAIN_PAGES,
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

  const PAGE_URL =
    "repos/CopilotKit/OpenBot/actions/workflows/ci.yml/runs?branch=main&event=push&per_page=100";
  /** A `gh` that answers each page of `runs` (newest first), and records what it was asked. */
  const pages = (runs: Run[], calls: string[]) => (cmd: string[]) => {
    const url = cmd.at(-1) ?? "";
    calls.push(url);
    const page = Number(/&page=(\d+)/.exec(url)?.[1] ?? "1");
    return JSON.stringify({
      workflow_runs: runs.slice((page - 1) * MAIN_PAGE, page * MAIN_PAGE),
    });
  };
  const newestFirst = (runs: Run[]) =>
    [...runs].sort((a, b) => b.created_at.localeCompare(a.created_at));

  test("main's push runs are read in one request when the first page holds a quiet gap", () => {
    const calls: string[] = [];
    const listed = mainRuns(
      "CopilotKit/OpenBot",
      "ci.yml",
      pages(newestFirst(MAIN), calls),
      48842079294,
    );
    expect(listed?.runs).toEqual(newestFirst(MAIN));
    expect(calls).toEqual([PAGE_URL]);
    expect(
      mainRuns(
        "CopilotKit/OpenBot",
        "ci.yml",
        () => {
          throw new Error("HTTP 502");
        },
        1,
      ),
    ).toBeUndefined();
  });

  test("a burst longer than a page is read back to its quiet gap, and every run gets the whole history's answer", () => {
    // Review of this change: from 9 to 13 December 2026 one page held no quiet 40 minutes for 130
    // of 459 pushes, which then all went ahead at once, so the batch saved 152 runs, not 221. A
    // push a minute for 50 minutes, 45 quiet, then a push every 2 minutes for 7 hours: 210 runs
    // after the gap, three pages.
    const start = Date.parse("2026-12-11T08:00:00Z");
    const runs = [
      ...Array.from({ length: 50 }, (_, i) => push(i + 1, start + i * 60_000)),
      ...Array.from({ length: 210 }, (_, i) =>
        push(100 + i, start + (95 + 2 * i) * 60_000),
      ),
    ];
    let reads = 0;
    for (const [index, run] of runs.entries()) {
      const calls: string[] = [];
      const listed = mainRuns(
        "CopilotKit/OpenBot",
        "ci.yml",
        pages(newestFirst(runs.slice(0, index + 1)), calls),
        run.id,
      );
      reads += calls.length;
      expect(calls.length).toBeLessThanOrEqual(MAIN_PAGES);
      if (!listed) throw new Error("unread");
      expect(mainBatch(listed.runs, run.id, listed.page).untilMs).toBe(
        mainBatch(runs, run.id, Number.POSITIVE_INFINITY).untilMs,
      );
    }
    // Most runs read one page; only the burst's late runs read more.
    expect(reads).toBeLessThan(runs.length * 2);
  });

  test("with no quiet gap in five pages, each run waits for the end of its clock window, alike for every run in it", () => {
    // A push a minute for 10 hours: 600 runs, the last 60 of which read five full pages and no gap.
    const start = Date.parse("2026-12-11T08:03:00Z");
    const runs = Array.from({ length: 600 }, (_, i) =>
      push(i + 1, start + i * 60_000),
    );
    const decided = runs.slice(-60).map((run) => {
      const calls: string[] = [];
      const listed = mainRuns(
        "CopilotKit/OpenBot",
        "ci.yml",
        pages(newestFirst(runs.slice(0, run.id)), calls),
        run.id,
      );
      expect(calls).toHaveLength(MAIN_PAGES);
      if (!listed) throw new Error("unread");
      return {
        at: Date.parse(run.created_at),
        until: mainBatch(listed.runs, run.id, listed.page).untilMs,
      };
    });
    for (const { at, until } of decided) {
      const window = Math.ceil(at / BATCH_MS) * BATCH_MS;
      expect(until).toBe(window === at ? 0 : window);
      expect(until === 0 || until - at <= BATCH_MS).toBe(true);
    }
    // So the last push of each window, and one landing on its turn, go ahead: about one in 20.
    const ahead = decided.filter(
      ({ until }, i) =>
        until === 0 || (decided[i + 1]?.at ?? Number.POSITIVE_INFINITY) > until,
    );
    expect(ahead.length).toBeGreaterThanOrEqual(3);
    expect(ahead.length).toBeLessThanOrEqual(4);
  });

  test("a later page that cannot be read leaves the runs read so far, and the clock's window", () => {
    const start = Date.parse("2026-12-11T08:03:00Z");
    const runs = Array.from({ length: 150 }, (_, i) =>
      push(i + 1, start + i * 60_000),
    );
    const listed = mainRuns(
      "CopilotKit/OpenBot",
      "ci.yml",
      (cmd) => {
        if ((cmd.at(-1) ?? "").includes("&page=2")) throw new Error("HTTP 502");
        return pages(newestFirst(runs), [])(cmd);
      },
      150,
    );
    expect(listed?.runs).toHaveLength(MAIN_PAGE);
    if (!listed) throw new Error("unread");
    const at = Date.parse(runs[149]?.created_at ?? "");
    expect(mainBatch(listed.runs, 150, listed.page).untilMs).toBe(
      Math.ceil(at / BATCH_MS) * BATCH_MS,
    );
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
      1,
      300,
    );
    expect(runs).toBeUndefined();
    expect(asked).toEqual([300]);
    expect(LISTING_MS).toBeLessThanOrEqual(15_000);
  });

  test("the review's boundary: a push just after a window's end starts the next window, and the window's newest push goes ahead", () => {
    // Pushes at 00:00, 01:00, 19:50 and 20:05 after a quiet hour. 00:00 goes at once; 01:00 and
    // 19:50 share the window to 20:00, and 19:50, its newest, goes ahead then; 20:05 waits for
    // 40:00 because 19:50's browser jobs started at 20:00 (settle hands over by when runs were
    // created, so a late read of main's tip no longer stands 19:50 down for 20:05).
    const base = Date.parse("2026-12-11T10:00:00Z");
    const at = (minutes: number) => base + minutes * 60_000;
    const runs = [
      push(1, at(-90)),
      push(2, at(0)),
      push(3, at(1)),
      push(4, at(19 + 50 / 60)),
      push(5, at(20 + 5 / 60)),
    ];
    expect(runs.map((run) => mainBatch(runs, run.id).untilMs)).toEqual([
      0,
      0,
      at(20),
      at(20),
      at(40),
    ]);
    expect(
      runs.filter((run) => goesAhead(runs, run.id)).map((run) => run.id),
    ).toEqual([1, 2, 4, 5]);
  });
});

type Job = {
  name?: string;
  needs?: string | string[];
  if?: string;
  steps?: { name?: string; run?: string; env?: Record<string, string> }[];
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

/** `format, lint, types` passed. */
const passed = { result: "success" };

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
      expect([job.needs].flat()).toEqual(["changes", "settle", "static"]);
      for (const result of ["success", "skipped"])
        expect(
          runs(job, {
            changes: changes(""),
            settle: { result },
            static: passed,
          }),
        ).toBe(true);
      // A run cancelled while it waited (it stood down for a newer commit) starts none of them.
      expect(
        runs(
          job,
          {
            changes: changes("1"),
            settle: { result: "success" },
            static: passed,
          },
          true,
        ),
      ).toBe(false);
      // Nor does a settle that failed or was cancelled, nor a decision that did not succeed.
      for (const result of ["failure", "cancelled"])
        expect(
          runs(job, {
            changes: changes("1"),
            settle: { result },
            static: passed,
          }),
        ).toBe(false);
      expect(
        runs(job, {
          changes: { ...changes(""), result: "failure" },
          settle: { result: "skipped" },
          static: passed,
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

/** A workflow expression, as ci.yml writes it. */
const expression = (inside: string) => ["$", `{{ ${inside} }}`].join("");
const SELF = 7;
const HEIR = 9;
const SHA = "a".repeat(40);
const iso = (seconds: number) =>
  new Date(seconds * 1000).toISOString().replace(".000Z", "Z");
/** A push run on main, as the runs API lists it. */
const pushRun = (
  id: number,
  createdSeconds: number,
  sha = `${id}`.padEnd(40, "b"),
) => ({
  id,
  event: "push",
  head_sha: sha,
  created_at: iso(createdSeconds),
});
type ApiJob = {
  name: string;
  status: string;
  conclusion: string | null;
  steps?: { name: string; conclusion: string | null }[];
};
/** A job as the jobs API lists it. */
const job = (
  name: string,
  status: string,
  conclusion: string | null = null,
): ApiJob => ({ name, status, conclusion, steps: [] });
// The real-browser jobs of main's run 49424628771 (14 December 2026), as the jobs API listed them:
// all 19, each of which ran its tests (the step that runs scripts/browser-files.ts) and passed.
// The two WebKit checks this change names (ci.yml, REQUIRED_STEPS) ran unnamed in that run, so
// the API listed each by its first line; here they carry the names they now get.
const REQUIRED: Record<string, string> = {
  "app (real browser, WebKit) (shard 1 of 8)": "WebKit clipboard check",
  "app (real browser, desktop setup window)": "Desktop window in WebKit",
};
const UNNAMED = 'Run bash scripts/pull-image.sh "$PLAYWRIGHT_IMAGE"';
function named(one: ApiJob): ApiJob {
  const name = REQUIRED[one.name];
  return name
    ? {
        ...one,
        steps: (one.steps ?? []).map((s) =>
          s.name === UNNAMED ? { ...s, name } : s,
        ),
      }
    : one;
}
const REAL_BROWSERS = (
  JSON.parse(
    readFileSync(
      join(
        import.meta.dir,
        "ci-settle.fixtures",
        "main-run-49424628771-browser-jobs.json",
      ),
      "utf8",
    ),
  ) as { jobs: ApiJob[] }
).jobs.map(named);
// The start of the name the API gives the step that lists each browser job's test files and runs
// them (`mapfile -t files < <(bun scripts/browser-files.ts <job>)`).
const TEST_STEP = "Run mapfile -t files < <(bun scripts/browser-";
const isWebKit = (one: ApiJob) => one.name.includes("WebKit");
/** The real jobs, with `name`'s changed as `change` says. */
const withJob = (name: string, change: (one: ApiJob) => ApiJob) =>
  REAL_BROWSERS.map((one) => (one.name === name ? change(one) : one));
const unfinished = (one: ApiJob): ApiJob => ({
  ...one,
  status: "in_progress",
  conclusion: null,
});
const failingStep = (
  name: string,
  stepStart: string,
  conclusion = "failure",
  job = "failure",
) =>
  withJob(name, (one) => ({
    ...one,
    conclusion: job,
    steps: (one.steps ?? []).map((s) =>
      s.name.startsWith(stepStart) ? { ...s, conclusion } : s,
    ),
  }));
const atAttempt = (jobs: ApiJob[], attempt: number) =>
  jobs.map((one) => ({ ...one, run_attempt: attempt }) as ApiJob);
const OWN_PASSED = [
  job("changes", "completed", "success"),
  job("tests (shard 1 of 4)", "completed", "success"),
  job("settle", "in_progress"),
  job("app (real browser)", "queued"),
  job("verify", "queued"),
];

type Fakes = {
  /** Main's push runs of CI, as listed whenever the step reads them. */
  runs?: unknown[];
  /** How the newest run in the window relates to this commit (the compare API's `status`). */
  relation?: string;
  /** This run's jobs at each read, the last repeated. */
  own?: ApiJob[][];
  /** The batch run's jobs at each read, the last repeated; each read is served in pages of 10. */
  batchJobs?: ApiJob[][];
  /** The batch run's status at each read, the last repeated. */
  batchStatus?: string[];
  /** Requests that fail, by a part of their path. */
  down?: string[];
  /** How long each API read takes, in seconds; past its bound, `timeout` cuts it off there. */
  readSeconds?: number;
  /** The clock moves only for the minute between reads, not its random extra: exact timings. */
  steadyPolls?: boolean;
};

/**
 * Runs settle's steps in order, as GitHub does: each with a `run`, a step whose `if` reads
 * `steps.wait.outputs.stood_down` only when the wait step wrote `stood_down=true`. Fakes on PATH:
 * `date` (a clock the fake `sleep` moves on, from `now`, and records), `timeout` (runs its command),
 * and scripts/gh.sh, which records each request and answers it from `fakes`: page by page with
 * `--paginate`, as gh does, each page through the step's own `--jq` filter run by jq. So the
 * filters, the paging and the tally the step really runs are the ones under test.
 */
function step(until: string, now: number, fakes: Fakes = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ci-settle-"));
  const bin = join(dir, "bin");
  const at = (name: string) => join(dir, name);
  Bun.spawnSync(["mkdir", "-p", bin, join(dir, "scripts"), at("q")]);
  writeFileSync(at("clock"), String(now));
  for (const name of ["slept", "gh", "output", "summary"])
    writeFileSync(at(name), "");
  /** Each read of `name` answers its pages, q/<name>.<read>.<page>. */
  const reads = (name: string, answers: unknown[][]) => {
    for (const [read, pages] of answers.entries())
      for (const [page, body] of pages.entries())
        writeFileSync(
          at(`q/${name}.${read + 1}.${page + 1}`),
          JSON.stringify(body),
        );
  };
  const paged = (jobs: ApiJob[]) =>
    Array.from(
      { length: Math.max(1, Math.ceil(jobs.length / 10)) },
      (_, i) => ({
        jobs: jobs.slice(i * 10, i * 10 + 10),
      }),
    );
  reads("runs", [
    [{ workflow_runs: fakes.runs ?? [pushRun(SELF, now - 60, SHA)] }],
  ]);
  reads("compare", [[{ status: fakes.relation ?? "ahead" }]]);
  reads("own", (fakes.own ?? [OWN_PASSED]).map(paged));
  reads("batchjobs", (fakes.batchJobs ?? [REAL_BROWSERS]).map(paged));
  reads(
    "batch",
    (fakes.batchStatus ?? ["in_progress"]).map((status) => [{ status }]),
  );
  writeFileSync(
    at("down"),
    (fakes.down ?? []).map((part) => `${part}\n`).join(""),
  );
  const script = (name: string, body: string) => {
    writeFileSync(name, `#!/bin/bash\n${body}\n`);
    chmodSync(name, 0o755);
  };
  script(join(bin, "date"), `cat "${at("clock")}"`);
  script(
    join(bin, "sleep"),
    `echo "$1" >> "${at("slept")}"; ${fakes.steadyPolls ? `(( $1 < 60 )) && exit 0; ` : ""}echo $(( $(cat "${at("clock")}") + $1 )) > "${at("clock")}"`,
  );
  // A read takes `readSeconds` on the clock; one longer than its bound is cut off at the bound,
  // as timeout(1) does, and fails with its 124.
  script(
    join(bin, "timeout"),
    `bound=$1; shift; took=${fakes.readSeconds ?? 0}
if (( took > bound )); then echo $(( $(cat "${at("clock")}") + bound )) > "${at("clock")}"; exit 124; fi
echo $(( $(cat "${at("clock")}") + took )) > "${at("clock")}"
exec "$@"`,
  );
  script(
    join(dir, "scripts/gh.sh"),
    `echo "$*" >> "${at("gh")}"
path=""; filter="."
while (( $# )); do
  case "$1" in
    --jq) filter="$2"; shift ;;
    repos/*) path="$1" ;;
  esac
  shift
done
while read -r part; do [ -n "$part" ] && [[ "$path" == *"$part"* ]] && exit 1; done < "${at("down")}"
case "$path" in
  */actions/workflows/ci.yml/runs\\?*) name=runs ;;
  */compare/*) name=compare ;;
  */actions/runs/${SELF}/jobs\\?*) name=own ;;
  */actions/runs/${HEIR}/jobs\\?*) name=batchjobs ;;
  */actions/runs/${HEIR}) name=batch ;;
  *) exit 0 ;;
esac
n=$(( $(cat "${at("q")}/$name.count" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "${at("q")}/$name.count"
[ -f "${at("q")}/$name.$n.1" ] || n=$(ls "${at("q")}/$name".*.1 | sed -E 's/.*\\.([0-9]+)\\.1$/\\1/' | sort -n | tail -n1)
for page in $(ls "${at("q")}/$name.$n".* | sed -E 's/.*\\.//' | sort -n); do
  jq -r "$filter" "${at("q")}/$name.$n.$page"
done`,
  );
  const ran: string[] = [];
  for (const one of settleSteps) {
    // The checkout's own steps (its clearing before a second try: scripts/ci-downloads.test.ts).
    if (!one.run || one.name === "Clear the first try's checkout") continue;
    if (one.if) {
      expect(one.if).toBe("steps.wait.outputs.stood_down == 'true'");
      if (!readFileSync(at("output"), "utf8").includes("stood_down=true"))
        continue;
    }
    const env = (one as Step & { env?: Record<string, string> }).env ?? {};
    const result = Bun.spawnSync(["bash", "-c", one.run], {
      cwd: dir,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        UNTIL: until,
        SHA,
        REPOSITORY: "CopilotKit/OpenBot",
        RUN_ID: String(SELF),
        BATCH: String(HEIR),
        // The list exactly as ci.yml sets it.
        ...(env.BROWSER_JOBS ? { BROWSER_JOBS: env.BROWSER_JOBS } : {}),
        ...(env.REQUIRED_STEPS ? { REQUIRED_STEPS: env.REQUIRED_STEPS } : {}),
        GITHUB_OUTPUT: at("output"),
        GITHUB_STEP_SUMMARY: at("summary"),
      },
    });
    expect({
      step: one.name,
      exit: result.exitCode,
      stderr: result.exitCode ? result.stderr.toString() : "",
    }).toEqual({ step: one.name, exit: 0, stderr: "" });
    ran.push(one.name ?? "");
  }
  const lines = (name: string) =>
    readFileSync(at(name), "utf8").split("\n").filter(Boolean);
  const gh = lines("gh");
  return {
    ran,
    slept: lines("slept").map(Number),
    gh,
    asked: gh.map((call) =>
      call.includes("/cancel")
        ? "cancel"
        : call.includes("/compare/")
          ? "compare"
          : call.includes(`/runs/${SELF}/jobs`)
            ? "own jobs"
            : call.includes(`/runs/${HEIR}/jobs`)
              ? "batch jobs"
              : call.includes(`/runs/${HEIR}`)
                ? "batch run"
                : call.includes("/workflows/ci.yml/runs")
                  ? "main's runs"
                  : call,
    ),
    output: readFileSync(at("output"), "utf8"),
    summary: readFileSync(at("summary"), "utf8"),
    /** The clock when the step ended: sleeps and reads both count. */
    ended: Number(readFileSync(at("clock"), "utf8")),
  };
}

const MARK_STEP = `Stood down for main's batch: run ${expression("steps.wait.outputs.batch")}`;
const STAND_DOWN = [
  "Wait for main's batch",
  MARK_STEP,
  "Cancel this run's real-browser jobs",
];

describe("settle's step on main waits for the end of its window, and hands over only to a run confirmed to have tested it", () => {
  // The window ends at UNTIL; this run (7) was created a minute before NOW.
  const NOW = 1765600000;
  const UNTIL = NOW + 600;
  const inWindow = [pushRun(SELF, NOW - 60, SHA), pushRun(HEIR, UNTIL - 30)];

  test("no newer push in its window: it waits out the window, and its browser jobs go ahead", () => {
    const { ran, slept, asked } = step(String(UNTIL), NOW);
    expect(slept).toEqual([600]);
    expect(ran).toEqual(["Wait for main's batch"]);
    expect(asked).toEqual(["main's runs"]);
  });

  test("a newer push in its window whose run ran every real-browser job's tests: once every other check passed, the run is marked with that run and cancels itself", () => {
    const { ran, asked, output, summary } = step(String(UNTIL), NOW, {
      runs: inWindow,
      own: [
        [
          job("changes", "completed", "success"),
          job("tests (shard 1 of 4)", "in_progress"),
        ],
        OWN_PASSED,
      ],
      batchJobs: [REAL_BROWSERS.map(unfinished), REAL_BROWSERS],
    });
    expect(ran).toEqual(STAND_DOWN);
    expect(asked).toEqual([
      "main's runs",
      "compare",
      "own jobs",
      "own jobs",
      "own jobs",
      "batch jobs",
      "batch jobs",
      "cancel",
    ]);
    expect(output).toContain(`batch=${HEIR}`);
    expect(summary).toContain(`/actions/runs/${HEIR}`);
  });

  // Independent review of this change: the step that lists a job's test files also pulls the
  // browser image, starts it, and runs the tests, so its failing reads the same through the API
  // whether a test failed or the image never came. Only a pass shows the tests ran, so a red batch
  // is tested again by every run that waited for it.
  test("a batch run with a WebKit shard whose tests failed: a red batch is tested again by this run", () => {
    const name = "app (real browser, WebKit) (shard 3 of 8)";
    const { ran, asked } = step(String(UNTIL), NOW, {
      runs: inWindow,
      batchJobs: [
        withJob(name, (one) => ({
          ...one,
          conclusion: "failure",
          steps: (one.steps ?? []).map((s) =>
            s.name.startsWith(TEST_STEP) ? { ...s, conclusion: "failure" } : s,
          ),
        })),
      ],
    });
    expect(ran).toEqual(["Wait for main's batch"]);
    expect(asked).not.toContain("cancel");
  });

  test("a push just after the window never takes over, however late the step reads main", () => {
    // Review of this change: pushes at 00:00, 01:00, 19:50 and 20:05. The 19:50 run's window ends
    // at 20:00; its first read after 20:05 saw main's new tip and stood down, and nothing ran the
    // browser jobs until 40:00. The window is now read by when each run was created.
    const late = UNTIL + 60;
    const { ran, asked } = step(String(UNTIL), late, {
      runs: [pushRun(SELF, NOW - 60, SHA), pushRun(HEIR, UNTIL + 5)],
    });
    expect(ran).toEqual(["Wait for main's batch"]);
    expect(asked).toEqual(["main's runs"]);
  });

  test("the newest run in the window is the one it waits for, not a later one", () => {
    const { ran, gh } = step(String(UNTIL), NOW, {
      runs: [...inWindow, pushRun(11, UNTIL + 1)],
    });
    expect(ran).toEqual(STAND_DOWN);
    expect(gh.some((call) => call.includes("/runs/11"))).toBe(false);
  });

  test("a newer run on a commit that does not descend from this one takes nothing over", () => {
    const { ran, asked } = step(String(UNTIL), NOW, {
      runs: inWindow,
      relation: "diverged",
    });
    expect(ran).toEqual(["Wait for main's batch"]);
    expect(asked).toEqual(["main's runs", "compare"]);
  });

  test("a failed shard on a superseded push keeps the run going: no mark, no cancel, and its browser jobs run", () => {
    // On main a failed shard does not stop the run (.github/actions/stop-on-failure stops pull
    // requests' runs only), and a stand-down would have ended it cancelled, its failure read as a
    // batch's.
    const { ran, asked } = step(String(UNTIL), NOW, {
      runs: inWindow,
      own: [
        [job("tests (shard 1 of 4)", "in_progress")],
        [job("tests (shard 1 of 4)", "completed", "failure")],
      ],
    });
    expect(ran).toEqual(["Wait for main's batch"]);
    expect(asked).not.toContain("cancel");
    expect(asked).not.toContain("batch jobs");
  });

  test("a job that starts between two reads is waited for too", () => {
    const { ran, asked } = step(String(UNTIL), NOW, {
      runs: inWindow,
      own: [
        OWN_PASSED,
        [job("tests (shard 2 of 4)", "queued")],
        OWN_PASSED,
        OWN_PASSED,
      ],
    });
    expect(ran).toEqual(STAND_DOWN);
    expect(asked.filter((one) => one === "own jobs")).toHaveLength(4);
  });

  // Independent review of this change: the batch run's jobs were counted as any listed subset,
  // so a run with all eight WebKit legs missing, or one leg that failed at checkout, still stood
  // the older run down.
  test.each([
    [
      "all eight WebKit legs missing",
      REAL_BROWSERS.filter((one) => !isWebKit(one)),
    ],
    ["no browser job at all", [job("changes", "completed", "failure")]],
  ])(
    "the batch run finished with %s: this run runs its own browser jobs, unmarked",
    (_why, batchJobs) => {
      const { ran, asked } = step(String(UNTIL), NOW, {
        runs: inWindow,
        batchJobs: [batchJobs],
        batchStatus: ["completed"],
      });
      expect(ran).toEqual(["Wait for main's batch"]);
      expect(asked.slice(-2)).toEqual(["batch jobs", "batch run"]);
      expect(asked).not.toContain("cancel");
    },
  );

  test("the batch run still going with its WebKit legs not listed yet: it waits, then hands over once they ran", () => {
    const { ran } = step(String(UNTIL), NOW, {
      runs: inWindow,
      batchJobs: [REAL_BROWSERS.filter((one) => !isWebKit(one)), REAL_BROWSERS],
      batchStatus: ["in_progress"],
    });
    expect(ran).toEqual(STAND_DOWN);
  });

  test.each([
    [
      "a leg cancelled before it ran",
      withJob("app (real browser)", (one) => ({
        ...one,
        conclusion: "cancelled",
      })),
    ],
    [
      "its browser jobs skipped, as when its `changes` failed",
      REAL_BROWSERS.map((one) => ({
        ...one,
        conclusion: "skipped",
        steps: [],
      })),
    ],
    [
      "a WebKit leg that failed at checkout, before its tests",
      withJob("app (real browser, WebKit) (shard 5 of 8)", (one) => ({
        ...one,
        conclusion: "failure",
        steps: (one.steps ?? []).map((s) =>
          s.name.startsWith("Run actions/checkout")
            ? { ...s, conclusion: "failure" }
            : s.name.startsWith(TEST_STEP)
              ? { ...s, conclusion: "skipped" }
              : s,
        ),
      })),
    ],
  ])(
    "the batch run lost a browser job (%s): this run runs its own, unmarked",
    (_why, batchJobs) => {
      // Review of this change: a run that stood down for a newer one that then lost its browser
      // jobs left the batch untested, the final WebKit run with it, and idle main never ran it.
      const { ran, asked } = step(String(UNTIL), NOW, {
        runs: inWindow,
        batchJobs: [batchJobs],
      });
      expect(ran).toEqual(["Wait for main's batch"]);
      expect(asked.at(-1)).toBe("batch jobs");
      expect(asked).not.toContain("cancel");
    },
  );

  test.each([
    [
      "the browser image pull failed on WebKit shard 1, a check beside its tests",
      failingStep(
        "app (real browser, WebKit) (shard 1 of 8)",
        'Run bash scripts/pull-image.sh "$PLAYWRIGHT_IMAGE"',
      ),
    ],
    [
      "discovery found no test files (the step that lists them, pulls the image and runs them failed)",
      failingStep("app (real browser, memory soak)", TEST_STEP),
    ],
    [
      "the browser container did not start (the same step failed)",
      failingStep("app (real browser, desktop setup window)", TEST_STEP),
    ],
    [
      "the WebKit smoke beside Chromium shard 1 failed",
      failingStep(
        "app (real browser, Chromium) (shard 1 of 8)",
        "WebKit smoke",
      ),
    ],
    [
      "a step allowed to fail failed, though the job passed",
      failingStep(
        "app (real browser, Chromium) (shard 2 of 8)",
        "Run actions/upload-artifact",
        "failure",
        "success",
      ),
    ],
    [
      "a job listed twice with two answers",
      [
        ...REAL_BROWSERS,
        { ...(REAL_BROWSERS[0] as ApiJob), conclusion: "failure" },
      ],
    ],
    [
      "jobs from two attempts (failed jobs run again)",
      [
        ...atAttempt(REAL_BROWSERS.slice(0, 18), 1),
        ...atAttempt(REAL_BROWSERS.slice(18), 2),
      ],
    ],
  ] as [string, ApiJob[]][])(
    "the batch run's evidence is not a clean pass (%s): this run runs its own browser jobs, unmarked",
    (_why, batchJobs) => {
      const { ran, asked } = step(String(UNTIL), NOW, {
        runs: inWindow,
        batchJobs: [batchJobs],
      });
      expect(ran).toEqual(["Wait for main's batch"]);
      expect(asked).not.toContain("cancel");
    },
  );

  // Independent review of this change: the WebKit clipboard check skipped, the desktop window's
  // WebKit step absent, or every attempt number missing, each still stood the older run down.
  const withSteps = (
    name: string,
    change: (steps: NonNullable<ApiJob["steps"]>) => ApiJob["steps"],
  ) => withJob(name, (one) => ({ ...one, steps: change(one.steps ?? []) }));
  const WEBKIT_1 = "app (real browser, WebKit) (shard 1 of 8)";
  const DESKTOP = "app (real browser, desktop setup window)";
  test.each([
    [
      "the WebKit clipboard check skipped",
      withSteps(WEBKIT_1, (steps) =>
        steps.map((s) =>
          s.name === "WebKit clipboard check"
            ? { ...s, conclusion: "skipped" }
            : s,
        ),
      ),
    ],
    [
      "the desktop window's WebKit step absent",
      withSteps(DESKTOP, (steps) =>
        steps.filter((s) => s.name !== "Desktop window in WebKit"),
      ),
    ],
    [
      "the desktop window's WebKit step with no conclusion",
      withSteps(DESKTOP, (steps) =>
        steps.map((s) =>
          s.name === "Desktop window in WebKit"
            ? { ...s, conclusion: null }
            : s,
        ),
      ),
    ],
    [
      "the step that runs the tests absent",
      withSteps("app (real browser)", (steps) =>
        steps.filter((s) => !s.name.startsWith(TEST_STEP)),
      ),
    ],
    [
      "a step with no conclusion in a finished job",
      withSteps("app (real browser, memory soak)", (steps) =>
        steps.map((s, i) => (i === 1 ? { ...s, conclusion: null } : s)),
      ),
    ],
    [
      "a finished job with no conclusion",
      withJob("app (real browser, Chromium) (shard 6 of 8)", (one) => ({
        ...one,
        conclusion: null,
      })),
    ],
    [
      "no attempt number on any job",
      REAL_BROWSERS.map((one) => {
        const { run_attempt: _, ...rest } = one as ApiJob & {
          run_attempt?: number;
        };
        return rest as ApiJob;
      }),
    ],
    ["attempt number 0 on every job", atAttempt(REAL_BROWSERS, 0)],
    [
      "one job with no attempt number",
      withJob("app (real browser, WebKit) (shard 8 of 8)", (one) => {
        const { run_attempt: _, ...rest } = one as ApiJob & {
          run_attempt?: number;
        };
        return rest as ApiJob;
      }),
    ],
  ] as [string, ApiJob[]][])(
    "evidence missing or unclear (%s): this run runs its own browser jobs, unmarked",
    (_why, batchJobs) => {
      const { ran, asked } = step(String(UNTIL), NOW, {
        runs: inWindow,
        batchJobs: [batchJobs],
      });
      expect(ran).toEqual(["Wait for main's batch"]);
      expect(asked).not.toContain("cancel");
    },
  );

  test("the steps skipped by their own condition on main's push (the WebKit smoke, the WebKit image pull on other shards) still hand over", () => {
    const skipped = REAL_BROWSERS.flatMap((one) =>
      (one.steps ?? [])
        .filter((s) => s.conclusion === "skipped")
        .map((s) => `${one.name}: ${s.name}`),
    );
    expect(skipped.some((one) => one.endsWith(": WebKit smoke"))).toBe(true);
    expect(skipped.length).toBeGreaterThan(10);
    const { ran } = step(String(UNTIL), NOW, { runs: inWindow });
    expect(ran).toEqual(STAND_DOWN);
  });

  test("each required step is a named step of the job it is required on, and the jobs are among the 19", () => {
    const wait = settleSteps.find(
      (one) => one.name === "Wait for main's batch",
    ) as Step & { env?: Record<string, string> };
    const pairs = (wait.env?.REQUIRED_STEPS ?? "")
      .split(";")
      .map((pair) => pair.split(">") as [string, string]);
    expect(Object.fromEntries(pairs)).toEqual(REQUIRED);
    const jobs = ci.jobs;
    const stepsOf = (id: string) =>
      (jobs[id]?.steps ?? []).map((one) => one.name);
    expect(stepsOf("app-browser-webkit")).toContain("WebKit clipboard check");
    expect(stepsOf("app-browser-desktop")).toContain(
      "Desktop window in WebKit",
    );
    for (const [job] of pairs)
      expect((wait.env?.BROWSER_JOBS ?? "").split(";")).toContain(job);
  });

  test("a rerun between two pages of the batch run's jobs: the pages disagree on the attempt, so this run runs its own", () => {
    // Pages of 10: the first from attempt 1, the second from attempt 2.
    const { ran, asked } = step(String(UNTIL), NOW, {
      runs: inWindow,
      batchJobs: [
        [
          ...atAttempt(REAL_BROWSERS.slice(0, 10), 1),
          ...atAttempt(REAL_BROWSERS.slice(10), 2),
        ],
      ],
    });
    expect(ran).toEqual(["Wait for main's batch"]);
    expect(asked).not.toContain("cancel");
  });

  test("a batch run run again in full that passed: every job from the new attempt, so it hands over", () => {
    const { ran } = step(String(UNTIL), NOW, {
      runs: inWindow,
      batchJobs: [atAttempt(REAL_BROWSERS, 2)],
    });
    expect(ran).toEqual(STAND_DOWN);
  });

  test("each poll waits a minute and up to half a minute more at random", () => {
    const { slept } = step(String(UNTIL), NOW, {
      runs: inWindow,
      batchJobs: [REAL_BROWSERS.map(unfinished)],
    });
    const polls = slept.slice(1);
    for (const [index, seconds] of polls.entries())
      if (index % 2 === 0) expect(seconds).toBe(60);
      else {
        expect(seconds).toBeGreaterThanOrEqual(0);
        expect(seconds).toBeLessThanOrEqual(30);
      }
    expect(new Set(polls.filter((_, i) => i % 2 === 1)).size).toBeGreaterThan(
      1,
    );
  });

  // Every time counts from the end of the window (UNTIL), on the clock: sleeps and reads alike.
  test("the batch run's browser jobs never finishing: its browser jobs go ahead, unmarked, by 15 minutes after the window", () => {
    const { ran, asked, ended } = step(String(UNTIL), NOW, {
      runs: inWindow,
      batchJobs: [REAL_BROWSERS.map(unfinished)],
    });
    expect(ran).toEqual(["Wait for main's batch"]);
    expect(asked).not.toContain("cancel");
    expect(ended - UNTIL).toBeGreaterThan(900 - 91);
    expect(ended - UNTIL).toBeLessThanOrEqual(900);
  });

  test("the API unreadable: its browser jobs go ahead within 3 minutes of the window", () => {
    // Review of this change: an outage held the last push 20 minutes and then 45 more before its
    // browser jobs, past main-green's wait.
    const { ran, asked, ended } = step(String(UNTIL), NOW, {
      runs: inWindow,
      down: ["/actions/"],
    });
    expect(ran).toEqual(["Wait for main's batch"]);
    expect(asked).not.toContain("cancel");
    expect(ended - UNTIL).toBeGreaterThanOrEqual(60);
    expect(ended - UNTIL).toBeLessThanOrEqual(180);
  });

  // Independent review of this change: the 3 minutes were checked only after the run list and
  // the compare had answered, and only against the 15: a late answer stood the run down.
  test("a slow outage, each failing read taking 59 seconds: its browser jobs go ahead by 3 minutes after the window", () => {
    const { ran, asked, ended } = step(String(UNTIL), UNTIL, {
      runs: inWindow,
      down: ["/actions/"],
      readSeconds: 59,
    });
    expect(ran).toEqual(["Wait for main's batch"]);
    expect(asked).not.toContain("cancel");
    expect(ended - UNTIL).toBeLessThanOrEqual(180);
  });

  test("a descendant found only as the 3 minutes end is not trusted: its browser jobs go ahead", () => {
    // Started 70 seconds after the window, reads of 55: the run list answers at 125, the compare
    // says `ahead` at exactly 180.
    const { ran, asked, ended } = step(String(UNTIL), UNTIL + 70, {
      runs: inWindow,
      readSeconds: 55,
    });
    expect(asked).toEqual(["main's runs", "compare"]);
    expect(ended).toBe(UNTIL + 180);
    expect(ran).toEqual(["Wait for main's batch"]);
  });

  test("a runner that starts 175 seconds after the window with slow reads: the run list is cut off at 3 minutes, and nothing is taken over", () => {
    const { ran, asked, ended } = step(String(UNTIL), UNTIL + 175, {
      runs: inWindow,
      readSeconds: 55,
    });
    expect(ran).toEqual(["Wait for main's batch"]);
    // Its 5 seconds left cut the run list off before it answered.
    expect(asked).toEqual([]);
    expect(ended).toBe(UNTIL + 180);
  });

  test("a runner that starts after the 3 minutes asks nothing and goes ahead", () => {
    const { ran, asked, ended } = step(String(UNTIL), UNTIL + 181, {
      runs: inWindow,
    });
    expect(ran).toEqual(["Wait for main's batch"]);
    expect(asked).toEqual([]);
    expect(ended).toBe(UNTIL + 181);
  });

  test.each([
    ["each read slow, 45 seconds", 45],
    ["each read hanging past its cut-off", 600],
  ])(
    "%s: the handoff still ends by 15 minutes after the window",
    (_why, readSeconds) => {
      const { ran, asked, ended } = step(String(UNTIL), NOW, {
        runs: inWindow,
        batchJobs: [REAL_BROWSERS.map(unfinished)],
        readSeconds,
      });
      expect(ran).toEqual(["Wait for main's batch"]);
      expect(asked).not.toContain("cancel");
      expect(ended - UNTIL).toBeLessThanOrEqual(900);
    },
  );

  test("a confirmation that answers only at the deadline is not trusted", () => {
    // Started 40 seconds after the window, reads of 40 seconds and a minute between: the run list
    // and the compare answer by 120 seconds, its own jobs twice, then the batch run's jobs from
    // 260 seconds every 100. The seventh read, from 860 to 900, is the first to show every browser
    // job passed: it answers at the deadline, too late to stand down on.
    const { ran, asked, ended } = step(String(UNTIL), UNTIL + 40, {
      runs: inWindow,
      readSeconds: 40,
      steadyPolls: true,
      batchJobs: [
        ...Array(6).fill(REAL_BROWSERS.map(unfinished)),
        REAL_BROWSERS,
      ],
    });
    expect(asked).toEqual([
      "main's runs",
      "compare",
      "own jobs",
      "own jobs",
      ...Array(7).fill("batch jobs"),
    ]);
    expect(ended).toBe(UNTIL + 900);
    expect(ran).toEqual(["Wait for main's batch"]);
  });

  test("the same evidence a round earlier, inside the deadline, hands over", () => {
    const { ran, ended } = step(String(UNTIL), UNTIL + 40, {
      runs: inWindow,
      readSeconds: 40,
      steadyPolls: true,
      batchJobs: [
        ...Array(5).fill(REAL_BROWSERS.map(unfinished)),
        REAL_BROWSERS,
      ],
    });
    expect(ran).toEqual(STAND_DOWN);
    expect(ended).toBeLessThan(UNTIL + 900 + 60 + 120);
  });

  test("a runner that starts 5 minutes late with the API down goes ahead at once: the 3 minutes count from the window", () => {
    const { ran, ended } = step(String(UNTIL), UNTIL + 300, {
      runs: inWindow,
      down: ["/actions/"],
    });
    expect(ran).toEqual(["Wait for main's batch"]);
    expect(ended).toBe(UNTIL + 300);
  });

  test.each([
    ["a runner that starts 2,000 seconds after the window", 2000, []],
    ["a runner that starts just past the handoff's 15 minutes", 900, []],
  ] as [string, number, string[]][])(
    "%s goes ahead at once, asking nothing",
    (_why, lateBy, expected) => {
      const { ran, asked, slept, ended } = step(String(UNTIL), UNTIL + lateBy, {
        runs: inWindow,
      });
      expect(ran).toEqual(["Wait for main's batch"]);
      expect(asked).toEqual(expected);
      expect(slept).toEqual([]);
      expect(ended).toBe(UNTIL + lateBy);
    },
  );

  test("a runner that starts 5 minutes late keeps the window's deadline, not a new one", () => {
    const { ran, ended } = step(String(UNTIL), UNTIL + 300, {
      runs: inWindow,
      batchJobs: [REAL_BROWSERS.map(unfinished)],
    });
    expect(ran).toEqual(["Wait for main's batch"]);
    expect(ended - UNTIL).toBeLessThanOrEqual(900);
  });

  test("from the push, its browser jobs start by 35 minutes, and settle's limit holds that", () => {
    const { ended } = step(String(NOW + 1200), NOW, {
      runs: [pushRun(SELF, NOW - 60, SHA), pushRun(HEIR, NOW + 1100)],
      batchJobs: [REAL_BROWSERS.map(unfinished)],
      readSeconds: 59,
    });
    expect(ended - NOW).toBeLessThanOrEqual(1200 + 900);
    const limit = Number(
      (ci.jobs.settle as Job & { "timeout-minutes"?: number })[
        "timeout-minutes"
      ],
    );
    // The handoff, then the mark and a cancel that may take its 60 seconds and 120 more.
    expect(limit * 60).toBeGreaterThanOrEqual(1200 + 900 + 180);
    expect(limit).toBeLessThanOrEqual(45);
  });

  test("never more than 20 minutes, whatever the clock says, and the window ends then too", () => {
    const { ran, slept, asked } = step("1765699999", NOW, {
      runs: [pushRun(SELF, NOW - 60, SHA), pushRun(HEIR, NOW + 1300)],
    });
    expect(slept).toEqual([1200]);
    expect(ran).toEqual(["Wait for main's batch"]);
    expect(asked).toEqual(["main's runs"]);
  });

  test("no time waits not at all", () => {
    const { ran, slept, gh } = step("", NOW);
    expect(ran).toEqual(["Wait for main's batch"]);
    expect(slept).toEqual([]);
    expect(gh).toEqual([]);
  });

  test("the browser jobs it requires are every real-browser job of main's push run, each with the step that runs its tests", () => {
    const jobs = ci.jobs as Record<
      string,
      Job & {
        name?: string;
        strategy?: { matrix?: { shard?: number[] } };
        steps?: { run?: string }[];
      }
    >;
    const expected = Object.values(jobs)
      .filter((one) => (one.name ?? "").startsWith("app (real browser"))
      .flatMap((one) => {
        const name = one.name ?? "";
        const shards = one.strategy?.matrix?.shard;
        // Main's push runs both engines (scripts/ci-changes.ts, browserEngines).
        return shards
          ? ["Chromium", "WebKit"].flatMap((engine) =>
              shards.map((shard) =>
                name
                  .replace(expression("matrix.engine"), engine)
                  .replace(expression("matrix.shard"), String(shard)),
              ),
            )
          : [name];
      })
      .sort();
    const wait = settleSteps.find(
      (one) => one.name === "Wait for main's batch",
    ) as Step & { env?: Record<string, string> };
    expect((wait.env?.BROWSER_JOBS ?? "").split(";").sort()).toEqual(expected);
    expect(expected).toHaveLength(19);
    expect(REAL_BROWSERS.map((one) => one.name).sort()).toEqual(expected);
    // Each job runs its tests in a step the API names by its first line, which the tally reads.
    for (const one of Object.values(jobs).filter((j) =>
      (j.name ?? "").startsWith("app (real browser"),
    ))
      expect(
        (one.steps ?? []).some((s) =>
          (s.run ?? "").startsWith(
            "mapfile -t files < <(bun scripts/browser-files.ts ",
          ),
        ),
      ).toBe(true);
    expect(wait.run).toContain(`startswith("${TEST_STEP}")`);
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
});

// The heavy jobs, the real-browser jobs, the shards and the changed tests, wait for `format, lint,
// types` and are skipped when it fails: a push that fails it never bills their runners (Depot,
// 15 December 2026: most of the bill was 8-core legs of pushes that went red). A skipped
// `static` (nothing it checks changed) holds nothing back.
const STATIC_GATED = [...BROWSER_JOBS, "test", "changed-tests"];

describe("ci.yml: the heavy jobs start only after format, lint, types", () => {
  const ready = {
    changes: {
      result: "success",
      outputs: {
        app_browser: "true",
        app_browser_webkit: "true",
        draft: "false",
        settle_until: "",
        suite: "true",
        partial: "true",
      },
    },
    settle: { result: "skipped" },
  };

  test.each(STATIC_GATED)("%s needs static", (id) => {
    expect([ci.jobs[id]?.needs].flat()).toContain("static");
  });

  test.each(STATIC_GATED)(
    "%s runs after static passed or was skipped, and never after it failed",
    (id) => {
      const job = ci.jobs[id] as Job;
      for (const result of ["success", "skipped"])
        expect(
          runs(job, { ...ready, static: { result } }, false, "pull_request"),
        ).toBe(true);
      for (const result of ["failure", "cancelled"])
        expect(
          runs(job, { ...ready, static: { result } }, false, "pull_request"),
        ).toBe(false);
      // Nor in a run cancelled while it waited (a newer push).
      expect(
        runs(
          job,
          { ...ready, static: { result: "success" } },
          true,
          "pull_request",
        ),
      ).toBe(false);
    },
  );
});
