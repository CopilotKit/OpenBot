import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BROWSER_JOBS,
  browserFilesAt,
  discoveryLine,
  EVERY_APP_LIST,
  everyAppFileAt,
} from "./browser-files";
import {
  buildLibrary,
  clockEnv,
  type Failure,
  failureWhen,
  GREEN_TO_CLOSE,
  type Issue,
  type LegResult,
  legResult,
  MONTH_START,
  monthStart,
  type Night,
  patchLibfaketime,
  planIssue,
  proofVerdict,
  readState,
  realClock,
  TITLE,
  withStarts,
} from "./date-bomb";
import {
  CLOCK_VARIABLES,
  formatOffset,
  movedClockEnv,
  nextMoment,
  readOffset,
  readStarts,
  sharedMonotonic,
  startOffset,
  writeOffset,
} from "./date-bomb-time-of-day";
import { readableBunEnv } from "./flaky-tests";
import { discoverTestFiles, laneSchedule, suiteIgnores } from "./test-ci-lanes";

// It launches a browser (scripts/test-timeouts.ts): at least 30 s, Playwright's own test default.
setDefaultTimeout(30_000);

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

/**
 * This process's environment without what moves a clock: run in a Date bomb leg, this file's own
 * children would otherwise inherit the leg's moved clock.
 */
function unmoved(): Record<string, string | undefined> {
  const env = readableBunEnv();
  for (const name of Object.keys(env))
    if (
      /^(LD_PRELOAD|FAKETIME|DATE_BOMB_|BUN_OPTIONS$|NO_FAKE_STAT$)/.test(name)
    )
      delete env[name];
  return env;
}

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

  test("the proof's own failure passes its step, and shows on the run as no error", () => {
    // As .github/actions/date-bomb runs it, in GitHub Actions: bun test and this script would each
    // annotate a failure there, and a deliberate one must not read as a date bomb.
    const due = new Date(realClock() + 5 * DAY).toISOString();
    const proof = (days: number) =>
      runScript(
        [
          "run",
          "--days",
          String(days),
          "--label",
          "proof",
          "--expect-exit",
          "1",
          "--",
          "bun",
          "test",
          FIXTURE,
        ],
        { DATE_BOMB_DUE: due, GITHUB_ACTIONS: "true" },
      );
    const moved = proof(7);
    expect(moved.exitCode).toBe(0);
    expect(`${moved.stdout}${moved.stderr}`).not.toMatch(/^::(error|group)/m);
    // Unmoved it passes, so the proof fails, and says so where the run shows it.
    const unmoved = proof(0);
    expect(unmoved.exitCode).toBe(1);
    expect(unmoved.stdout).toMatch(/^::error title=Date bomb::/m);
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

  const compiler = Bun.spawnSync(["sh", "-c", "command -v cc"]).exitCode === 0;
  test.skipIf(!compiler)(
    "a signal handler that runs while its thread waits reads the moved clock, as a database's timeouts read it",
    () => {
      // libfaketime turned faking off for a thread while it waited, so PostgreSQL's SIGALRM handler
      // read the real clock, and statement_timeout never fired (scripts/date-bomb.ts,
      // patchLibfaketime). The probe fails unless the clock the handler read was moved.
      const program = join(scratch, "signal-clock");
      const built = Bun.spawnSync(
        [
          "cc",
          "-O1",
          "-o",
          program,
          join(ROOT, "scripts/date-bomb.fixtures/signal-clock.c"),
        ],
        { env: unmoved(), stderr: "pipe" },
      );
      expect(built.stderr.toString()).toBe("");
      expect(built.exitCode).toBe(0);
      const run = runScript([
        "run",
        "--days",
        "7",
        "--probe",
        "--",
        "bun",
        SCRIPT,
        "probe",
        "--clock",
        "--",
        program,
      ]);
      expect(run.stderr).not.toContain("not moved");
      expect(run.exitCode).toBe(0);
    },
    60_000,
  );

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

describe.skipIf(!clockReady)("toolchains and hangs", () => {
  beforeAll(async () => {
    await buildLibrary();
  }, 120_000);

  const numbers = (text: string) =>
    [...text.matchAll(/^\d{13}$/gm)].map((match) => Number(match[0]));

  test("a command on the real-clock list reads the real clock, and the test process the moved one", () => {
    // A command of the list's kind: on PATH, named in DATE_BOMB_REAL_CLOCK_COMMANDS, printing the
    // clock it reads. Beside it, the same clock read by a process that is not on the list.
    const bin = mkdtempSync(join(scratch, "bin-"));
    writeFileSync(
      join(bin, "date-bomb-clock-fixture"),
      `#!/bin/sh\nexec bun -e 'console.log(Date.now())'\n`,
      { mode: 0o755 },
    );
    const run = runScript(
      [
        "run",
        "--days",
        "7",
        "--label",
        "toolchain",
        "--",
        "sh",
        "-c",
        "date-bomb-clock-fixture && bun -e 'console.log(Date.now())'",
      ],
      {
        PATH: `${bin}:${process.env.PATH}`,
        DATE_BOMB_REAL_CLOCK_COMMANDS: "date-bomb-clock-fixture",
      },
    );
    expect(run.exitCode).toBe(0);
    const [toolchain, test] = numbers(run.stdout);
    const real = realClock();
    expect(Math.abs((toolchain as number) - real)).toBeLessThan(10 * 60_000);
    expect(Math.abs((test as number) - (real + 7 * DAY))).toBeLessThan(
      10 * 60_000,
    );
  }, 60_000);

  const cargo = Bun.spawnSync(["sh", "-c", "command -v cargo"]).exitCode === 0;
  test.skipIf(!cargo)(
    "a Rust test builds on the real clock and runs on the moved one: green at +0, red at +7, never hung",
    () => {
      const due = String(realClock() + 5 * DAY);
      // Copied out, so cargo's lockfile and build are written to the scratch folder, not the tree.
      const crate = join(scratch, "rust");
      cpSync(join(ROOT, "scripts/date-bomb.fixtures/rust"), crate, {
        recursive: true,
      });
      const leg = (days: number) => {
        const out = join(scratch, `rust-${days}.json`);
        const run = runScript(
          [
            "run",
            "--days",
            String(days),
            "--label",
            "rust",
            "--limit",
            "4",
            "--out",
            out,
            "--",
            "cargo",
            "test",
            "--offline",
            "--manifest-path",
            join(crate, "Cargo.toml"),
          ],
          {
            DATE_BOMB_DUE_MS: due,
            CARGO_TARGET_DIR: join(crate, "target"),
          },
        );
        return {
          exitCode: run.exitCode,
          result: JSON.parse(readFileSync(out, "utf8")) as LegResult,
        };
      };
      expect(leg(0)).toMatchObject({ exitCode: 0, result: { exitCode: 0 } });
      const moved = leg(7);
      expect(moved.exitCode).not.toBe(0);
      expect(moved.result.hung).toBeUndefined();
    },
    600_000,
  );

  test("a leg past its time limit is stopped whole and reported as a hang", () => {
    const out = join(scratch, "hang.json");
    const run = runScript([
      "run",
      "--days",
      "7",
      "--label",
      "tests (shard 5 of 5)",
      "--limit",
      "0.05",
      "--out",
      out,
      "--",
      "sh",
      "-c",
      "sleep 6123 & wait",
    ]);
    // Stopped by its limit, not by timing it: the sleep never ends on its own, so a leg that was not
    // stopped would meet this test's own timeout, and `hung` below says the limit is what ended it.
    expect(run.exitCode).not.toBe(0);
    const result = JSON.parse(readFileSync(out, "utf8")) as LegResult;
    expect(result.hung?.minutes).toBe(0.05);
    expect(result.hung?.running).toContain("sleep 6123");
    expect(result.failures).toEqual([]);
    // Nothing it started is left running.
    const left = Bun.spawnSync(["pgrep", "-f", "sleep 6123"]);
    expect(left.stdout.toString().trim()).toBe("");
  }, 60_000);
});

describe.skipIf(!clockReady)("a time-of-day leg", () => {
  beforeAll(async () => {
    await buildLibrary();
  }, 120_000);

  const marks = (text: string) =>
    Object.fromEntries(
      [...text.matchAll(/^(first|second|child|start) (\d{13})$/gm)].map((m) => [
        m[1],
        Number(m[2]),
      ]),
    ) as Record<"first" | "second" | "child" | "start", number>;

  test("every test file starts at that moment, the first on the moved day and the next a day on, and its clock runs forward from there, in a process it spawns too", () => {
    // Two files, run as scripts/test-ci.ts runs the parallel lane in such a leg.
    const run = runScript([
      "run",
      "--days",
      "7",
      "--at",
      "23:58:30",
      "--",
      "bun",
      "test",
      laneSchedule({ DATE_BOMB_AT: "23:58:30" }).parallel,
      "./scripts/date-bomb.fixtures/time-of-day.fixture.ts",
      "./scripts/date-bomb.fixtures/one-second.fixture.ts",
    ]);
    expect(run.exitCode).toBe(0);
    const seen = marks(run.stdout);
    const moment =
      Math.floor(realClock() / DAY) * DAY +
      7 * DAY +
      (23 * 3600 + 58 * 60 + 30) * 1000;
    // Each file within a second of the moment, on its own day: whichever ran first on the moved
    // day, the other on the next, never back to the first's. Within a file, never put back either:
    // the second test starts after the first's 1.5 s, and the process it spawns reads that clock.
    // `|| 0`: the offset is written to the millisecond, so a file can read the moment less a fraction
    // of one, which rounds to -0, and toEqual tells -0 from 0.
    const days = [seen.first, seen.start].map(
      (at) => Math.round((at - moment) / DAY) || 0,
    );
    expect([...days].sort()).toEqual([0, 1]);
    expect(
      Math.abs(seen.first - moment - (days[0] as number) * DAY),
    ).toBeLessThan(1_200);
    expect(
      Math.abs(seen.start - moment - (days[1] as number) * DAY),
    ).toBeLessThan(1_200);
    expect(seen.second - seen.first).toBeGreaterThanOrEqual(1_400);
    expect(seen.second - seen.first).toBeLessThan(4_000);
    expect(Math.abs(seen.child - seen.second)).toBeLessThan(1_000);
  }, 60_000);

  test("what one file leaves behind is in the next file's past: the clock never goes back between files", () => {
    // As a database keeps an earlier file's rows: each file finds the times the earlier ones wrote
    // down behind its own clock (scripts/date-bomb.fixtures/never-back.ts).
    const ledger = join(scratch, "never-back.ledger");
    const out = join(scratch, "never-back.json");
    const run = runScript(
      [
        "run",
        "--days",
        "7",
        "--at",
        "23:59:59",
        "--out",
        out,
        "--",
        "bun",
        "test",
        laneSchedule({ DATE_BOMB_AT: "23:59:59" }).parallel,
        "./scripts/date-bomb.fixtures/never-back-a.fixture.ts",
        "./scripts/date-bomb.fixtures/never-back-b.fixture.ts",
        "./scripts/date-bomb.fixtures/never-back-c.fixture.ts",
      ],
      { DATE_BOMB_LEDGER: ledger },
    );
    expect(`${run.stdout}${run.stderr}`).not.toContain("(fail)");
    expect(run.exitCode).toBe(0);
    const written = readFileSync(ledger, "utf8")
      .split("\n")
      .filter(Boolean)
      .map(Number);
    expect(written).toHaveLength(3);
    // The leg says which days its files ran on: three days in a row, from the moved one.
    const result = JSON.parse(readFileSync(out, "utf8")) as LegResult;
    const first = Math.floor(realClock() / DAY) * DAY + 7 * DAY;
    expect(result.ran?.from.slice(0, 10)).toBe(
      new Date(first).toISOString().slice(0, 10),
    );
    expect(result.ran?.to.slice(0, 10)).toBe(
      new Date(first + 2 * DAY).toISOString().slice(0, 10),
    );
  }, 60_000);

  test("a test run that a test starts leaves that test's clock running forward", () => {
    const run = runScript([
      "run",
      "--days",
      "7",
      "--at",
      "23:58:30",
      "--",
      "bun",
      "test",
      "./scripts/date-bomb.fixtures/nested-run.fixture.ts",
    ]);
    expect(`${run.stdout}${run.stderr}`).not.toContain("(fail)");
    expect(run.exitCode).toBe(0);
  }, 60_000);

  test("a second copy of the preload in a file's global moves its clock no further: each file starts a day after the last", () => {
    const folder = join(scratch, "second-copy");
    mkdirSync(folder, { recursive: true });
    const copy = join(folder, "date-bomb-time-of-day.ts");
    cpSync(join(ROOT, "scripts/date-bomb-time-of-day.ts"), copy);
    const out = join(scratch, "second-copy.json");
    const run = runScript(
      [
        "run",
        "--days",
        "7",
        "--at",
        "23:58:30",
        "--out",
        out,
        "--",
        "bun",
        "test",
        laneSchedule({ DATE_BOMB_AT: "23:58:30" }).parallel,
        "./scripts/date-bomb.fixtures/second-copy.fixture.ts",
        "./scripts/date-bomb.fixtures/one-second.fixture.ts",
      ],
      { DATE_BOMB_SECOND_COPY: copy },
    );
    expect(`${run.stdout}${run.stderr}`).not.toContain("(fail)");
    expect(run.exitCode).toBe(0);
    // Two files, two days in a row from the moved one: not four.
    const result = JSON.parse(readFileSync(out, "utf8")) as LegResult;
    const first = Math.floor(realClock() / DAY) * DAY + 7 * DAY;
    expect(result.ran?.from.slice(0, 10)).toBe(
      new Date(first).toISOString().slice(0, 10),
    );
    expect(result.ran?.to.slice(0, 10)).toBe(
      new Date(first + DAY).toISOString().slice(0, 10),
    );
  }, 60_000);

  test.skipIf(Bun.spawnSync(["sh", "-c", "command -v cc"]).exitCode !== 0)(
    "threads that read the clock at once, while it is read from the time file on every call, never read the real one",
    () => {
      // libfaketime emptied the time file's name in a buffer every thread shares, on each read, so a
      // thread could read no file and take the real clock for an instant (scripts/date-bomb.ts,
      // patchLibfaketime): a token minted on one clock and checked on the other was refused.
      const program = join(scratch, "threads-clock");
      const built = Bun.spawnSync(
        [
          "cc",
          "-O1",
          "-pthread",
          "-o",
          program,
          join(ROOT, "scripts/date-bomb.fixtures/threads-clock.c"),
        ],
        { env: unmoved(), stderr: "pipe" },
      );
      expect(built.stderr.toString()).toBe("");
      expect(built.exitCode).toBe(0);
      const run = runScript([
        "run",
        "--days",
        "7",
        "--at",
        "12:00:00",
        "--",
        program,
      ]);
      expect(run.stderr).not.toContain("strayed");
      expect(run.exitCode).toBe(0);
    },
    60_000,
  );

  test("a test that reads the real clock and assumes a minute later is the same day: green at noon, red at 23:58:30 UTC", () => {
    const at = (time: string) =>
      runScript([
        "run",
        "--days",
        "7",
        "--at",
        time,
        "--",
        "bun",
        "test",
        "./scripts/date-bomb.fixtures/same-day-a-minute-later.fixture.ts",
      ]).exitCode;
    expect(at("12:00:00")).toBe(0);
    expect(at("23:58:30")).not.toBe(0);
  }, 60_000);

  test("a test that takes an hour ago for this month: green at noon, red at a month's start", () => {
    const out = join(scratch, "month-start.json");
    const at = (...moved: string[]) =>
      runScript([
        "run",
        ...moved,
        "--label",
        "month start",
        "--out",
        out,
        "--",
        "bun",
        "test",
        "./scripts/date-bomb.fixtures/an-hour-ago-this-month.fixture.ts",
      ]);
    expect(at("--days", "7", "--at", "12:00:00").exitCode).toBe(0);
    const moved = at("--days", MONTH_START);
    expect(moved.exitCode).not.toBe(0);
    const result = JSON.parse(readFileSync(out, "utf8")) as LegResult;
    expect(result.failures).toHaveLength(1);
    const first = new Date(monthStart(realClock()));
    expect(result.month).toBe(first.toISOString().slice(0, 10));
    expect(moved.stdout).toContain(
      `(+${result.days} days, in the first minutes of ${result.month} UTC)`,
    );
    expect((Math.floor(realClock() / DAY) + result.days) * DAY).toBe(
      Math.floor(first.getTime() / DAY) * DAY,
    );
  }, 60_000);

  test("two steps at a month's start that share a time file are on one clock", () => {
    const file = join(scratch, "month-start-time");
    const clock = () => {
      const run = runScript(
        [
          "run",
          "--days",
          MONTH_START,
          "--",
          "bun",
          "-e",
          "console.log('clock', Date.now())",
        ],
        { DATE_BOMB_TIME_FILE: file },
      );
      expect(run.exitCode).toBe(0);
      return Number(/clock (\d+)/.exec(run.stdout)?.[1]) - realClock();
    };
    // Each would otherwise start at 00:00:01 itself, and the second read earlier than the first.
    const first = clock();
    Bun.sleepSync(3_000);
    expect(Math.abs(clock() - first)).toBeLessThan(2_000);
  }, 60_000);

  test("the same failure on a file that ran more than 30 days on is named, as one that fails only later, and its leg stays green", () => {
    const out = join(scratch, "fails-later.json");
    const run = runScript([
      "run",
      "--days",
      "40",
      "--at",
      "23:58:30",
      "--out",
      out,
      "--",
      "bun",
      "test",
      "./scripts/date-bomb.fixtures/same-day-a-minute-later.fixture.ts",
    ]);
    expect(run.exitCode).toBe(0);
    const result = JSON.parse(readFileSync(out, "utf8")) as LegResult;
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]?.ranDays).toBe(40);
    expect(run.stdout).toContain("fails only later");
  }, 60_000);

  test("the suite runs one test process at a time there, so a second's wait beside other files' tests still reads as a second", () => {
    // As scripts/test-ci.ts runs a shard's parallel lane in such a leg. With a worker per file, the
    // short tests put the shared clock back under the wait, which then read as a few milliseconds.
    const schedule = laneSchedule({ DATE_BOMB_AT: "23:58:30" });
    expect(schedule.together).toBe(false);
    const run = runScript([
      "run",
      "--days",
      "7",
      "--at",
      "23:58:30",
      "--",
      "bun",
      "test",
      schedule.parallel,
      "./scripts/date-bomb.fixtures/one-second.fixture.ts",
      "./scripts/date-bomb.fixtures/short-tests.fixture.ts",
    ]);
    expect(`${run.stdout}${run.stderr}`).not.toContain("(fail)");
    expect(run.exitCode).toBe(0);
  }, 60_000);
});

describe("what a leg reports", () => {
  test("a child given a hand-written environment carries every variable that moves the leg's clock, and nothing outside a leg", () => {
    const realNow = realClock();
    const set = new Set<string>();
    for (const timeOfDay of [
      undefined,
      { at: "23:58:30", file: "/tmp/offset", preload: "/tmp/preload.ts" },
    ]) {
      const leg = clockEnv("/tmp/libfaketime.so.1", 7, realNow, {}, timeOfDay);
      for (const name of Object.keys(leg)) set.add(name);
      expect(movedClockEnv({ ...leg, HOME: "/home/runner" })).toEqual(leg);
    }
    expect([...set].sort()).toEqual([...CLOCK_VARIABLES].sort());
    expect(movedClockEnv({ LD_PRELOAD: "/other.so", HOME: "/x" })).toEqual({});
  });

  test("a time-of-day leg's clock only goes forward: each file starts at the moment, on the next day that has it ahead", () => {
    // 09:00 UTC on a real day; the leg 7 days on at 23:58:30. Files take seconds, one a whole day.
    const realStart = Date.UTC(2026, 11, 12, 9, 0, 0);
    let offset = startOffset(realStart, 7, "23:58:30");
    let elapsed = 0;
    const started: string[] = [];
    for (const takes of [4_000, 90_000, 25 * 3_600_000, 1_000]) {
      const realNow = realStart + elapsed;
      const next = nextMoment(realNow, offset, "23:58:30");
      // Never back: neither the offset nor the clock it gives.
      expect(next.offsetMs).toBeGreaterThanOrEqual(offset);
      expect(realNow + next.offsetMs).toBe(next.at);
      started.push(new Date(next.at).toISOString());
      offset = next.offsetMs;
      elapsed += takes;
    }
    expect(started).toEqual([
      "2026-12-19T23:58:30.000Z",
      "2026-12-20T23:58:30.000Z",
      "2026-12-21T23:58:30.000Z",
      // The file before ran past the 22nd's moment, so this one starts on the 23rd.
      "2026-12-23T23:58:30.000Z",
    ]);
    // The offset is written at one width, and read back to the millisecond.
    for (const ms of [-41_000, 0, offset, 30 * DAY + 123])
      expect(readOffset(formatOffset(ms))).toBe(ms);
    expect(formatOffset(-41_000).length).toBe(formatOffset(30 * DAY).length);
  });

  test("a process reading the time file on every clock call never finds it half-written", async () => {
    // As libfaketime reads it (FAKETIME_NO_CACHE), while the files of a leg write it over.
    const dir = mkdtempSync(join(scratch, "atomic-"));
    const file = join(dir, "time");
    writeOffset(file, 0);
    const reader = join(dir, "reader.ts");
    writeFileSync(
      reader,
      `import { existsSync, readFileSync, writeFileSync } from "node:fs";
const [file, ready, stop, ...written] = process.argv.slice(2);
let reads = 0;
const bad = new Set();
writeFileSync(ready, "");
while (!existsSync(stop)) {
  const text = readFileSync(file, "utf8");
  reads++;
  if (!written.includes(text)) bad.add(JSON.stringify(text));
}
console.log(JSON.stringify({ reads, bad: [...bad] }));
`,
    );
    const ready = join(dir, "ready");
    const stop = join(dir, "stop");
    // Two offsets that differ in every digit, so a file read half-written holds neither.
    const offsets = [111_111_111_111, 888_888_888_888];
    const child = Bun.spawn(
      ["bun", reader, file, ready, stop, ...[0, ...offsets].map(formatOffset)],
      { env: unmoved(), stdout: "pipe" },
    );
    while (!existsSync(ready)) await Bun.sleep(10);
    for (let i = 0; i < 4_000; i++) writeOffset(file, offsets[i % 2] as number);
    writeFileSync(stop, "");
    await child.exited;
    const seen = JSON.parse(await new Response(child.stdout).text()) as {
      reads: number;
      bad: string[];
    };
    expect(seen.reads).toBeGreaterThan(0);
    expect(seen.bad).toEqual([]);
  }, 30_000);

  test.skipIf(process.platform !== "linux")(
    "only a test run moves a time-of-day leg's clock: a script or server it starts only reads it",
    () => {
      // Bun 1.4 loads `bun:test` in every process, so a plain Bun child once took itself for a test
      // run and moved the clock under the test that started it.
      const dir = mkdtempSync(join(scratch, "who-moves-"));
      const file = join(dir, "time");
      const realNow = realClock();
      const before = startOffset(realNow, 7, "23:58:30");
      writeOffset(file, before);
      const env = {
        ...unmoved(),
        FAKETIME_TIMESTAMP_FILE: file,
        DATE_BOMB_AT: "23:58:30",
        DATE_BOMB_DAYS: "7",
        DATE_BOMB_REAL_NOW: String(realNow),
        DATE_BOMB_MONOTONIC: String(sharedMonotonic()),
      };
      const preload = join(ROOT, "scripts/date-bomb-time-of-day.ts");
      writeFileSync(join(dir, "server.ts"), "export {};\n");
      writeFileSync(
        join(dir, "a.test.ts"),
        'import { test } from "bun:test";\ntest("a", () => {});\n',
      );
      const plain = Bun.spawnSync(
        ["bun", "--preload", preload, "./server.ts"],
        { cwd: dir, env, stdout: "pipe", stderr: "pipe" },
      );
      expect(plain.exitCode).toBe(0);
      expect(readOffset(readFileSync(file, "utf8"))).toBe(before);
      expect(readStarts(file)).toEqual([]);
      // A test run does move it: on to the leg's moment, and writes down its start.
      const tests = Bun.spawnSync(
        ["bun", "test", "--preload", preload, "./a.test.ts"],
        { cwd: dir, env, stdout: "pipe", stderr: "pipe" },
      );
      expect(tests.exitCode).toBe(0);
      expect(readOffset(readFileSync(file, "utf8"))).toBeGreaterThan(before);
      expect(
        readStarts(file).map((start) => start.file.split("/").at(-1)),
      ).toEqual(["a.test.ts"]);
    },
  );

  test("a test that fails on a time-of-day leg is reported with the day its file ran on", () => {
    const realNow = Date.UTC(2026, 11, 12, 9, 0, 0);
    const failures = withStarts(
      [
        { name: "is said once a day", file: "app/tests/a.test.ts" },
        { name: "keeps its place", file: "app/tests/serial.test.ts" },
      ],
      [
        {
          file: "/repo/app/tests/a.test.ts",
          at: "2026-12-19T23:58:30.000Z",
        },
        {
          file: "/repo/app/tests/b.test.ts",
          at: "2026-12-20T23:58:30.000Z",
        },
        // Its retry, later.
        {
          file: "/repo/app/tests/a.test.ts",
          at: "2026-12-21T23:58:30.000Z",
        },
      ],
      realNow,
    );
    const leg: LegResult = {
      label: "tests (shard 1 of 10)",
      days: 7,
      exitCode: 1,
      at: "23:58:30",
      ran: {
        from: "2026-12-19T23:58:30.000Z",
        to: "2026-12-21T23:58:30.000Z",
      },
      failures,
    };
    expect(failureWhen(leg, failures[0] as Failure)).toBe(
      "+9 days at 23:58:30 UTC, 2026-12-21",
    );
    // A file whose start was not written down (a plain `bun test` moves the clock once).
    expect(failureWhen(leg, failures[1] as Failure)).toBe(
      "+7 days at 23:58:30 UTC or later, on a day from 2026-12-19 to 2026-12-21",
    );
    const action = planIssue(undefined, {
      id: 51,
      url: "https://github.com/CopilotKit/OpenBot/actions/runs/51",
      results: [leg],
      expected: 1,
    });
    if (action.kind !== "open") throw new Error("expected an open");
    expect(action.body).toContain(
      "| is said once a day | `app/tests/a.test.ts` | +9 days at 23:58:30 UTC, 2026-12-21 |",
    );
  });

  test("the library is patched only where its source is the one the patch was written for", () => {
    // A different source is refused whole, never half-patched (scripts/date-bomb.ts).
    expect(() =>
      patchLibfaketime(
        "#define DONT_FAKE_TIME(call) call\nint poll(void) { DONT_FAKE_TIME(ret = (*real_poll)(fds)); }\n",
      ),
    ).toThrow("not the 29");
    expect(() => patchLibfaketime("int main(void) { return 0; }\n")).toThrow(
      "no DONT_FAKE_TIME",
    );
  });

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

  test.skipIf(!existsSync("/proc/uptime"))(
    "a process started well after the leg reads the leg's real time, not one behind by its own late start",
    async () => {
      // The leg's start, as clockEnv hands it to every process under it.
      const leg = {
        // In a leg this process's own Date.now() is moved: the leg's real time is what it hands on.
        DATE_BOMB_REAL_NOW: String(realClock()),
        DATE_BOMB_MONOTONIC: String(sharedMonotonic()),
      };
      // A test process of a shard starts seconds or minutes into the leg.
      await Bun.sleep(1_500);
      const child = Bun.spawnSync(
        [
          "bun",
          "-e",
          `const { legRealNow } = await import(${JSON.stringify(join(ROOT, "scripts/date-bomb-time-of-day.ts"))}); console.log(JSON.stringify({ leg: legRealNow(), now: Date.now() }));`,
        ],
        { env: { ...unmoved(), ...leg }, stdout: "pipe" },
      );
      const seen = JSON.parse(child.stdout.toString()) as {
        leg: number;
        now: number;
      };
      // The child's clock is unmoved, so the leg's real time is its own. /proc/uptime counts in
      // hundredths of a second.
      expect(Math.abs(seen.leg - seen.now)).toBeLessThan(250);
    },
  );

  test("a proof meant to fail passes only on the exit it expects, never on a pass or a hang", () => {
    // cargo test's failure is 101, bun test's 1.
    expect(proofVerdict(101, { exitCode: 101 })).toBeUndefined();
    expect(proofVerdict(1, { exitCode: 1 })).toBeUndefined();
    expect(proofVerdict(101, { exitCode: 0 })).toContain("did not move");
    expect(proofVerdict(101, { exitCode: 139 })).toContain("139");
    // Stopped at its limit: hung, whatever its exit (a SIGTERM'd cargo can still say 101).
    expect(
      proofVerdict(101, {
        exitCode: 101,
        hung: { minutes: 5, running: ["rustc"] },
      }),
    ).toContain("hung");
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

  test("a container is handed what moves its clock on either kind of leg, a time of day's file included", () => {
    const names = runScript(["env-names"]).stdout.trim().split("\n");
    for (const name of [
      "LD_PRELOAD",
      "FAKETIME",
      "FAKETIME_DONT_FAKE_MONOTONIC",
      "FAKETIME_DISABLE_SHM",
      "FAKETIME_TIMESTAMP_FILE",
      "FAKETIME_NO_CACHE",
    ])
      expect(names).toContain(name);
  });

  test("a month's start is the next first of a month at least a week away, a second past midnight UTC", () => {
    const from = (now: string) =>
      new Date(monthStart(Date.parse(now))).toISOString();
    expect(from("2026-12-02T04:30:00Z")).toBe("2027-01-01T00:00:01.000Z");
    expect(from("2026-12-24T04:30:00Z")).toBe("2027-01-01T00:00:01.000Z");
    expect(from("2026-12-25T04:30:00Z")).toBe("2027-02-01T00:00:01.000Z");
    expect(from("2028-02-10T04:30:00Z")).toBe("2028-03-01T00:00:01.000Z");
  });

  test("the browser legs prepare and run the real-browser lists as CI's app-browser job does", () => {
    type Job = {
      env?: Record<string, string>;
      steps?: { run?: string }[];
    };
    const job = (file: string, name: string) =>
      (
        Bun.YAML.parse(readFileSync(join(ROOT, file), "utf8")) as {
          jobs: Record<string, Job>;
        }
      ).jobs[name] as Job;
    const ci = job(".github/workflows/ci.yml", "app-browser");
    const bomb = job(".github/workflows/date-bomb.yml", "browser");
    const runs = (j: Job) => (j.steps ?? []).map((s) => s.run?.trim() ?? "");
    // Every `bun run` CI does before the list (the app config, the app's build for the print page).
    const prepared = runs(ci).filter((run) => /^bun run [^\n]+$/.test(run));
    expect(prepared.length).toBeGreaterThan(0);
    for (const run of prepared) expect(runs(bomb)).toContain(run);
    // The list's bun test runs under the same limits.
    const flags = (j: Job) =>
      [
        ...(runs(j)
          .find((run) => run.includes("bun test --parallel"))
          ?.match(/--[\w-]+(=\S+)?/g) ?? []),
      ].filter((flag) => !flag.startsWith("--volume"));
    const bombFlags = flags(bomb);
    for (const flag of flags(ci).filter((f) =>
      /^--(max-concurrency|timeout|retry)\b/.test(f),
    ))
      expect(bombFlags).toContain(flag);
    expect(bomb.env?.TEST_TIMEOUT_MS).toBe(ci.env?.TEST_TIMEOUT_MS);
    // CI's own value on a pull request from this repository: the last of its expression's choices.
    expect(bomb.env?.TEST_CONCURRENCY).toBe(
      ci.env?.TEST_CONCURRENCY?.match(/'(\d+)' \}\}$/)?.[1],
    );
  });

  test("the issue expects one result from every leg the workflow runs, the times of day included", () => {
    const workflow = Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/workflows/date-bomb.yml"), "utf8"),
    ) as {
      jobs: Record<
        string,
        {
          strategy?: { matrix: Record<string, unknown[]> };
          steps?: { run?: string; with?: { expect?: string } }[];
        }
      >;
    };
    // A job's legs, each with as many results as its steps write (`--out`).
    const legs = Object.values(workflow.jobs)
      .map(
        (job) =>
          Object.values(job.strategy?.matrix ?? {}).reduce(
            (product: number, values) => product * values.length,
            1,
          ) * (job.steps ?? []).filter((s) => s.run?.includes("--out ")).length,
      )
      .reduce((a, b) => a + b, 0);
    const expected = workflow.jobs.issue?.steps?.find((s) => s.with?.expect)
      ?.with?.expect;
    expect(Number(expected)).toBe(legs);
    const whens = workflow.jobs.tests?.strategy?.matrix.when as {
      at: string;
    }[];
    expect(whens.map((when) => when.at)).toEqual([
      "",
      "",
      "",
      "23:58:30",
      "23:59:59",
      "00:00:01",
    ]);
  });

  type Job = {
    strategy?: { matrix?: Record<string, unknown[]> };
    steps?: { run?: string }[];
  };
  const jobsOf = (workflow: string) =>
    (
      Bun.YAML.parse(
        readFileSync(join(ROOT, ".github/workflows", workflow), "utf8"),
      ) as { jobs: Record<string, Job> }
    ).jobs;
  /** A job's commands: each line of its `run` steps, one continued with `\` read as one. */
  const commandsOf = (job: Job | undefined) =>
    (job?.steps ?? []).flatMap((step) =>
      (step.run ?? "")
        .replace(/\s*\\\n\s*/g, " ")
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith("#")),
    );
  /** A command that runs tests, in any of the runners this repository uses. */
  const RUNS_TESTS =
    /\bbun (--\S+ )*test\b|\bbun (run )?scripts\/(test-ci|ci-run-tests)\.ts|\bbun run (--\S+ )*test\b|\bnpm (--\S+ \S+ )?(run (--\S+ \S+ )?)?test\b|\bnode (\S+ )*--test\b|\bpytest\b|\bvitest\b|\bplaywright test\b|\b(cargo|go) test\b/;

  /**
   * Every job of ci.yml that runs tests, and where the Date bomb runs the same ones: in one of its
   * jobs, by the command that holds `runs`; or in the suite, whose files include the job's `files`.
   */
  const COVERED: Record<
    string,
    { in: string; runs: string } | { files: string[] } | { why: string }
  > = {
    test: { in: "tests", runs: "bun run test:ci" },
    "app-browser": { in: "browser", runs: discoveryLine(EVERY_APP_LIST) },
    "app-browser-webkit": {
      in: "browser",
      runs: discoveryLine(EVERY_APP_LIST),
    },
    "app-browser-soak": { in: "browser", runs: discoveryLine(EVERY_APP_LIST) },
    "app-browser-desktop": {
      in: "others",
      runs: discoveryLine("app-browser-desktop"),
    },
    mobile: { in: "others", runs: "npm run --prefix mobile test:packages" },
    "langgraph-ts": { in: "others", runs: "-- npm test" },
    "python-harness": { in: "others", runs: "scripts/date-bomb-harnesses.sh" },
    api: {
      files: ["api/asyncapi-diff.test.ts", "api/openapi-paths-listed.test.ts"],
    },
    startup: { files: ["app/tests/build-cache.test.ts"] },
    "python-harness-compose": { files: ["tests/compose.test.ts"] },
    "changed-tests": {
      why: "the tests a pull request changed, each of them in one of the lists above",
    },
  };

  test("every test list ci.yml runs is run here: a job there that runs tests no leg runs fails this", () => {
    // Found on 1 January 2027: the browser legs named one of ci.yml's four browser lists, and
    // nothing said the others were left out.
    const testing = Object.entries(jobsOf("ci.yml"))
      .filter(([, job]) => commandsOf(job).some((c) => RUNS_TESTS.test(c)))
      .map(([id]) => id);
    expect(testing.sort()).toEqual(Object.keys(COVERED).sort());
    const bomb = jobsOf("date-bomb.yml");
    const suite = new Set(discoverTestFiles(ROOT, suiteIgnores(ROOT)));
    for (const [id, by] of Object.entries(COVERED)) {
      if ("in" in by)
        expect({
          id,
          run: commandsOf(bomb[by.in]).some((c) => c.includes(by.runs)),
        }).toEqual({ id, run: true });
      if ("files" in by) {
        const named = commandsOf(jobsOf("ci.yml")[id])
          .filter((c) => RUNS_TESTS.test(c))
          .flatMap((c) => c.match(/\S+\.test\.tsx?\b/g) ?? []);
        expect({ id, named }).toEqual({ id, named: by.files });
        for (const file of by.files)
          expect({ file, inSuite: suite.has(file) }).toEqual({
            file,
            inSuite: true,
          });
      }
    }
  });

  test("the browser legs run every file of every browser list, each once, at every offset the suite runs at", () => {
    const { browser, others, tests } = jobsOf("date-bomb.yml");
    const every = everyAppFileAt(ROOT);
    expect(new Set(every).size).toBe(every.length);
    expect(
      [...every, ...browserFilesAt("app-browser-desktop", ROOT)].sort(),
    ).toEqual(BROWSER_JOBS.flatMap((job) => browserFilesAt(job, ROOT)).sort());
    for (const file of every) expect(existsSync(join(ROOT, file))).toBe(true);
    // `--shard=i/n` holds every file once when every i from 1 to n runs.
    const shards = browser?.strategy?.matrix?.shard as number[];
    expect(shards).toEqual(shards.map((_, index) => index + 1));
    expect(
      commandsOf(browser).some((c) =>
        c.includes(`--shard="$SHARD/${shards.length}"`),
      ),
    ).toBe(true);
    const offsets = (
      (tests?.strategy?.matrix?.when ?? []) as {
        days: number | string;
        at: string;
      }[]
    )
      .filter((when) => !when.at)
      .map((when) => when.days);
    expect(offsets).toEqual([7, 30, MONTH_START]);
    expect(browser?.strategy?.matrix?.days).toEqual(offsets);
    expect(others?.strategy?.matrix?.days).toEqual(offsets);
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

  test("a test that fails only at a time of day says when", () => {
    const action = planIssue(
      undefined,
      night(41, [
        { ...leg(7, ["is said once a day"]), at: "23:58:30" },
        leg(30, ["is said once a day"]),
        leg(7, ["is said once a day"]),
      ]),
    );
    if (action.kind !== "open") throw new Error("expected an open");
    expect(action.body).toContain(
      "| is said once a day | `app/tests/time-text.test.ts` | +7 days, +7 days at 23:58:30 UTC, +30 days |",
    );
  });

  test("a failure on a file that ran more than 30 days on fails only later: named with its date, and the night stays green", () => {
    // As the 00:00:01 leg of a long suite: the file ran on its 864th day, the other on its 30th.
    const ofDay = (name: string, ranDays: number, ranAt: string) => ({
      name,
      file: "app/tests/connection.test.ts",
      ranDays,
      ranAt,
    });
    const timeOfDay = (failures: Failure[]): LegResult => ({
      ...leg(7, ["x"]),
      at: "00:00:01",
      failures,
    });
    const first = planIssue(undefined, night(60, [leg(7, ["a"])]));
    if (first.kind !== "open") throw new Error("expected an open");
    const later = timeOfDay([
      ofDay(
        "the next run is on the new connection",
        864,
        "2029-04-24T00:00:01.000Z",
      ),
    ]);
    const action = planIssue(
      asIssue(5, first.body),
      night(61, [leg(30), later]),
    );
    expect(action).toMatchObject({ kind: "update", number: 5 });
    if (action.kind !== "update") return;
    expect(action.body).toContain("**Last night: green,**");
    expect(readState(action.body)).toMatchObject({ green: 1, failing: [] });
    expect(action.body).toContain("**Fails only later.**");
    expect(action.body).toContain(
      "- the next run is on the new connection (`app/tests/connection.test.ts`): +864 days at 00:00:01 UTC, 2029-04-24",
    );
    expect(action.body).not.toContain("| Test | File |");
    // Within the 30 days, red as ever.
    const near = planIssue(
      asIssue(5, action.body),
      night(62, [
        timeOfDay([
          ofDay("says it is due today", 30, "2027-01-11T00:00:01.000Z"),
        ]),
      ]),
    );
    expect(near).toMatchObject({ kind: "update" });
    if (near.kind !== "update") return;
    expect(near.body).toContain("**Last night: red,**");
    expect(near.body).toContain(
      "| says it is due today | `app/tests/connection.test.ts` | +30 days at 00:00:01 UTC, 2027-01-11 |",
    );
    expect(near.body).not.toContain("**Fails only later.**");
  });

  test("a leg that hung is named as a tooling hang, not a date bomb, and the night is not green", () => {
    const hung: LegResult = {
      label: "tests (shard 5 of 5)",
      days: 7,
      exitCode: 124,
      failures: [],
      reason: "hung",
      hung: {
        minutes: 20,
        running: ["cargo test --offline", "rustc --crate-name x"],
      },
    };
    const action = planIssue(undefined, night(31, [leg(30), hung]));
    expect(action.kind).toBe("open");
    if (action.kind !== "open") return;
    expect(action.body).toContain("**Tooling hangs, not date bombs.**");
    expect(action.body).toContain(
      "- tests (shard 5 of 5) at +7 days, stopped after 20 minute(s)",
    );
    expect(action.body).toContain("`cargo test --offline`");
    // Not a failing test, and not listed again as a leg without a result.
    expect(action.body).not.toContain("| Test | File |");
    expect(action.body).not.toContain("did not finish with a result");
    expect(action.body).toContain("**Last night: red,**");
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
