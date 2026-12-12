/**
 * The Date bomb's time-of-day legs (scripts/date-bomb.ts, `run --at`): loaded into every Bun process
 * of such a leg (BUN_OPTIONS --preload), it puts the clock back at the same moment before each test,
 * DATE_BOMB_AT (UTC) on the leg's moved day, by writing libfaketime's offset to its timestamp file
 * (FAKETIME_TIMESTAMP_FILE, read on every clock call: FAKETIME_NO_CACHE). So every test, in every
 * file, starts a minute and a half before midnight, say.
 *
 * Why each test: a test that takes its start from the real clock and steps a day-bucketed clock by a
 * minute passes all day except for the minute before midnight UTC (one went red at 00:01 UTC on 11
 * Dec 2026). A whole run moved by days keeps the time of day it ran at, and a run that
 * starts just before midnight reaches only its first few tests there. Pinned per test, every test
 * meets the boundary.
 *
 * Outside a test run, or outside such a leg, it does nothing.
 */
import { readFileSync, writeFileSync } from "node:fs";

const DAY = 86_400_000;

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

/**
 * libfaketime's offset, in whole seconds, that puts the clock at `at` (HH:MM:SS, UTC) on the day
 * `days` after the real one.
 */
export function timeOfDayOffset(
  realNow: number,
  days: number,
  at: string,
): string {
  const [hours, minutes, seconds] = at.split(":").map(Number) as [
    number,
    number,
    number,
  ];
  const target =
    Math.floor(realNow / DAY) * DAY +
    days * DAY +
    ((hours * 60 + minutes) * 60 + seconds) * 1000;
  const offset = Math.round((target - realNow) / 1000);
  return `${offset >= 0 ? "+" : ""}${offset}`;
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

const file = process.env.FAKETIME_TIMESTAMP_FILE;
const at = process.env.DATE_BOMB_AT;
const days = Number(process.env.DATE_BOMB_DAYS);
if (file && at && Number.isFinite(days)) {
  try {
    const { beforeEach } = await import("bun:test");
    beforeEach(() => {
      const realNow = legRealNow();
      if (realNow !== undefined) {
        writeFileSync(file, `${timeOfDayOffset(realNow, days, at)}\n`);
      }
    });
  } catch {
    // Not a test run: a script or a server the tests started. Its clock reads the same file.
  }
}
