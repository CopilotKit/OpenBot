/**
 * Every line a person reads about a look is a whole sentence, for every wake kind and at one and at two.
 *
 * FOUND IN THE END-TO-END TEST (Proactivity 2, 10 Dec 2026): the Chief of Staff's Activity read
 * "1 look, from Look now's", and Usage "Woken by look now", because each line was glued from pieces.
 * The wording is what is under test here, so each case is pinned to its sentence.
 */
import { describe, expect, test } from "bun:test";
import {
  botDaySentences,
  botWeekSentence,
  checkedNotWokenSentence,
  type LookForWords,
  lastThirtyDaysSentence,
  lookSentences,
  usageSentence,
  wakeUsageTitle,
  weekLooks,
} from "../proactivity-look-words";

const look = (over: Partial<LookForWords>): LookForWords => ({
  kind: "look",
  wake: { source: "schedule" },
  reads: { total: 0, apps: [] },
  looks: 1,
  runNow: false,
  round: null,
  chiefOfStaff: true,
  ...over,
});

const one = { total: 1, apps: [{ app: "Gmail", count: 1 }] };
const two = {
  total: 14,
  apps: [
    { app: "Gmail", count: 12 },
    { app: "Slack", count: 2 },
  ],
};

describe("a look's line, for every wake kind, at one and at two", () => {
  const cases: [string, LookForWords, string][] = [
    [
      "schedule, one",
      look({ reads: one }),
      "Looked on its schedule. Read 1 item from Gmail. Counted as 1 look.",
    ],
    [
      "schedule, two",
      look({ reads: two, looks: 2 }),
      "Looked on its schedule. Read 12 items from Gmail and 2 from Slack. Counted as 2 looks.",
    ],
    [
      "morning brief, one",
      look({ wake: { source: "brief" }, reads: one }),
      "Looked for your morning brief. Read 1 item from Gmail. Counted as 1 look.",
    ],
    [
      "morning brief, two",
      look({ wake: { source: "brief" }, reads: two, looks: 2 }),
      "Looked for your morning brief. Read 12 items from Gmail and 2 from Slack. Counted as 2 looks.",
    ],
    [
      "Look now, one (the reported line)",
      look({ wake: { source: "run_now" }, runNow: true, reads: one }),
      "Looked because you pressed Look now. Read 1 item from Gmail. Counted as 1 look for Look now, not a scheduled one.",
    ],
    [
      "Look now, two",
      look({ wake: { source: "run_now" }, runNow: true, looks: 2, reads: two }),
      "Looked because you pressed Look now. Read 12 items from Gmail and 2 from Slack. Counted as 2 looks for Look now, not scheduled ones.",
    ],
    [
      "a Bot's Run now",
      look({
        wake: { source: "run_now" },
        runNow: true,
        chiefOfStaff: false,
      }),
      "Looked because you pressed Run now. Counted as 1 look for Run now, not a scheduled one.",
    ],
    [
      "an app event, one",
      look({
        wake: { source: "event", event: { app: "Gmail", name: "New email" } },
        reads: one,
      }),
      "Looked for an event in Gmail: New email. Read 1 item from Gmail. Counted as 1 look.",
    ],
    [
      "an app event, two",
      look({
        wake: { source: "event", event: { app: "Slack", name: "New message" } },
        reads: two,
        looks: 2,
      }),
      "Looked for an event in Slack: New message. Read 12 items from Gmail and 2 from Slack. Counted as 2 looks.",
    ],
    [
      "an app event stored as its identifier, said in plain words",
      look({
        wake: {
          source: "event",
          event: { app: "github", name: "issue_comment.created" },
        },
      }),
      "Looked for an event: Someone comments on GitHub. Counted as 1 look.",
    ],
    [
      "an app event it doesn't name",
      look({ wake: { source: "event", event: null } }),
      "Looked for an event in one of your connectors. Counted as 1 look.",
    ],
    [
      "one Bot's report",
      look({
        wake: { source: "bot_report", fromBots: [{ name: "Sales" }] },
        reads: { total: 3, apps: [] },
      }),
      "Looked because Sales reported something. Read 3 items. Counted as 1 look.",
    ],
    [
      "two Bots' reports",
      look({
        wake: {
          source: "bot_report",
          fromBots: [{ name: "Sales" }, { name: "Support" }],
        },
        reads: { total: 1, apps: [] },
        looks: 2,
      }),
      "Looked because Sales and Support reported something. Read 1 item. Counted as 2 looks.",
    ],
    [
      "three Bots' reports",
      look({
        wake: {
          source: "bot_report",
          fromBots: [
            { name: "Sales" },
            { name: "Support" },
            { name: "Finance" },
          ],
        },
      }),
      "Looked because Sales, Support and Finance reported something. Counted as 1 look.",
    ],
    [
      "something under way",
      look({
        wake: {
          source: "in_flight",
          inFlight: { title: "Draft the Q3 forecast" },
        },
      }),
      "Looked because something under way changed: Draft the Q3 forecast. Counted as 1 look.",
    ],
    [
      "in its Chief of Staff's round",
      look({ looks: 0, round: { lead: false } }),
      "Looked on its schedule. Cost no look. It was part of its Chief of Staff's round.",
    ],
    [
      "an event checked, not woken",
      look({
        kind: "event_check",
        wake: { source: "event", event: { app: "Gmail", name: "New email" } },
        looks: 0,
        reads: one,
      }),
      "Checked an event in Gmail: New email. Cost no look.",
    ],
    [
      "a kind this app doesn't know",
      look({ wake: { source: "something_new" } }),
      "Looked. Counted as 1 look.",
    ],
  ];
  for (const [name, given, said] of cases)
    test(name, () => expect(lookSentences(given)).toBe(said));
});

describe("usage, at none, one and two", () => {
  test("today and this week", () => {
    expect(usageSentence(0, 0)).toBe("No looks today and no looks this week.");
    expect(usageSentence(1, 1)).toBe("1 look today and 1 look this week.");
    expect(usageSentence(2, 14)).toBe("2 looks today and 14 looks this week.");
  });

  test("a Bot's week, with and without its Chief of Staff's rounds", () => {
    expect(botWeekSentence(1, 0)).toBe("1 look this week.");
    expect(botWeekSentence(2, 0)).toBe("2 looks this week.");
    expect(botWeekSentence(0, 1)).toBe(
      "1 look this week, in its Chief of Staff's round.",
    );
    expect(botWeekSentence(0, 11)).toBe(
      "11 looks this week, all in its Chief of Staff's rounds.",
    );
    expect(botWeekSentence(2, 1)).toBe(
      "2 looks this week, and 1 in its Chief of Staff's round.",
    );
  });

  test("a Bot's day, each count its own sentence", () => {
    expect(
      botDaySentences({ looks: 1, inRounds: 1, runNow: 1, skipped: 1 }),
    ).toBe(
      "1 look today. 1 was in your Chief of Staff's round. 1 was asked for with Run now. 1 was skipped.",
    );
    expect(
      botDaySentences({ looks: 2, inRounds: 2, runNow: 2, skipped: 2 }),
    ).toBe(
      "2 looks today. 2 were in your Chief of Staff's rounds. 2 were asked for with Run now. 2 were skipped.",
    );
  });

  test("what woke them, every kind, with its count", () => {
    expect(
      [
        "schedule",
        "brief",
        "event",
        "bot_report",
        "in_flight",
        "run_now",
        "new",
      ].map(wakeUsageTitle),
    ).toEqual([
      "Woken by its schedule",
      "Woken for the morning brief",
      "Woken by connector events",
      "Woken by Bots' reports",
      "Woken by work under way",
      "Woken by Look now",
      "Woken by something else",
    ]);
    expect([1, 2].map(weekLooks)).toEqual([
      "1 look this week.",
      "2 looks this week.",
    ]);
    expect([1, 2].map(checkedNotWokenSentence)).toEqual([
      "1 event this week, at no cost.",
      "2 events this week, at no cost.",
    ]);
  });

  test("the last 30 days", () => {
    expect(lastThirtyDaysSentence(0, false)).toBe(
      "No looks in the last 30 days.",
    );
    expect(lastThirtyDaysSentence(1, false)).toBe(
      "1 look in the last 30 days.",
    );
    expect(lastThirtyDaysSentence(2, true)).toBe(
      "2 looks in the last 30 days. There are older ones.",
    );
  });
});
