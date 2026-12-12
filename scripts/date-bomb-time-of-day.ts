/**
 * The Date bomb's time-of-day legs (scripts/date-bomb.ts, `run --at`): loaded into every Bun process
 * of such a leg (BUN_OPTIONS --preload), it moves the clock FORWARD to the next DATE_BOMB_AT (UTC)
 * before each test file, by writing libfaketime's offset to its timestamp file
 * (FAKETIME_TIMESTAMP_FILE, read on every clock call: FAKETIME_NO_CACHE). So every file starts a
 * minute and a half before midnight, say, and its clock runs forward from there; the first on the
 * leg's moved day, each one after it on the next day that has that moment ahead of the clock.
 *
 * Why: a test that takes its start from the real clock and steps a day-bucketed clock by a minute
 * passes all day except for the minute before midnight UTC (one went red at 00:01 UTC on 11 Dec
 * 2026). A whole run moved by days keeps the time of day it ran at, and a run that starts just
 * before midnight reaches only its first few files there.
 *
 * Why the clock never goes back, between files either: what one file leaves behind outlives it. The
 * database keeps every row an earlier file wrote, and PostgreSQL reads this same clock. Put back to
 * the same moment before each file, earlier files' rows were newer than "now" (a test that takes the
 * newest five rows found seven), sign-ins an earlier file made were not yet valid or already ended,
 * and schedules worked out from earlier rows were off (12 Dec 2026). Put back before each
 * test, it went back under what the file itself had made: a TLS certificate issued a second earlier
 * was "not yet valid" (run 48947279459). A real clock does not go back, so this one never does: each
 * file starts at the next moment at or after the clock's own reading, a day or so after the last.
 * The date a file ran at is then its own, so each file's start is written down (startsFile) and a
 * failing test is reported with it. For the same reason one test process at a time runs on the leg's
 * clock (laneSchedule), and a test run started by a test leaves the clock to the outer run
 * (underAnotherTestRun).
 *
 * Outside a test run, or outside such a leg, it does nothing.
 */
import {
  appendFileSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";

const DAY = 86_400_000;

/**
 * How far before the leg's moment the clock starts, before any test file has run: what runs before
 * the first file (a database started in an earlier step, its migrations, the runner itself) runs
 * just before it, and the first file then moves forward to the leg's moment on the leg's own day.
 */
export const LEAD_MS = 60_000;

/**
 * Milliseconds on a clock that every process on the machine shares and no leg moves: the kernel's
 * uptime (/proc/uptime, Linux; a container reads its host's). libfaketime fakes the clock calls,
 * not this file. Not Bun's process.hrtime: that counts from each process's own start, so a time
 * read in one process meant nothing in its children, and each test process of a leg put its
 * clock off by however long after the leg it started (the detector's own time-of-day tests failed
 * by about 30 s in every leg, run 48932816638). Undefined where there is no such file.
 */
export function sharedMonotonic(): number | undefined {
  try {
    const seconds = Number(readFileSync("/proc/uptime", "utf8").split(" ")[0]);
    return Number.isFinite(seconds) ? Math.round(seconds * 1000) : undefined;
  } catch {
    return undefined;
  }
}

/** The real time, from a leg's start and the shared monotonic clock, which no leg moves. */
export function legRealNow(
  env: Record<string, string | undefined> = process.env,
): number | undefined {
  const realNow = Number(env.DATE_BOMB_REAL_NOW);
  const start = Number(env.DATE_BOMB_MONOTONIC);
  const now = sharedMonotonic();
  if (
    !Number.isFinite(realNow) ||
    !env.DATE_BOMB_MONOTONIC ||
    !Number.isFinite(start) ||
    now === undefined
  )
    return undefined;
  return realNow + (now - start);
}

/** Milliseconds into a UTC day at `at` (HH:MM:SS). */
function dayMs(at: string): number {
  const [hours, minutes, seconds] = at.split(":").map(Number) as [
    number,
    number,
    number,
  ];
  return ((hours * 60 + minutes) * 60 + seconds) * 1000;
}

/** The leg's moment: `at` (HH:MM:SS, UTC) on the day `days` after the real one. */
export function legMoment(realNow: number, days: number, at: string): number {
  return Math.floor(realNow / DAY) * DAY + days * DAY + dayMs(at);
}

/** libfaketime's offset as its file holds it: seconds, to the millisecond, at a fixed width. */
export function formatOffset(ms: number): string {
  const [whole, fraction] = (Math.abs(ms) / 1000).toFixed(3).split(".") as [
    string,
    string,
  ];
  return `${ms < 0 ? "-" : "+"}${whole.padStart(12, "0")}.${fraction}\n`;
}

/** The offset, in milliseconds, a time file holds; undefined when it holds none. */
export function readOffset(text: string): number | undefined {
  const found = /^\s*([+-]\d+(?:\.\d+)?)\s*$/.exec(text);
  return found ? Math.round(Number(found[1]) * 1000) : undefined;
}

/**
 * Puts an offset in a time file whole: written to a file beside it, then renamed over it. Every
 * process of the leg reads the file on each clock call, and Linux does not keep a read of a regular
 * file from seeing a write to it half done, so a file written over in place was read half-written
 * (a test's own clock jumped in the middle of a timeout check at 23:59:59, 12 Dec 2026). A rename is
 * atomic: a reader opens the old file or the new one. A container that reads the file mounts the
 * folder that holds it, not the file, or it would keep reading the file the rename replaced.
 */
export function writeOffset(file: string, ms: number): void {
  const next = `${file}.next-${process.pid}`;
  writeFileSync(next, formatOffset(ms));
  renameSync(next, file);
}

/** A Linux process's command line, from /proc; undefined where unreadable. */
function commandLine(pid: number | "self"): string[] | undefined {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, "utf8")
      .split("\0")
      .filter(Boolean);
  } catch {
    return undefined;
  }
}

/**
 * The offset that starts a leg, before any test file: the leg's moment, less LEAD_MS. The first
 * file then moves the clock on to the moment itself (nextMoment).
 */
export function startOffset(realNow: number, days: number, at: string): number {
  return legMoment(realNow, days, at) - LEAD_MS - realNow;
}

/**
 * The offset that puts a clock reading `realNow + offsetMs` at the next `at` (UTC) at or after that
 * reading, and the moment it puts it at. Never less than `offsetMs`: the clock never goes back.
 */
export function nextMoment(
  realNow: number,
  offsetMs: number,
  at: string,
): { offsetMs: number; at: number } {
  const moved = realNow + offsetMs;
  let target = Math.floor((moved - dayMs(at)) / DAY) * DAY + dayMs(at);
  if (target < moved) target += DAY;
  return { offsetMs: offsetMs + (target - moved), at: target };
}

/** Where a leg writes down when each test file started: beside its time file, a line each. */
export function startsFile(timeFile: string): string {
  return `${timeFile}.starts`;
}

/** One test file's start on a time-of-day leg: the file, and the moved time it started at. */
export type FileStart = { file: string; at: string };

/** The starts a leg wrote down, oldest first. */
export function readStarts(timeFile: string): FileStart[] {
  try {
    return readFileSync(startsFile(timeFile), "utf8")
      .split("\n")
      .filter(Boolean)
      .flatMap((line) => {
        try {
          return [JSON.parse(line) as FileStart];
        } catch {
          return [];
        }
      });
  } catch {
    return [];
  }
}

/** The variables a Date bomb leg moves the clock with (scripts/date-bomb.ts, clockEnv). */
export const CLOCK_VARIABLES = [
  "LD_PRELOAD",
  "FAKETIME",
  "FAKETIME_TIMESTAMP_FILE",
  "FAKETIME_NO_CACHE",
  "FAKETIME_DONT_FAKE_MONOTONIC",
  "FAKETIME_DONT_RESET",
  "FAKETIME_DISABLE_SHM",
  "NO_FAKE_STAT",
  "BUN_OPTIONS",
  "DATE_BOMB_AT",
  "DATE_BOMB_REAL_NOW",
  "DATE_BOMB_MONOTONIC",
  "DATE_BOMB_DAYS",
] as const;

/**
 * A leg's moved clock, for a test that starts a child with an environment it writes out itself
 * (`env: { PATH, ... }`) rather than spreading process.env: spread into it, the child reads the
 * same moved date as the test. Without it the child is on the real clock while the test is days
 * ahead, and a deadline the test sets from its own clock is days off in the child (a token's reset
 * waited for 30 days, a slot idle for six hours read as not yet idle; run 48934694308). Empty
 * outside a leg.
 */
export function movedClockEnv(
  env: Record<string, string | undefined> = process.env,
): Record<string, string> {
  if (!env.DATE_BOMB_DAYS) return {};
  return Object.fromEntries(
    CLOCK_VARIABLES.flatMap((name) => {
      const value = env[name];
      return value === undefined ? [] : [[name, value]];
    }),
  );
}

/** Whether a command line is a Bun process that runs test files: `bun test`, or a test worker. */
export function runsTestFiles(argv: string[]): boolean {
  return argv[1] === "test" || argv.includes("--test-worker");
}

/** A Linux process's command line, parent and environment, from /proc. Undefined where unreadable. */
function processInfo(
  pid: number,
): { argv: string[]; parent: number; env: string[] } | undefined {
  try {
    const argv = commandLine(pid);
    if (!argv) return undefined;
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    // pid (comm) state ppid ...: the name can hold spaces and parentheses, so read after the last ")".
    const parent = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
    const env = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0");
    return { argv, parent, env };
  } catch {
    return undefined;
  }
}

/**
 * Whether a test process above this one already runs on the same clock file: a test that starts a
 * `bun test` of its own (a runner's own tests do). Only the outermost test process puts the clock
 * back, or the inner one would move it back under the outer one's running test.
 */
function underAnotherTestRun(file: string): boolean {
  let pid = process.ppid;
  for (let depth = 0; pid > 1 && depth < 64; depth++) {
    const info = processInfo(pid);
    if (!info) return false;
    if (
      runsTestFiles(info.argv) &&
      info.env.includes(`FAKETIME_TIMESTAMP_FILE=${file}`)
    )
      return true;
    pid = info.parent;
  }
  return false;
}

/** The test file this global's clock was moved for, by whichever copy of this module loaded first. */
const MOVED_FOR = Symbol.for("openbot.date-bomb.moved-for");
const file = process.env.FAKETIME_TIMESTAMP_FILE;
const at = process.env.DATE_BOMB_AT;
const days = Number(process.env.DATE_BOMB_DAYS);
if (file && at && Number.isFinite(days)) {
  // A test run by its own command line. Not by whether `bun:test` loads: it loads in every Bun
  // process (Bun 1.4), so a script or a server a test started took itself for a test run, and only
  // underAnotherTestRun kept it from moving the clock under the running test. Nor by process.argv:
  // in a test run it names the test file, not `test`. Anything else (a script, a server the tests
  // started) only reads the clock.
  const testRun = runsTestFiles(commandLine("self") ?? []);
  // Run before each test file's own code where each file loads in a fresh global (--parallel, which
  // scripts/test-ci-lanes.ts gives such a leg's parallel lane, or --isolate); once per run otherwise.
  const realNow = legRealNow();
  // Once per file, however many copies of this module load into its global: a suite that imports
  // its helpers (movedClockEnv) from a copy of its own, beside the leg's preload of another, loaded
  // it twice, and each file moved the clock on two days rather than one (12 Dec 2026).
  const global = globalThis as Record<symbol, unknown>;
  const once = global[MOVED_FOR] !== Bun.main;
  global[MOVED_FOR] = Bun.main;
  if (once && testRun && realNow !== undefined && !underAnotherTestRun(file)) {
    let current: number | undefined;
    try {
      current = readOffset(readFileSync(file, "utf8"));
    } catch {
      // No file yet: the leg starts it (scripts/date-bomb.ts), so this is a run outside one.
    }
    const next = nextMoment(
      realNow,
      current ?? startOffset(realNow, days, at),
      at,
    );
    writeOffset(file, next.offsetMs);
    // Bun.main is the test file a fresh global loads (each file of --parallel); else the first.
    appendFileSync(
      startsFile(file),
      `${JSON.stringify({ file: Bun.main, at: new Date(next.at).toISOString() } satisfies FileStart)}\n`,
    );
  }
}
