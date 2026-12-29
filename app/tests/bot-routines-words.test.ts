import { expect, test } from "bun:test";
import { NO_BREAK } from "@openbot/shared/time-text";
import type { BotRoutineRecord } from "@/lib/bot-routines/queries";
import {
  dayWords,
  midSentence,
  nextWords,
  statusLine,
  summary,
} from "@/lib/bot-routines/words";

/**
 * Bot Admin's Routines & triggers puts the server's own phrases (when, the condition, what it does,
 * a run's reason) into one sentence. A phrase that opens with a name keeps its capital: lowering the
 * first letter of every phrase drew "Failed Dec 12, gmail needs reconnecting" (found in the browser
 * screenshots, 16 Dec 2026). Pinned here against the phrases routines, triggers and runs really carry.
 */

test("a phrase opening with an app, a person or a product keeps its capital mid-sentence", () => {
  for (const phrase of [
    "Gmail needs reconnecting.",
    "GitHub sends a pull request event",
    "Slack is disconnected for this Bot.",
    "Maya Chen paused it.",
    "OpenBot stopped it after 30 minutes.",
    "HubSpot deal moves to Closed won",
    "Write the weekly review: new, slipped and at-risk deals.",
  ])
    expect(midSentence(phrase)[0]).toBe(phrase[0]);
});

test("a phrase opening with a word that is never a name goes in lower case, without its full stop", () => {
  expect(midSentence("The condition was no.")).toBe("the condition was no");
  expect(midSentence("It's from a customer")).toBe("it's from a customer");
  expect(midSentence("A new email arrives in Gmail")).toBe(
    "a new email arrives in Gmail",
  );
  expect(midSentence("Its webhook is called")).toBe("its webhook is called");
  expect(midSentence("No reply came within an hour.")).toBe(
    "no reply came within an hour",
  );
});

const item = (over: Partial<BotRoutineRecord>): BotRoutineRecord => ({
  id: "r1",
  kind: "routine",
  name: "Friday forecast",
  state: "on",
  source: null,
  when: "Every Friday at 4:00 PM",
  onlyIf: null,
  does: null,
  partOf: null,
  createdBy: { id: "u1", name: "Raj Patel" },
  postsIn: { conversationId: null, title: null, newEachRun: false },
  lastRun: null,
  nextRunAt: null,
  canResume: true,
  ...over,
});

test("a run's reason follows its day: after a comma in the prototype's words, after a dot where it opens with a name", () => {
  expect(
    statusLine(
      item({
        kind: "trigger",
        lastRun: {
          status: "skipped",
          at: "2026-12-11T17:02:10.000Z",
          why: "The condition was no.",
        },
      }),
      "America/Los_Angeles",
    ),
  ).toBe(`Skipped Dec${NO_BREAK}11, the condition was no · Listening`);
  expect(
    statusLine(
      item({
        lastRun: {
          status: "failed",
          at: "2026-12-12T23:00:00.000Z",
          why: "Gmail needs reconnecting.",
        },
      }),
      "America/Los_Angeles",
    ),
  ).toBe(`Failed Dec${NO_BREAK}12 · Gmail needs reconnecting`);
});

test("a day and a time never break inside: a narrow column breaks only between them", () => {
  // As time-text.ts writes every date and time on a screen (app/tests/time-text.test.ts).
  expect(dayWords("2026-12-07T17:00:00.000Z", "America/Los_Angeles")).toBe(
    `Dec${NO_BREAK}7`,
  );
  expect(nextWords("2026-12-14T16:00:00.000Z", "America/Los_Angeles")).toBe(
    `Mon${NO_BREAK}Dec${NO_BREAK}14, 8:00${NO_BREAK}AM`,
  );
});

test("a sentence of what it does keeps every name as written", () => {
  expect(
    summary(
      item({
        kind: "event_wake_up",
        source: { id: "gmail", name: "Gmail" },
        when: "A new email arrives in Gmail",
        onlyIf: "It's from a customer",
        partOf: { kind: "check_in", id: "c1", name: "Inbox watch" },
      }),
    ),
  ).toBe(
    'When a new email arrives in Gmail, if it\'s from a customer: run the proactive check "Inbox watch".',
  );
  expect(
    summary(item({ does: "Slack the team the forecast by region." })),
  ).toBe("Every Friday at 4:00 PM: Slack the team the forecast by region.");
});
