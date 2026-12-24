import { describe, expect, test } from "bun:test";
import {
  sayClock,
  sayDay,
  sayMoment,
  sayNext,
  sayScheduleIn,
  sayTimeOfDay,
  scheduleZoneNamed,
} from "./scheduled-time";

/**
 * Every scheduled time is said on the clock its schedule is kept on, and names that zone when the
 * device keeps another. The case that shipped two clocks on one screen: a person in California, on
 * a laptop set to UTC, at 6:23 AM their time (14:23 UTC) on Thursday Dec 10.
 */
const NOW = new Date("2026-12-10T14:23:00Z");
const LA = {
  zone: "America/Los_Angeles",
  device: "UTC",
  now: NOW,
  locale: "en-US",
};
const AT_HOME = { ...LA, device: "America/Los_Angeles" };

describe("a schedule kept in Pacific Time, read on a device set to UTC", () => {
  test("names the zone, and says the time on the person's clock", () => {
    expect(scheduleZoneNamed(LA)).toBe("Pacific Time");
    // 22:23 UTC is 2:23 PM in California, never 10:23 PM.
    expect(sayNext("2026-12-10T22:23:00Z", LA)).toBe(
      "Today at 2:23\u00A0PM Pacific Time",
    );
    expect(sayClock("2026-12-10T22:23:00Z", LA)).toBe(
      "2:23\u00A0PM Pacific Time",
    );
    expect(sayTimeOfDay("2026-12-10T22:23:00Z", LA)).toBe(
      "2:23\u00A0PM Pacific Time",
    );
    expect(sayMoment("2026-12-10T22:23:00Z", LA)).toBe(
      "Today, 2:23\u00A0PM Pacific Time",
    );
  });

  test("counts today and tomorrow on the person's clock, not the device's", () => {
    // 07:00 UTC on Friday is still Thursday 11:00 PM in California: today there.
    expect(sayNext("2026-12-11T07:00:00Z", LA)).toBe(
      "Today at 11:00\u00A0PM Pacific Time",
    );
    // The morning brief at 8:00 AM Friday in California is 16:00 UTC Friday: tomorrow.
    expect(sayDay("2026-12-11T16:00:00Z", LA)).toBe("tomorrow");
    expect(sayNext("2026-12-11T16:00:00Z", LA)).toBe(
      "Tomorrow at 8:00\u00A0AM Pacific Time",
    );
    // Monday's brief, four days out, by its weekday.
    expect(sayNext("2026-12-14T16:00:00Z", LA)).toBe(
      "Monday at 8:00\u00A0AM Pacific Time",
    );
    expect(sayClock("2026-12-14T16:00:00Z", LA)).toBe(
      // The short day and its time are one piece: a no-break space between them too.
      "Mon\u00A08:00\u00A0AM Pacific Time",
    );
    // A look last night in California, already today in UTC: yesterday there.
    expect(sayMoment("2026-12-10T05:00:00Z", LA)).toBe(
      "Yesterday, 9:00\u00A0PM Pacific Time",
    );
  });

  test("a routine's own zone is named the same way", () => {
    expect(sayScheduleIn("Weekdays at 09:00", LA)).toBe(
      "Weekdays at 09:00 · Pacific Time",
    );
  });

  test("a time already past is due, on any clock", () => {
    expect(sayNext("2026-12-10T14:00:00Z", LA)).toBe("Due now");
  });
});

describe("a device on the same clock as the schedule", () => {
  test.each([
    ["the same zone", AT_HOME],
    [
      "another name for the same clock",
      { ...LA, zone: "UTC", device: "Etc/UTC" },
    ],
  ])("%s names no zone", (_, clock) => {
    expect(scheduleZoneNamed(clock)).toBeNull();
    expect(sayClock("2026-12-10T22:23:00Z", clock)).not.toMatch(/Time|UTC/);
    expect(sayScheduleIn("Weekdays at 09:00", clock)).toBe("Weekdays at 09:00");
  });

  test("no kept zone yet: the device's clock, unnamed", () => {
    const clock = { zone: null, device: "UTC", now: NOW, locale: "en-US" };
    expect(scheduleZoneNamed(clock)).toBeNull();
    expect(sayNext("2026-12-10T22:23:00Z", clock)).toBe(
      "Today at 10:23\u00A0PM",
    );
  });
});
