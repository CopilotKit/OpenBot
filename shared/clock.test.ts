import { describe, expect, test } from "bun:test";
import {
  CLOCK_LINE,
  CURRENT_TIME_TOOL,
  CURRENT_TIME_TOOL_DESCRIPTION,
  clockReading,
} from "./clock";

/**
 * What a Bot's clock answers (`openbot_current_time`): the time now on the person's clock, as an ISO 8601
 * time with its offset, checked against real zones where the offset is not a whole hour, where
 * daylight saving starts or ends around the instant, and where the day there is not the day in UTC.
 */
describe("the clock's answer", () => {
  test.each([
    // Winter on the US west coast: eight hours behind, and the evening is still Friday.
    [
      "2026-12-05T05:47:12.345Z",
      "America/Los_Angeles",
      "2026-12-04T21:47:12-08:00 (Friday, America/Los_Angeles)",
    ],
    // Summer there: seven hours behind.
    [
      "2026-07-01T16:00:00Z",
      "America/Los_Angeles",
      "2026-07-01T09:00:00-07:00 (Wednesday, America/Los_Angeles)",
    ],
    // The minute after clocks went back (Nov 1 2026, 02:00 PDT to 01:00 PST).
    [
      "2026-11-01T09:01:00Z",
      "America/Los_Angeles",
      "2026-11-01T01:01:00-08:00 (Sunday, America/Los_Angeles)",
    ],
    // Half an hour off the hour, and already Saturday.
    [
      "2026-12-04T20:00:00Z",
      "Asia/Kolkata",
      "2026-12-05T01:30:00+05:30 (Saturday, Asia/Kolkata)",
    ],
    // A quarter of an hour off.
    [
      "2026-12-05T00:00:00Z",
      "Asia/Kathmandu",
      "2026-12-05T05:45:00+05:45 (Saturday, Asia/Kathmandu)",
    ],
    // Southern summer time, thirteen hours ahead.
    [
      "2026-12-05T12:00:00Z",
      "Pacific/Auckland",
      "2026-12-06T01:00:00+13:00 (Sunday, Pacific/Auckland)",
    ],
    // London in winter is UTC itself: said with a zero offset, not a bare zone.
    [
      "2026-12-05T23:59:59Z",
      "Europe/London",
      "2026-12-05T23:59:59+00:00 (Saturday, Europe/London)",
    ],
    // Midnight is 00, never 24.
    [
      "2026-12-05T08:00:00Z",
      "America/Los_Angeles",
      "2026-12-05T00:00:00-08:00 (Saturday, America/Los_Angeles)",
    ],
  ])("%s in %s is %s", (at, zone, expected) => {
    expect(clockReading(new Date(at), zone)).toBe(expected);
  });

  test("with no zone, or one this runtime doesn't know, it is UTC, said to be", () => {
    const at = new Date("2026-12-05T17:47:12Z");
    const utc =
      "2026-12-05T17:47:12+00:00 (Saturday, UTC; the person's time zone is not known)";
    expect(clockReading(at)).toBe(utc);
    expect(clockReading(at, "Mars/Olympus_Mons")).toBe(utc);
  });

  test("the tool is described as Claude's is (no clock of its own, and when to call it), named in OpenBot's namespace", () => {
    // Not the bare `current_time` the AG-UI Pydantic AI example agent has: that clash refused every run.
    expect(CURRENT_TIME_TOOL).toBe("openbot_current_time");
    expect(CURRENT_TIME_TOOL_DESCRIPTION).toContain("no clock of your own");
    expect(CURRENT_TIME_TOOL_DESCRIPTION).toContain("'the last hour'");
    expect(CURRENT_TIME_TOOL_DESCRIPTION).toContain("On a long job");
    expect(CLOCK_LINE).toContain(CURRENT_TIME_TOOL);
  });

  test("a question by the day goes by the date the Bot was told, not by a call to the clock", () => {
    // In real use the Bot called the clock twice a task for "as of today" and "behind schedule" (PX-53, PX-57):
    // the date on the person's message answers those, as ChatGPT's and Codex's date in context does.
    const [, byTheDay, byTheTime] = CURRENT_TIME_TOOL_DESCRIPTION.split(
      /(?<=\.) (?=The note|Call this)/,
    );
    expect(byTheDay).toContain("'as of today'");
    expect(byTheDay).toContain("Don't call this for those.");
    expect(byTheTime).toStartWith("Call this");
    expect(byTheTime).not.toContain("'as of'");
    expect(byTheTime).not.toContain("due");
  });
});
