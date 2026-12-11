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
import { writeFileSync } from "node:fs";

const DAY = 86_400_000;

/** The real time, from a leg's start and the monotonic clock, which no leg moves. */
export function legRealNow(
  env: Record<string, string | undefined> = process.env,
): number | undefined {
  const realNow = Number(env.DATE_BOMB_REAL_NOW);
  const monotonic = env.DATE_BOMB_MONOTONIC;
  if (!Number.isFinite(realNow) || !monotonic) return undefined;
  return (
    realNow + Number((process.hrtime.bigint() - BigInt(monotonic)) / 1_000_000n)
  );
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
