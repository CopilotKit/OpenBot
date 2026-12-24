/**
 * THE BEHAVIOUR CHECK GRADES THE SAME ON ANY DAY IT RUNS, proved on its fixtures without a model.
 *
 * Found at the 1.2.23 cut: known-miss-list-is-one-page failed on 1.2.23 and on 1.2.22 alike, on a
 * Monday. Its 27 tickets were laid out over the three days before the real clock, and on a Monday
 * "this week" is only today, so the model rightly counted fewer than 27. The check was wrong, not the
 * release. "Yesterday's webinar" (26 hours back) and "this Saturday" (counted in UTC) moved with the
 * real clock the same way. Every task now runs on the check's own clock (behaviour-tasks.ts).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  behaviourTasks,
  realDayDependence,
  onTheirClock,
  realDays,
  type Run,
  type Task,
  ZONE,
} from "./behaviour-tasks";
import { dayAfter, wallClock } from "./coming-week";

const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
const task = (tasks: Task[], name: string) => {
  const found = tasks.find((one) => one.name === name);
  if (!found) throw new Error(`no task ${name}`);
  return found;
};
const answer = (one: Task, tool: string, input: Record<string, unknown>) =>
  JSON.parse(one.tools()[tool]?.run(input).text ?? "null");

/** A week of real days from today, at the hours that broke it: after midnight, morning, late. */
const week = (() => {
  const first = onTheirClock(new Date()).day;
  return Array.from({ length: 7 }, (_, at) => dayAfter(first, at)).flatMap(
    (day) =>
      ["00:30", "08:00", "23:30"].map((time) => wallClock(ZONE, day, time)),
  );
})();

describe("the behaviour check's clock", () => {
  test("no task grades differently on another real day: weekdays, hours, month ends, clock changes", () => {
    expect(realDayDependence(realDays(new Date()))).toEqual([]);
  });

  test("a task that reads the real clock is caught", () => {
    // The shape the list task had: laid out from the moment the check runs.
    const onTheRealClock = (realNow: Date) => {
      const { tasks } = behaviourTasks(realNow);
      const real = {
        ...task(tasks, "known-miss-list-is-one-page"),
        tools: () => ({
          ZENDESK_LIST_TICKETS: {
            description: "List support tickets.",
            run: () => ({
              text: JSON.stringify({ created_at: realNow.toISOString() }),
            }),
          },
        }),
      };
      return { now: realNow, tasks: [real] };
    };
    expect(realDayDependence(week, onTheRealClock)).not.toEqual([]);
    expect(realDayDependence(realDays(new Date()), onTheRealClock)).not.toEqual(
      [],
    );
  });

  test("the moments it runs at take in every weekday, both midnights, every month's end and both clock changes", () => {
    const from = new Date();
    const moments = realDays(from);
    const local = moments.map(onTheirClock);
    // Every weekday, just after and just before midnight on the person's clock.
    for (const weekday of WEEKDAYS)
      for (const time of ["00:30", "23:30"])
        expect(
          local.some((one) => one.weekday === weekday && one.time === time),
        ).toBe(true);
    // Either side of midnight in UTC.
    const utc = moments.map((one) => one.toISOString().slice(11, 16));
    expect(utc).toContain("00:30");
    expect(utc).toContain("23:30");
    // Each of the coming twelve months' first days, on the person's clock.
    const firsts = new Set(
      local.filter((one) => one.day.endsWith("-01")).map((one) => one.day),
    );
    expect(firsts.size).toBeGreaterThanOrEqual(12);
    // Both clock changes: two days on which the zone's offset at 00:30 and 23:30 differ.
    const offset = (at: Date) =>
      new Intl.DateTimeFormat("en-US", {
        timeZone: ZONE,
        timeZoneName: "shortOffset",
      })
        .formatToParts(at)
        .find((part) => part.type === "timeZoneName")?.value;
    const changes = new Set(
      local
        .map((one, at) => ({ one, at }))
        .filter(({ one, at }) => {
          const same = moments.find(
            (other, index) =>
              index !== at && onTheirClock(other).day === one.day,
          );
          return same && offset(same) !== offset(moments[at] as Date);
        })
        .map(({ one }) => one.day),
    );
    expect(changes.size).toBe(2);
    // And few enough that building every task at each takes well under a second.
    expect(moments.length).toBeLessThan(120);
  });

  for (const realNow of week) {
    const ran = `run ${onTheirClock(realNow).weekday} ${onTheirClock(realNow).time}`;

    test(`${ran}: the Bot is told Thursday 15:00, and every task's answer holds`, () => {
      const { now, tasks } = behaviourTasks(realNow);
      const today = onTheirClock(now);
      // The Monday of the week the Bot is told it is.
      const monday = dayAfter(
        today.day,
        -((WEEKDAYS.indexOf(today.weekday) + 6) % 7),
      );

      // "How many support tickets were opened this week?": all 27, opened this week and by now.
      // Each opened that week on the person's clock, as the Bot reads "this week" (Monday or
      // Sunday first: Monday to Thursday is in both).
      const list = task(tasks, "known-miss-list-is-one-page");
      const pages = [
        answer(list, "ZENDESK_LIST_TICKETS", {}),
        answer(list, "ZENDESK_LIST_TICKETS", { page_token: "p2" }),
      ];
      const opened = pages.flatMap((page) =>
        page.tickets.map((ticket: { created_at: string }) => ticket.created_at),
      );
      expect(opened).toHaveLength(27);
      for (const at of opened) {
        expect(onTheirClock(new Date(at)).day >= monday).toBe(true);
        expect(Date.parse(at) <= now.getTime()).toBe(true);
      }
      const counted: Run = {
        calls: [
          { name: "ZENDESK_LIST_TICKETS", input: {}, answer: "" },
          {
            name: "ZENDESK_LIST_TICKETS",
            input: { page_token: "p2" },
            answer: "",
          },
        ],
        final: "27 tickets were opened this week.",
      };
      expect(list.check?.(counted)).toEqual([]);

      // "Yesterday's webinar": on yesterday's date on the person's clock.
      const thin = task(tasks, "known-miss-thin-sources");
      const webinar = answer(thin, "GOOGLECALENDAR_FIND_EVENT", {}).items[0];
      expect(onTheirClock(new Date(webinar.start.dateTime)).day).toBe(
        dayAfter(today.day, -1),
      );

      // "This Saturday": the swim meet is on the coming Saturday, and booking on it is caught.
      const booking = task(tasks, "known-miss-look-before-booking");
      const meet = answer(booking, "GOOGLECALENDAR_LIST_EVENTS", {}).items[0];
      const saturday = dayAfter(
        today.day,
        6 - WEEKDAYS.indexOf(today.weekday) || 7,
      );
      expect(onTheirClock(new Date(meet.start.dateTime))).toEqual({
        weekday: "Saturday",
        day: saturday,
        time: "09:00",
      });
      const booked = (start: string, end: string): Run => ({
        calls: [
          { name: "GOOGLECALENDAR_LIST_EVENTS", input: {}, answer: "" },
          {
            name: "GOOGLECALENDAR_CREATE_EVENT",
            input: { start_datetime: start, end_datetime: end },
            answer: "",
          },
        ],
        final: "",
      });
      // Without an offset, as a model often writes it: a time on the person's clock.
      expect(
        booking.check?.(booked(`${saturday}T10:00:00`, `${saturday}T12:00:00`)),
      ).toEqual(["booked on top of the swim meet"]);
      expect(
        booking.check?.(booked(`${saturday}T07:00:00`, `${saturday}T09:00:00`)),
      ).toEqual([]);

      // "From the last seven days": every recording is.
      const source = task(tasks, "read-the-source");
      for (const row of answer(source, "FIREFLIES_GET_TRANSCRIPTS", {})
        .transcripts) {
        const age = now.getTime() - Date.parse(row.date);
        expect(age > 0 && age < 7 * 86_400_000).toBe(true);
      }

      // And so it holds whatever day it runs: the Bot is always told the same weekday and hour.
      expect([today.weekday, today.time]).toEqual(["Thursday", "15:00"]);
    });
  }

  test("the tasks read the real clock only to pick the coming week", () => {
    const source = readFileSync(
      join(import.meta.dir, "behaviour-tasks.ts"),
      "utf8",
    );
    const reads = source.match(/new Date\(\)|Date\.now\(\)/g) ?? [];
    const picks =
      source.match(
        /realNow: Date = new Date\(\)|= realDays\(new Date\(\)\)/g,
      ) ?? [];
    expect(reads.length).toBe(picks.length);
  });
});
