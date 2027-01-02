import { describe, expect, test, setDefaultTimeout } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  failingTests,
  flakyAcrossRuns,
  flakyInRun,
  type Issue,
  type Job,
  keeperOf,
  MASS_FAILURE,
  oneOutage,
  quiet,
  sameCode,
} from "./ci-watch";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (0 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

/**
 * The rules scripts/ci-watch.ts files issues by, held to real CI output: the jobs of a run of this
 * repository's CI whose WebKit job failed and then passed when re-run (run 45545231902), the log
 * of a failed WebKit job, and the log of a desktop build whose Rust test failed and then passed.
 */

const FIXTURES = join(import.meta.dir, "ci-watch.fixtures");
const rerun = JSON.parse(
  readFileSync(join(FIXTURES, "rerun-jobs.json"), "utf8"),
) as Job[];
const webkitLog = readFileSync(join(FIXTURES, "bun-webkit.log"), "utf8");

describe("a flaky job", () => {
  test("is one that failed and then passed when its run was re-run, never the job that adds the others up", () => {
    expect(flakyInRun(rerun, 2).map((job) => job.name)).toEqual([
      "app (real browser, WebKit)",
    ]);
  });

  test("is returned as its failed attempt, whose log names the test", () => {
    const [job] = flakyInRun(rerun, 2);
    expect(job?.run_attempt).toBe(1);
    expect(job?.conclusion).toBe("failure");
  });

  test("is none in a run that was not re-run", () => {
    const firstAttempt = rerun.filter((job) => job.run_attempt === 1);
    expect(flakyInRun(firstAttempt, 1)).toEqual([]);
  });

  test("is also one that failed in an earlier run of the same commit and passes now", () => {
    const failed = rerun.filter((job) => job.run_attempt === 1);
    const passed = rerun.filter((job) => job.run_attempt === 2);
    expect(flakyAcrossRuns(passed, [failed]).map((job) => job.name)).toEqual([
      "app (real browser, WebKit)",
    ]);
  });

  /**
   * Regression, 17 Dec 2026: a dispatched run that failed and dispatched runs with other inputs that
   * passed, all on one commit, were taken for the same code, and 25 "Flaky test" issues were opened
   * for tests that had never flaked; a dispatched failure and a pull request's pass on one commit
   * opened a "Flaky job" one. The runs as GitHub's API gave them.
   */
  test("is never one whose earlier run was dispatched, or ran for another event", () => {
    const sha = "aed9c5b233a1f0c2b7d4e6f8091a2b3c4d5e6f70";
    const dispatched = { event: "workflow_dispatch", head_sha: sha };
    expect(sameCode(dispatched, dispatched)).toBe(false);
    expect(sameCode({ event: "pull_request", head_sha: sha }, dispatched)).toBe(
      false,
    );
    expect(
      sameCode(
        { event: "repository_dispatch", head_sha: sha },
        { event: "repository_dispatch", head_sha: sha },
      ),
    ).toBe(false);
    // Two pushes of one commit, or a pull request's runs of one head: the same code.
    expect(
      sameCode(
        { event: "push", head_sha: sha },
        { event: "push", head_sha: sha },
      ),
    ).toBe(true);
    expect(
      sameCode(
        { event: "pull_request", head_sha: sha },
        { event: "pull_request", head_sha: sha },
      ),
    ).toBe(true);
  });

  test(`more than ${MASS_FAILURE} tests failing in one job is one outage, filed as the job's issue`, () => {
    // 25 tests failing at once in one shard, as on 17 Dec 2026.
    const log = Array.from(
      { length: 25 },
      (_, i) =>
        `2026-12-17T16:58:0${i % 10}.1234567Z (fail) a journey ${i} > does its thing [1203.00ms]`,
    ).join("\n");
    const tests = failingTests(log);
    expect(tests).toHaveLength(25);
    expect(oneOutage(tests)).toBe(true);
    expect(oneOutage(tests.slice(0, 2))).toBe(false);
  });
});

describe("the tests a failed job's log names", () => {
  test("are Bun's failed tests, each once, by their full name", () => {
    expect(failingTests(webkitLog)).toEqual([
      "the chat and the audit log's filters while the organization is moved or out of reach > each says the server's sentence calmly, in chromium, 1440, light",
    ]);
  });

  test("are cargo's failed tests in the desktop app's log", () => {
    const log = readFileSync(join(FIXTURES, "cargo-desktop.log"), "utf8");
    expect(failingTests(log)).toEqual([
      "windows::tests::a_probe_that_answers_late_is_reported_slow_with_its_duration",
    ]);
  });

  test("leave out the go a retry adds, as the notes of a run name a test", () => {
    expect(
      failingTests(
        "2026-12-04T10:00:00.0000000Z (fail) a group > a test (attempt 2) [12.00ms]\n",
      ),
    ).toEqual(["a group > a test"]);
  });

  test("are none in a log with no failed test", () => {
    expect(
      failingTests(
        "2026-11-25T04:13:47.5963824Z (pass) Routines on the strip > opened directly [949.74ms]\n",
      ),
    ).toEqual([]);
  });
});

test("text from a log pings nobody and closes no code span", () => {
  expect(quiet("@octocat said `hi`")).toBe("@​octocat said 'hi'");
});

describe("one issue per title", () => {
  // Three runs of CI Watch for the runs of 2 December each found no "CI / verify" issue and each
  // opened one: #2740, #2741 and #2742.
  const title = "CI over budget: CI / verify";
  const issues: Issue[] = [
    { number: 2742, title, state: "open" },
    { number: 2739, title: "CI over budget: CI / native types", state: "open" },
    { number: 2741, title, state: "open" },
    { number: 2740, title, state: "open" },
  ];

  test("every run writes to the oldest issue with the title, so runs that raced settle on one", () => {
    expect(keeperOf(issues, title)?.number).toBe(2740);
    expect(keeperOf(issues.slice(0, 1), title)?.number).toBe(2742);
  });

  test("a closed issue with the title is still the one written to, and reopened", () => {
    expect(
      keeperOf([{ number: 12, title, state: "closed" }, ...issues], title),
    ).toEqual({ number: 12, title, state: "closed" });
  });

  test("no issue with the title is none", () => {
    expect(keeperOf(issues, "CI over budget: CI / build")).toBeUndefined();
  });
});

test("a guard evidence edit cannot report a flaky code job", () => {
  const code = {
    id: 1,
    name: "guards on main's tip",
    run_attempt: 1,
    conclusion: "failure",
    started_at: null,
    completed_at: null,
  };
  const edit = {
    ...code,
    run_attempt: 2,
    conclusion: "success",
    steps: [{ name: "Metadata-only PR edit", conclusion: "success" }],
  };
  expect(flakyInRun([code, edit], 2)).toEqual([]);
  expect(flakyAcrossRuns([edit], [[code]])).toEqual([]);
  expect(
    flakyAcrossRuns(
      [{ ...code, conclusion: "success" }],
      [[{ ...edit, conclusion: "failure" }]],
    ),
  ).toEqual([]);
});
