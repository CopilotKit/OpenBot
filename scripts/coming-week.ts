/**
 * A CALENDAR FOR A CHECK THAT NEEDS A DAY OF THE WEEK, BUILT FROM TODAY AND NEVER A FIXED DATE.
 *
 * A fixed date in a test is a time bomb (thoughtbot, "Test Time Bombs"; Mark Seemann, "Waiting to
 * happen", 11 Jan 2021): it passes until the real calendar walks past it. The real clock is a bomb of
 * its own kind: a fixture laid out "this week" or "yesterday" from the moment it runs is right on a
 * Thursday afternoon and wrong on a Monday morning or just after midnight. So a check sets the day it
 * needs relative to now, on a weekday and at a time it chooses: `comingWeek(now).at(zone, THURSDAY,
 * "15:00")` is the same weekday and wall-clock time whatever day it runs.
 *
 * `comingWeek()` is the week of the first Monday at least two days from now (UTC). Times are wall
 * clock in a named zone (`wallClock`), never a fixed UTC offset: the week moves through the year, and
 * "08:00 in Los Angeles" is 16:00 UTC in December and 15:00 in June.
 */

const DAY_MS = 86_400_000;

/** The days of the coming week, as offsets from its Monday: `week.at(zone, TUESDAY, "08:00")`. */
export const SUNDAY_BEFORE = -1;
export const MONDAY = 0;
export const TUESDAY = 1;
export const WEDNESDAY = 2;
export const THURSDAY = 3;
export const FRIDAY = 4;
export const SATURDAY = 5;

const clocks = new Map<string, Intl.DateTimeFormat>();

/** How far `zone`'s clock is ahead of UTC at `at`, in milliseconds. */
export function offsetMs(zone: string, at: number): number {
  let clock = clocks.get(zone);
  if (!clock) {
    clock = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    clocks.set(zone, clock);
  }
  const parts = clock.formatToParts(new Date(at));
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value);
  const wall = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour"),
    get("minute"),
    get("second"),
  );
  return wall - Math.floor(at / 1000) * 1000;
}

/**
 * The instant it is `time` ("HH:MM") on `day` ("YYYY-MM-DD") on a clock in `zone`. Read twice, so a
 * day whose clocks change still lands on the time. Not for a time a clock change skips.
 */
export function wallClock(zone: string, day: string, time: string): Date {
  const [year, month, date] = day.split("-").map(Number) as [
    number,
    number,
    number,
  ];
  const [hours, minutes] = time.split(":").map(Number) as [number, number];
  const wall = Date.UTC(year, month - 1, date, hours, minutes);
  const first = wall - offsetMs(zone, wall);
  return new Date(wall - offsetMs(zone, first));
}

/** The day `days` after `day`, both "YYYY-MM-DD". */
export function dayAfter(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

export type ComingWeek = {
  /** Its Monday, "YYYY-MM-DD". */
  monday: string;
  /** The date `offset` days from its Monday (`MONDAY`, `TUESDAY`, ... or any number). */
  day: (offset: number) => string;
  /** `time` on that day on a clock in `zone`. */
  at: (zone: string, offset: number, time: string) => Date;
};

/**
 * The week of the first Monday at least two days after `now` (UTC). With `steadyIn`, the first such
 * week none of those zones' clocks change in, from the week before it to the week after: for a check
 * that counts hours across days.
 */
export function comingWeek(
  now: Date,
  options: { steadyIn?: readonly string[] } = {},
): ComingWeek {
  let monday = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 2),
  );
  while (monday.getUTCDay() !== 1) monday = new Date(monday.getTime() + DAY_MS);
  const changes = (first: string) =>
    (options.steadyIn ?? []).some(
      (zone) =>
        offsetMs(
          zone,
          wallClock(zone, dayAfter(first, -8), "12:00").getTime(),
        ) !==
        offsetMs(zone, wallClock(zone, dayAfter(first, 15), "12:00").getTime()),
    );
  for (
    let weeks = 0;
    weeks < 8 && changes(monday.toISOString().slice(0, 10));
    weeks += 1
  )
    monday = new Date(monday.getTime() + 7 * DAY_MS);
  const first = monday.toISOString().slice(0, 10);
  const day = (offset: number) => dayAfter(first, offset);
  return {
    monday: first,
    day,
    at: (zone, offset, time) => wallClock(zone, day(offset), time),
  };
}
