import {
  afterAll,
  beforeAll,
  describe,
  expect,
  test,
  setDefaultTimeout,
} from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildLibrary,
  GREEN_TO_CLOSE,
  type Issue,
  jobFiles,
  type LegResult,
  legResult,
  type Night,
  planIssue,
  readState,
  realClock,
  TITLE,
} from "./date-bomb";
import { readableBunEnv } from "./flaky-tests";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (1 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

/**
 * The Date bomb job (scripts/date-bomb.ts): a test holding a date five days out passes with the
 * clock unmoved and fails with it moved 7 days, through the same `run` path the nightly legs take;
 * a process that test spawns reads the moved clock too; and the one `date-bomb` issue says what
 * failed, at which offset, and when a night is green.
 *
 * The clock is moved by libfaketime, which loads on Linux only (macOS strips DYLD_INSERT_LIBRARIES
 * from a signed runtime such as Bun's), so the clock tests run on Linux, as CI does.
 */

const ROOT = join(import.meta.dir, "..");
const SCRIPT = "scripts/date-bomb.ts";
const FIXTURE = "./scripts/date-bomb.fixtures/due-in-five-days.fixture.ts";
const DAY = 86_400_000;

let scratch = "";
beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), "date-bomb-test-"));
});
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

function runScript(args: string[], env: Record<string, string> = {}) {
  const result = Bun.spawnSync(["bun", SCRIPT, ...args], {
    cwd: ROOT,
    env: { ...readableBunEnv(), ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

/**
 * The library is built from source fetched from GitHub, which the suite's network guard refuses
 * (tests/support/network-guard.ts). So these run where it is already built (DATE_BOMB_LIB, which
 * .github/actions/date-bomb sets: each Date bomb shard runs this file in the suite, with the clock
 * already moved, and the run here replaces that offset with its own), or where the run opts in to
 * fetching it (OPENBOT_LIVE_DATE_BOMB=1).
 */
const clockReady =
  process.platform === "linux" &&
  Boolean(process.env.DATE_BOMB_LIB || process.env.OPENBOT_LIVE_DATE_BOMB);

describe.skipIf(!clockReady)("the moved clock", () => {
  beforeAll(async () => {
    await buildLibrary();
  }, 120_000);

  test("a test holding a date five days out passes at +0 and fails at +7", () => {
    const due = new Date(realClock() + 5 * DAY).toISOString();
    const leg = (days: number) => {
      const out = join(scratch, `fixture-${days}.json`);
      const run = runScript(
        [
          "run",
          "--days",
          String(days),
          "--label",
          "fixture",
          "--out",
          out,
          "--",
          "bun",
          "test",
          FIXTURE,
        ],
        { DATE_BOMB_DUE: due },
      );
      return {
        exitCode: run.exitCode,
        result: JSON.parse(readFileSync(out, "utf8")) as LegResult,
      };
    };

    const today = leg(0);
    expect(today.exitCode).toBe(0);
    expect(today.result).toMatchObject({ days: 0, exitCode: 0, failures: [] });

    const inAWeek = leg(7);
    expect(inAWeek.exitCode).not.toBe(0);
    expect(inAWeek.result.days).toBe(7);
    expect(inAWeek.result.failures).toEqual([
      {
        name: "an offer due in five days is still open",
        file: "scripts/date-bomb.fixtures/due-in-five-days.fixture.ts",
      },
    ]);
    expect(inAWeek.result.reason).toBeUndefined();
  }, 60_000);

  test("a process the tests spawn, and its own child, read the moved clock", () => {
    // The probe reads its own clock, a spawned `bun -e 'console.log(Date.now())'`, and that
    // process's child; the run fails unless all three were moved 30 days.
    const moved = runScript([
      "run",
      "--days",
      "30",
      "--probe",
      "--",
      "bun",
      SCRIPT,
      "probe",
    ]);
    expect(moved.exitCode).toBe(0);
    const clocks = JSON.parse(
      moved.stdout
        .split("\n")
        .find((line) => line.includes("date-bomb-probe")) ?? "{}",
    )["date-bomb-probe"] as Record<string, number>;
    expect(Object.keys(clocks).sort()).toEqual([
      "child",
      "grandchild",
      "runner",
    ]);
    for (const at of Object.values(clocks)) {
      expect(Math.abs(at - (realClock() + 30 * DAY))).toBeLessThan(10 * 60_000);
    }
  }, 60_000);

  test("a probe whose clock did not move fails the run", () => {
    // The probe reads the clock of a command; `date +%s%3N` run by a shell outside the preload
    // stands for a server the library never reached.
    const unmoved = runScript([
      "run",
      "--days",
      "7",
      "--probe",
      "--",
      "env",
      "-u",
      "LD_PRELOAD",
      "bun",
      SCRIPT,
      "probe",
    ]);
    expect(unmoved.exitCode).not.toBe(0);
    expect(unmoved.stderr).toContain("not moved");
  }, 60_000);
});

describe("what a leg reports", () => {
  test("a test that failed on its retry too is a failure; one that passed on its retry is not", () => {
    const stderr = [
      "scripts/a.test.ts:",
      "(fail) holds the date [1.00ms]",
      "(fail) holds the date (attempt 2) [1.00ms]",
      "(fail) flakes once [1.00ms]",
      "(pass) flakes once (attempt 2) [1.00ms]",
      "(pass) fine [1.00ms]",
      "",
      " 2 pass",
      " 1 fail",
    ].join("\n");
    expect(legResult("tests (shard 1 of 5)", 7, 1, stderr)).toEqual({
      label: "tests (shard 1 of 5)",
      days: 7,
      exitCode: 1,
      failures: [{ name: "holds the date", file: "scripts/a.test.ts" }],
    });
  });

  test("a leg that stopped before bun's counts is unfinished, not green", () => {
    const result = legResult(
      "tests (shard 2 of 5)",
      30,
      137,
      "scripts/a.test.ts:\n",
    );
    expect(result.failures).toEqual([]);
    expect(result.reason).toContain("before bun reached its closing counts");
  });

  test("the browser leg runs the same files CI's real-browser job names", () => {
    const files = jobFiles(
      readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
      "app-browser",
    );
    expect(files.length).toBeGreaterThan(10);
    for (const file of files) expect(existsSync(join(ROOT, file))).toBe(true);
  });
});

describe("the date-bomb issue", () => {
  const leg = (days: number, failures: string[] = []): LegResult => ({
    label: "tests (shard 1 of 5)",
    days,
    exitCode: failures.length ? 1 : 0,
    failures: failures.map((name) => ({
      name,
      file: "app/tests/time-text.test.ts",
    })),
  });
  const night = (
    id: number,
    results: LegResult[],
    expected = results.length,
  ): Night => ({
    id,
    url: `https://github.com/CopilotKit/OpenBot/actions/runs/${id}`,
    results,
    expected,
  });
  const asIssue = (
    number: number,
    body: string,
    state: "open" | "closed" = "open",
  ): Issue => ({
    number,
    title: TITLE,
    state,
    body,
  });

  test("a red night opens one issue naming each failing test, its file and the offsets it failed at", () => {
    const action = planIssue(
      undefined,
      night(11, [
        leg(7, ["says last used 2 days ago"]),
        leg(30, ["says last used 2 days ago", "retires the model"]),
      ]),
    );
    expect(action.kind).toBe("open");
    if (action.kind !== "open") return;
    expect(action.title).toBe(TITLE);
    expect(action.body).toContain(
      "| says last used 2 days ago | `app/tests/time-text.test.ts` | +7 days, +30 days |",
    );
    expect(action.body).toContain(
      "| retires the model | `app/tests/time-text.test.ts` | +30 days |",
    );
    expect(action.body).toContain(
      "https://github.com/CopilotKit/OpenBot/actions/runs/11",
    );
    expect(readState(action.body)).toMatchObject({ green: 0, runs: [11] });
  });

  test("the same failures the next night update the table without another comment; new ones comment", () => {
    const first = planIssue(undefined, night(11, [leg(7, ["a"])]));
    if (first.kind !== "open") throw new Error("expected an open");
    const same = planIssue(asIssue(5, first.body), night(12, [leg(7, ["a"])]));
    expect(same).toMatchObject({ kind: "update", number: 5 });
    if (same.kind !== "update") return;
    expect(same.comment).toBeUndefined();
    expect(same.body).toContain("runs/12");
    const more = planIssue(
      asIssue(5, same.body),
      night(13, [leg(7, ["a", "b"])]),
    );
    expect(more.kind === "update" && more.comment).toContain("runs/13");
  });

  test("a green night says so, and the issue closes after a run of green nights, and reopens on red", () => {
    const first = planIssue(undefined, night(1, [leg(7, ["a"])]));
    if (first.kind !== "open") throw new Error("expected an open");
    let body = first.body;
    for (let n = 1; n <= GREEN_TO_CLOSE; n++) {
      const action = planIssue(
        asIssue(5, body),
        night(100 + n, [leg(7), leg(30)]),
      );
      expect(action.kind).toBe("update");
      if (action.kind !== "update") return;
      expect(action.comment).toContain(`runs/${100 + n}`);
      expect(action.state).toBe(n === GREEN_TO_CLOSE ? "closed" : undefined);
      body = action.body;
    }
    expect(
      planIssue(asIssue(5, body, "closed"), night(200, [leg(7)])),
    ).toMatchObject({ kind: "none" });
    const red = planIssue(
      asIssue(5, body, "closed"),
      night(201, [leg(30, ["b"])]),
    );
    expect(red).toMatchObject({ kind: "update", state: "open" });
  });

  test("a leg that left no result keeps the night red, and a run is counted once", () => {
    const action = planIssue(undefined, night(21, [leg(7)], 2));
    expect(action.kind).toBe("open");
    if (action.kind !== "open") return;
    expect(action.body).toContain("1 leg(s) left no result");
    expect(
      planIssue(asIssue(5, action.body), night(21, [leg(7)], 2)),
    ).toMatchObject({ kind: "none" });
  });
});
