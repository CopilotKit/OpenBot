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
    expect(said).toContain("due or ending today is due today, not late");
    expect(said).toContain(
      "late is once its day has passed, or its time when it has one",
    );
    expect(said).toContain("give what is due today apart");
  });

  // Round 3 (staging): a Bot "treated each roadmap week as its deadline" when the data recorded only
  // the cycle, and put a cycle's items under "behind" on the day the cycle ended. An item's own
  // recorded due time still comes first: a first wording had a Bot go by the cycle's end over it.
  test("late is judged by the deadline the source records, the item's own first, never a plan's", () => {
    const said = flat(DATES_AND_STATE_GUIDANCE);
    expect(said).toContain(
      "judge what is late only by a deadline the source records: an item's own due date or time, or else the end of its cycle, sprint, milestone or quarter",
    );
    expect(said).toContain("a plan's week, day or order is no deadline");
  });

  test("a relative window is worked out from now in the person's zone, and its dates are said", () => {
    const said = flat(DATES_AND_STATE_GUIDANCE);
    expect(said).toContain("from now in the person's zone");
    expect(said).toContain("say the dates you used");
    expect(said).toContain(
      "turning a utc or other-zone time into theirs first",
    );
    // A second reading is chosen and named, never asked about.
    expect(said).toContain("take the usual reading, say which, and carry on");
  });

  test("the newest activity is read before a state is reported, and settled items are not open", () => {
    const said = flat(DATES_AND_STATE_GUIDANCE);
    expect(said).toContain(
      "read every source that could hold it through to its newest activity",
    );
    expect(said).toContain("what later activity settled");
    expect(said).toContain("is not open");
  });

  // Round 3 (staging): a customer's newest ask was a reply on a thread started weeks before, which a
  // channel read from the last call on and a search by the customer's name both missed.
  test("says what a start-dated list and a name search miss, and to read the shared place by its latest activity", () => {
    const said = flat(DATES_AND_STATE_GUIDANCE);
    expect(said).toContain(
      "a list read from a start date or by when items were opened misses new replies on older threads",
    );
    expect(said).toContain("a search for a name misses what never says it");
    expect(said).toContain(
      "search the shared place itself by date or last update, which finds replies too",
    );
  });

  // Parity round 4 (PX-48): asked for "my most recent customer call", every run took the meeting
  // recorder's list as the list of calls. The leaders anchor "my last meeting" on the calendar
  // (Copilot recaps the meeting picked from the Teams calendar; Meet's notes hang off the event), and
  // keep the recorder, the CRM and mail for what was said. Said by kind of app, never by product.
  test("the calendar says which meetings happened, and recorders, CRMs and mail what was said", () => {
    expect(flat(DATES_AND_STATE_GUIDANCE)).toContain(
      "their calendar says which meetings they had; recorders, crms and mail hold what was said",
    );
  });

  test("names no app and no tool, so it holds for every source", () => {
    // "calendar" is a kind of app, like "recorder" and "CRM"; a product's name is still refused.
    expect(DATES_AND_STATE_GUIDANCE).not.toMatch(
      /slack|gmail|google|notion|linear|hubspot|fireflies|salesforce|jira|outlook|teams|[A-Z]+_[A-Z]+/i,
    );
  });
});
