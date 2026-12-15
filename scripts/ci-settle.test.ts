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
/** A job as the jobs API lists it. */
const job = (
  name: string,
  status: string,
  conclusion: string | null = null,
) => ({
  name,
  status,
  conclusion,
});
// The batch run's real-browser jobs, all run to a result: one passed, one failed, as a red batch.
const BROWSERS_RAN = [
  job("app (real browser)", "completed", "success"),
  job("app (real browser, WebKit) (shard 1 of 8)", "completed", "failure"),
  job("app (real browser, memory soak)", "completed", "success"),
];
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
  own?: unknown[][];
  /** The batch run's status at each read, the last repeated. */
  heirStatus?: string[];
  /** The batch run's jobs, once it finished. */
  heirJobs?: unknown[];
  /** Requests that fail, by a part of their path. */
  down?: string[];
};

/**
 * Runs settle's steps in order, as GitHub does: each with a `run`, a step whose `if` reads
 * `steps.wait.outputs.stood_down` only when the wait step wrote `stood_down=true`. Fakes on PATH:
 * `date` (a clock the fake `sleep` moves on, from `now`, and records), `timeout` (runs its command),
 * and scripts/gh.sh, which records each request and answers it from `fakes`, through the step's
 * own `--jq` filter run by jq: so the filters the step really sends are the ones under test.
 */
function step(until: string, now: number, fakes: Fakes = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ci-settle-"));
  const bin = join(dir, "bin");
  const at = (name: string) => join(dir, name);
  Bun.spawnSync(["mkdir", "-p", bin, join(dir, "scripts"), at("q")]);
  writeFileSync(at("clock"), String(now));
  for (const name of ["slept", "gh", "output", "summary"])
    writeFileSync(at(name), "");
  const queue = (name: string, bodies: unknown[]) => {
    for (const [index, body] of bodies.entries())
      writeFileSync(at(`q/${name}.${index + 1}`), JSON.stringify(body));
  };
  queue("runs", [
    { workflow_runs: fakes.runs ?? [pushRun(SELF, now - 60, SHA)] },
  ]);
  queue("compare", [{ status: fakes.relation ?? "ahead" }]);
  queue(
    "own",
    (fakes.own ?? [OWN_PASSED]).map((jobs) => ({ jobs })),
  );
  queue(
    "heir",
    (fakes.heirStatus ?? ["completed"]).map((status) => ({ status })),
  );
  queue("heirjobs", [{ jobs: fakes.heirJobs ?? BROWSERS_RAN }]);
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
    `echo "$1" >> "${at("slept")}"; echo $(( $(cat "${at("clock")}") + $1 )) > "${at("clock")}"`,
  );
  script(join(bin, "timeout"), `shift; exec "$@"`);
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
  */actions/runs/${HEIR}/jobs\\?*) name=heirjobs ;;
  */actions/runs/${HEIR}) name=heir ;;
  *) exit 0 ;;
esac
n=$(( $(cat "${at("q")}/$name.count" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "${at("q")}/$name.count"
file="${at("q")}/$name.$n"
[ -f "$file" ] || file=$(ls "${at("q")}/$name".[0-9]* | sort -t. -k2 -n | tail -n1)
jq -r "$filter" "$file"`,
  );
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
        SHA,
        REPOSITORY: "CopilotKit/OpenBot",
        RUN_ID: String(SELF),
        BATCH: String(HEIR),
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
  };
}

const STAND_DOWN = [
  "Wait for main's batch",
  "Stood down for main's batch",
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

  test("a newer push in its window that tested it: once every other check passed, the run is marked and cancels itself", () => {
    const { ran, asked, output, summary } = step(String(UNTIL), NOW, {
      runs: inWindow,
      own: [
        [...OWN_PASSED.slice(0, 1), job("tests (shard 1 of 4)", "in_progress")],
        OWN_PASSED,
      ],
      heirStatus: ["in_progress", "completed"],
    });
    expect(ran).toEqual(STAND_DOWN);
    expect(asked).toEqual([
      "main's runs",
      "compare",
      "own jobs",
      "own jobs",
      "own jobs",
      "batch run",
      "batch run",
      "batch jobs",
      "cancel",
    ]);
    expect(output).toContain(`batch=${HEIR}`);
    expect(summary).toContain(`/actions/runs/${HEIR}`);
  });

  test("a push just after the window never takes over, however late the step reads main", () => {
    // Review of this change: pushes at 00:00, 01:00, 19:50 and 20:05. The 19:50 run's window ends
    // at 20:00; its first read after 20:05 saw main's new tip and stood down, and nothing ran the
    // browser jobs until 40:00. The window is now read by when each run was created.
    const late = UNTIL + 300;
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
    expect(asked).not.toContain("batch run");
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

  test.each([
    [
      "cancelled before its browser jobs ran",
      [job("app (real browser)", "completed", "cancelled")],
    ],
    [
      "its browser jobs skipped, as when its `changes` failed",
      [job("app (real browser)", "completed", "skipped")],
    ],
    [
      "none of its browser jobs ever listed",
      [job("changes", "completed", "failure")],
    ],
    [
      "one browser job lost among those that ran",
      [
        ...BROWSERS_RAN,
        job(
          "app (real browser, WebKit) (shard 2 of 8)",
          "completed",
          "cancelled",
        ),
      ],
    ],
  ])(
    "the batch run %s: this run runs its own browser jobs, unmarked",
    (_why, heirJobs) => {
      // Review of this change: a run that stood down for a newer one that then lost its browser jobs
      // left the batch untested, the final WebKit run with it, and idle main never ran it again.
      const { ran, asked } = step(String(UNTIL), NOW, {
        runs: inWindow,
        heirJobs,
      });
      expect(ran).toEqual(["Wait for main's batch"]);
      expect(asked.at(-1)).toBe("batch jobs");
      expect(asked).not.toContain("cancel");
    },
  );

  test("the batch run still going after 45 minutes: the browser jobs go ahead, unmarked", () => {
    const { ran, slept, asked } = step(String(UNTIL), NOW, {
      runs: inWindow,
      heirStatus: ["in_progress"],
    });
    expect(ran).toEqual(["Wait for main's batch"]);
    expect(asked).not.toContain("cancel");
    // The window's 600 seconds, then a read a minute for 45 minutes.
    expect(slept[0]).toBe(600);
    expect(slept.slice(1).every((one) => one === 60)).toBe(true);
    expect(slept.slice(1).reduce((a, b) => a + b, 0)).toBe(2700);
  });

  test("the API unreadable: after 45 minutes the browser jobs go ahead, unmarked", () => {
    const { ran, asked } = step(String(UNTIL), NOW, {
      runs: inWindow,
      down: ["/actions/"],
    });
    expect(ran).toEqual(["Wait for main's batch"]);
    expect(asked.length).toBeGreaterThan(40);
    expect(asked).not.toContain("cancel");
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
