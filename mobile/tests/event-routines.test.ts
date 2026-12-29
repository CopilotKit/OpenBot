/**
 * A routine an app event starts (Bot admin) keeps a next run in the year 9999 on the server, so no
 * sweep ever fires it. The phone never says that as a time: not on its routine list row, not on the
 * routine screen's Active row, and its Schedule row says its event on no clock.
 */
import { expect, test } from "bun:test";
import { nextRunLine, routineLines, startsLine } from "../src/routines";

const event = {
  enabled: true,
  startsOn: "event" as const,
  schedule: "Gmail sends a new email",
  timezone: "Europe/Madrid",
  nextRunAt: "9999-12-31T00:00:00.000Z",
};

test("a routine an event starts says it runs when its event arrives, never a next run, on every routine line", () => {
  for (const line of [nextRunLine(event), routineLines(event).description]) {
    expect(line).toBe("When an event arrives");
    expect(line).not.toContain("9999");
  }
  expect(startsLine(event)).toBe("Gmail sends a new email");
  expect(nextRunLine({ ...event, enabled: false })).toBe("Paused");
});

test("a routine on a schedule still says its next run and the clock its schedule is kept on", () => {
  const scheduled = {
    ...event,
    startsOn: "schedule" as const,
    schedule: "Weekdays at 09:00",
    nextRunAt: new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString(),
  };
  expect(nextRunLine(scheduled)).toStartWith("Next run ");
  expect(startsLine(scheduled)).toStartWith("Weekdays at 09:00, ");
});
