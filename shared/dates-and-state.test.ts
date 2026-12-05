import { describe, expect, test } from "bun:test";
import {
  DATES_AND_STATE_GUIDANCE,
  todayGuidance,
  workingGuidance,
} from "./bot-prompt";

/** One sentence can span a source line break, which is not a fact about what the Bot is told. */
const flat = (text: string) => text.toLowerCase().replace(/\s+/g, " ");

/*
 * EVERY RUN KNOWS NOW: the date, the time and the person's time zone, with its offset.
 *
 * Found in the side by side with Claude on Opus 5.5 (2026-12-04): a Bot counted a cycle ending that
 * day as behind, and missed a customer's ask posted at 12:17 that day. A day alone can't say what is
 * late or new within it, so the line now says the hour too, on the person's clock.
 */
describe("what a run is told about now", () => {
  // Friday, Dec 4 2026, 16:30 in California, which is already Saturday 00:30 in UTC.
  const FRIDAY_AFTERNOON_IN_CALIFORNIA = new Date("2026-12-05T00:30:00Z");

  test.each([
    [
      "California in winter",
      FRIDAY_AFTERNOON_IN_CALIFORNIA,
      "America/Los_Angeles",
      "Today is Friday, 2026-12-04 in the person's time zone, America/Los_Angeles (UTC-08:00), and the time there is between 16:00 and 17:00.",
    ],
    [
      "the same moment in Tokyo, a day ahead",
      FRIDAY_AFTERNOON_IN_CALIFORNIA,
      "Asia/Tokyo",
      "Today is Saturday, 2026-12-05 in the person's time zone, Asia/Tokyo (UTC+09:00), and the time there is between 09:00 and 10:00.",
    ],
    [
      "a half-hour offset",
      FRIDAY_AFTERNOON_IN_CALIFORNIA,
      "Asia/Kolkata",
      "Today is Saturday, 2026-12-05 in the person's time zone, Asia/Kolkata (UTC+05:30), and the time there is between 06:00 and 07:00.",
    ],
    [
      "California in summer, on daylight time",
      new Date("2026-07-01T19:05:00Z"),
      "America/Los_Angeles",
      "Today is Wednesday, 2026-07-01 in the person's time zone, America/Los_Angeles (UTC-07:00), and the time there is between 12:00 and 13:00.",
    ],
    [
      "the last hour of the day",
      new Date("2026-12-04T23:59:00Z"),
      "Europe/London",
      "Today is Friday, 2026-12-04 in the person's time zone, Europe/London (UTC+00:00), and the time there is between 23:00 and midnight.",
    ],
  ])("%s", (_, now, zone, expected) => {
    expect(flat(todayGuidance(now, zone))).toStartWith(flat(expected));
  });

  test("with no time zone, it is UTC, said to be, and the Bot says which zone it uses", () => {
    const said = flat(todayGuidance(FRIDAY_AFTERNOON_IN_CALIFORNIA));
    expect(said).toStartWith(
      flat(
        "Today is Saturday, 2026-12-05 (UTC), and the time is between 00:00 and 01:00 UTC.",
      ),
    );
    expect(said).toContain(
      "say which time zone the dates and times you give are in",
    );
  });

  test("the line changes on the hour, never within it, so a conversation's prompt cache holds", () => {
    const zone = "America/Los_Angeles";
    const at = (iso: string) => todayGuidance(new Date(iso), zone);
    expect(at("2026-12-05T00:00:00Z")).toBe(at("2026-12-05T00:59:59Z"));
    expect(at("2026-12-05T00:59:59Z")).not.toBe(at("2026-12-05T01:00:00Z"));
  });
});

/*
 * DATES AND THE LATEST STATE, for every Bot alike. The three kinds of mistake the side by side found:
 * a thing due today called behind (PX-53), a relative window guessed (PX-56), and a state reported
 * from the first results rather than the newest (PX-57).
 */
describe("how a Bot reads dates and reports the latest state", () => {
  test.each([
    ["a built-in Bot", workingGuidance({ untrusted: "x" }).join("\n\n")],
    [
      "a connected Bot",
      workingGuidance({ brought: true, untrusted: "x" }).join("\n\n"),
    ],
  ])("%s is told the rules once, in their own section", (_, prompt) => {
    expect(prompt.split(DATES_AND_STATE_GUIDANCE)).toHaveLength(2);
    expect(prompt).toContain(
      `<dates_and_state>\n${DATES_AND_STATE_GUIDANCE}\n</dates_and_state>`,
    );
  });

  test("due today is not late, and what is due today is kept apart from what is behind", () => {
    const said = flat(DATES_AND_STATE_GUIDANCE);
    expect(said).toContain(
      "something due or ending today is due today, not late, overdue or behind",
    );
    expect(said).toContain(
      "late only once its day has passed, or its time of day when it has one",
    );
    expect(said).toContain("give what is due today apart from it");
  });

  test("a relative window is worked out from now in the person's zone, and its dates are said", () => {
    const said = flat(DATES_AND_STATE_GUIDANCE);
    expect(said).toContain("from now in the person's time zone");
    expect(said).toContain("say the dates you used");
    expect(said).toContain("turn a time a result gives in utc or another zone");
    // A second reading is chosen and named, never asked about.
    expect(said).toContain("take the usual reading, say which, and carry on");
  });

  test("the newest activity is read before a state is reported, and settled items are not open", () => {
    const said = flat(DATES_AND_STATE_GUIDANCE);
    expect(said).toContain("read its newest activity up to now");
    expect(said).toContain("not only the first results you found");
    expect(said).toContain("something that later activity settled");
    expect(said).toContain("is not open");
    expect(said).toContain("anything newer, today's included, goes in");
  });

  test("names no app and no tool, so it holds for every source", () => {
    expect(DATES_AND_STATE_GUIDANCE).not.toMatch(
      /slack|gmail|google|notion|linear|hubspot|fireflies|salesforce|jira|calendar|[A-Z]+_[A-Z]+/i,
    );
  });
});
