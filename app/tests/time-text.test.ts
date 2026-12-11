import {
  describe,
  expect,
  setDefaultTimeout,
  setSystemTime,
  test,
} from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { sayClock, sayMoment, sayNext } from "@openbot/shared/scheduled-time";
import {
  dateTimeFormat,
  formatDate,
  formatDateTime,
  formatTime,
} from "@openbot/shared/time-text";
import { relativeTime } from "@/lib/relative-time";
import { dayAndTime, shortWhen, timeOfDay } from "../../mobile/src/when";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/*
 * A TIME NEVER BREAKS ACROSS LINES. On a phone the Chief of Staff's screens wrapped "10:23 AM" into
 * "10:23" over "AM", because every browser writes the space before AM as an ordinary, breakable one
 * (Unicode's locale data means it to hold; Chrome, Safari and Firefox swap it back for old sites).
 * Every time and date the app writes comes from @openbot/shared/time-text, which keeps the time
 * whole and the date whole, and leaves a break only between a date and its time.
 *
 * Here: what it writes, in real locales, and that no screen formats a time any other way.
 * schedule-clock-layout.test.tsx measures the Proactivity screens in a real browser.
 */

/** Any space a line may break at: every whitespace but the no-break ones. */
const BREAKABLE = /[^\S   ]/u;

/** A clock time, and the space before its AM or PM. */
const TIME = /\d{1,2}:\d{2}(?:(\s)[AP]M)?/u;
/** The one break allowed: between a day or a date and the time after it. */
const BEFORE_TIME = new RegExp(`${BREAKABLE.source}(?=\\d{1,2}:\\d{2})`, "gu");

const LOCALES = ["en-US", "en-GB", "de", "ja", "fr", "ko"] as const;
const AT = new Date(Date.UTC(2026, 11, 10, 22, 23, 45));
const ZONE = { timeZone: "UTC" } as const;

describe("a time or a date is written whole", () => {
  test("the browser's own time does break before AM, which is why this exists", () => {
    const raw = AT.toLocaleTimeString("en-US", {
      ...ZONE,
      hour: "numeric",
      minute: "2-digit",
    });
    expect(raw).toMatch(BREAKABLE);
  });

  for (const locale of LOCALES) {
    test(`in ${locale}, a time, a date and a weekday hold no breakable space`, () => {
      const said = [
        formatTime(AT, { ...ZONE, hour: "numeric", minute: "2-digit" }, locale),
        formatTime(AT, ZONE, locale),
        formatTime(AT, { ...ZONE, timeStyle: "short" }, locale),
        formatTime(
          AT,
          {
            ...ZONE,
            hour: "numeric",
            minute: "2-digit",
            timeZoneName: "short",
          },
          locale,
        ),
        formatDate(AT, ZONE, locale),
        formatDate(AT, { ...ZONE, month: "short", day: "numeric" }, locale),
        formatDate(
          AT,
          { ...ZONE, weekday: "long", month: "long", day: "numeric" },
          locale,
        ),
        formatDate(AT, { ...ZONE, dateStyle: "medium" }, locale),
        dateTimeFormat({ ...ZONE, weekday: "short" }, locale).format(AT),
      ];
      for (const one of said) {
        expect(one).not.toBe("");
        expect(one).not.toMatch(BREAKABLE);
      }
    });

    test(`in ${locale}, a date with its time breaks only between the two`, () => {
      for (const [date, time] of [
        [
          { month: "short", day: "numeric", year: "numeric" },
          { hour: "numeric", minute: "2-digit" },
        ],
        [{ dateStyle: "medium" }, { timeStyle: "short" }],
        [
          { year: "numeric", month: "numeric", day: "numeric" },
          { hour: "numeric", minute: "2-digit", second: "2-digit" },
        ],
      ] as Intl.DateTimeFormatOptions[][]) {
        const both = formatDateTime(AT, { ...ZONE, ...date, ...time }, locale);
        // Each whole piece the line may break between holds no breakable space of its own...
        const pieces = both.split(BREAKABLE).filter(Boolean);
        expect(pieces.length).toBeLessThanOrEqual(3);
        // ...and the time, written alone, is whole inside it.
        const alone = formatTime(AT, { ...ZONE, ...time }, locale);
        expect(both.replace(/\s/gu, " ")).toContain(alone.replace(/\s/gu, " "));
        expect(both).toContain(alone);
      }
    });
  }

  test("each writes what the browser writes for the same options, but for its spaces", () => {
    const plain = (text: string) => text.replace(/\s/gu, " ");
    for (const locale of LOCALES) {
      expect(plain(formatDateTime(AT, ZONE, locale))).toBe(
        plain(AT.toLocaleString(locale, ZONE)),
      );
      expect(plain(formatDate(AT, ZONE, locale))).toBe(
        plain(AT.toLocaleDateString(locale, ZONE)),
      );
      expect(plain(formatTime(AT, ZONE, locale))).toBe(
        plain(AT.toLocaleTimeString(locale, ZONE)),
      );
    }
    expect(formatDateTime("not a date")).toBe("");
  });

  /*
   * At fixed moments, in the machine's own time zone, never the real clock: at midday "two hours
   * ago" is today, and just after midnight it is yesterday, which a status line writes with its
   * short day in front ("Thu 10:30 PM"); late in the evening "in three hours" is tomorrow ("Fri
   * 12:30 AM"). A short day and its time are one piece; only a longer date ("Dec 10, 2026,") may
   * break from its time.
   */
  for (const [when, now] of [
    ["at midday", new Date(2026, 11, 10, 12, 30)],
    ["just after midnight", new Date(2026, 11, 11, 0, 30)],
    ["late in the evening", new Date(2026, 11, 10, 21, 30)],
  ] as const) {
    test(`${when}, a relative time, a scheduled time and the phone's times hold no breakable space inside the time`, () => {
      setSystemTime(now);
      try {
        const later = new Date(now.getTime() + 3 * 3_600_000).toISOString();
        const earlier = new Date(now.getTime() - 2 * 3_600_000).toISOString();
        for (const one of [
          relativeTime(earlier, now),
          relativeTime(
            new Date(now.getTime() - 9 * 86_400_000).toISOString(),
            now,
          ),
          sayClock(earlier, { now }),
          timeOfDay(earlier),
          shortWhen(earlier, now),
          shortWhen(
            new Date(now.getTime() - 40 * 86_400_000).toISOString(),
            now,
          ),
        ])
          expect(one.replace(BEFORE_TIME, "")).not.toMatch(BREAKABLE);
        // A status line's time, today's or with its short day ("Fri 12:30 AM"), is one piece.
        for (const one of [
          sayClock(earlier, { now }),
          sayClock(later, { now }),
        ])
          expect(one).not.toMatch(BREAKABLE);
        // A sentence may break between its words, never inside the time it says.
        for (const sentence of [
          sayClock(earlier, { now }),
          sayNext(later, { now, locale: "en-US" }),
          sayMoment(earlier, { now, locale: "en-US" }),
          dayAndTime(earlier, now),
        ]) {
          const match = TIME.exec(sentence);
          expect(match).not.toBeNull();
          expect(match?.[1] ?? "").not.toMatch(BREAKABLE);
        }
      } finally {
        setSystemTime();
      }
    });
  }
});

/**
 * Every source file a person's screen is drawn from, in the web app, OpenBot Desktop and OpenBot
 * Mobile. shared/ is left out: its own `Intl.DateTimeFormat("en-US")` reads parts of a date to count
 * with, never to show.
 */
const ROOT = join(import.meta.dir, "..", "..");
const SOURCES = ["app/src", "desktop/src", "mobile/src", "mobile/app"];

function files(dir: string): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  return entries.flatMap((name) => {
    const path = join(dir, name);
    if (
      name === "node_modules" ||
      name === "shared-copy" ||
      name === "generated"
    )
      return [];
    if (statSync(path).isDirectory()) return files(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)
      ? [path]
      : [];
  });
}

/** The ways to write a date or a time that break inside it, as a screen's source would spell them. */
const RAW = [
  /\.toLocaleTimeString\(/,
  /\.toLocaleDateString\(/,
  /Date\([^()]*\)\.toLocaleString\(/,
  /\b(?:when|date|day|at|time|moment)\.toLocaleString\(/,
  /Intl\.DateTimeFormat\((?!\)\.resolvedOptions)/,
];

test("no screen writes a date or a time except through @openbot/shared/time-text", () => {
  const found: string[] = [];
  for (const source of SOURCES)
    for (const file of files(join(ROOT, source)))
      readFileSync(file, "utf8")
        .split("\n")
        .forEach((line, index) => {
          if (RAW.some((pattern) => pattern.test(line)))
            found.push(`${relative(ROOT, file)}:${index + 1}: ${line.trim()}`);
        });
  expect(found).toEqual([]);
});
