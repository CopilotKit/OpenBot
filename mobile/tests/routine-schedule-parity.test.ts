/**
 * A routine's schedule on the phone (src/routine-schedule.ts) is picked, written as cron, read back and said as the web
 * app's Routines page does it (app/src/lib/routines/form.ts), so a routine made on one reads the same on the other.
 * The web app's form keeps the weekday and the day of the month as text, the phone's as numbers: compared as numbers.
 */
import { expect, test } from "bun:test";
import * as web from "../../app/src/lib/routines/form";
import * as phone from "../src/routine-schedule";

test("the same choices, in the same order and words", () => {
  expect([...phone.REPEATS]).toEqual([...web.REPEATS]);
  expect(phone.REPEAT_LABEL).toEqual(web.REPEAT_LABEL);
  expect([...phone.WEEKDAY_LABEL]).toEqual([...web.WEEKDAY_LABEL]);
  expect(phone.MONTH_DAYS.map(String)).toEqual(web.MONTH_DAYS);
});

/** Schedules people pick: every repeat, at the clock's edges, on every weekday and the last day offered. */
function* picked(): Generator<phone.Schedule> {
  for (const repeat of phone.REPEATS)
    for (const time of ["09:00", "00:00", "07:05", "12:00", "12:30", "23:59"])
      for (const [weekday, monthDay] of [
        [1, 1],
        [0, 15],
        [6, 28],
        [3, 2],
      ] as const)
        yield { repeat, time, weekday, monthDay };
}

const asWeb = (schedule: phone.Schedule): web.Schedule => ({
  ...schedule,
  weekday: String(schedule.weekday),
  monthDay: String(schedule.monthDay),
});

const asNumbers = (schedule: web.Schedule | null) =>
  schedule && {
    repeat: schedule.repeat,
    time: schedule.time,
    weekday: Number(schedule.weekday),
    monthDay: Number(schedule.monthDay),
  };

test("a picked schedule is written, said and read back the same", () => {
  for (const schedule of picked()) {
    const cron = phone.cronFrom(schedule);
    expect(cron).toBe(web.cronFrom(asWeb(schedule)));
    expect(phone.scheduleSentence(schedule)).toBe(
      web.scheduleSentence(asWeb(schedule)),
    );
    expect(phone.clockTime(schedule.time)).toBe(web.clockTime(schedule.time));
    expect(phone.scheduleFrom(cron)).toEqual(asNumbers(web.scheduleFrom(cron)));
  }
});

test("a schedule a Bot wrote reads back the same, or not at all on both", () => {
  for (const cron of [
    "0 9 * * 1-5",
    " 30  8 * * * ",
    "0 * * * *",
    "15 * * * *",
    "0 9 * * 1,3,5",
    "0 9 */2 * *",
    "0 9 1 1 *",
    "0 9 31 * *",
    "0 9 29 * *",
    "0 9 * * 7",
    "60 9 * * *",
    "0 24 * * *",
    "0 9 15 * 1",
    "@daily",
    "0 9 * *",
    "0 9 * * * *",
    "",
  ])
    expect([cron, phone.scheduleFrom(cron)]).toEqual([
      cron,
      asNumbers(web.scheduleFrom(cron)),
    ]);
});

// Known difference: the web is the reference; see the phonecopies report.
test.failing("a new routine starts on the web app's schedule", () => {
  expect(phone.DEFAULT_SCHEDULE.repeat).toBe(web.ROUTINE_FORM_DEFAULTS.repeat);
});
