import { describe, expect, test } from "bun:test";
import type { ResponsibilityRecord } from "@/lib/responsibilities";
import {
  describeEvent,
  eventDetail,
  subscriptionStarts,
} from "@/lib/routines/events";
import { goalStarts } from "@/lib/routines/merged";
import type { RoutineRecord } from "@/lib/routines/queries";

describe("an event a goal listens for, in words", () => {
  test.each([
    ["github", "check_run.completed", "When a GitHub check finishes"],
    ["github", "issues.opened", "When a GitHub issue opens"],
    ["github", "pull_request.opened", "When a GitHub pull request opens"],
    ["github", "push", "When someone pushes to GitHub"],
    ["slack", "app_mention", "When someone mentions the Bot in Slack"],
    ["linear", "Issue.create", "When a Linear issue is created"],
    ["sentry", "issue.created", "When Sentry finds a new issue"],
    ["pagerduty", "incident.triggered", "When a PagerDuty incident starts"],
    ["email", "received", "When an email arrives"],
  ] as const)("%s %s reads “%s”", (source, eventType, words) => {
    expect(describeEvent({ source, eventType })).toBe(words);
  });

  test("an event it doesn't know says which source, never the identifier or a guess", () => {
    const said = describeEvent({
      source: "github",
      eventType: "deployment_status",
    });
    expect(said).toBe("When a GitHub event arrives");
    expect(said).not.toContain("deployment");
  });

  test("an unknown event from a source starting with a vowel reads naturally", () => {
    expect(describeEvent({ source: "email", eventType: "bounced" })).toBe(
      "When an Email event arrives",
    );
  });

  test("every event from a source says so", () => {
    expect(describeEvent({ source: "github", eventType: "*" })).toBe(
      "When any GitHub event arrives",
    );
  });

  test("a finished check is not called a passing one", () => {
    expect(
      describeEvent({ source: "github", eventType: "check_run.completed" }),
    ).not.toMatch(/pass|succeed|fail/i);
  });

  test("the details keep the exact identifier beside the words", () => {
    expect(eventDetail({ source: "github", eventType: "issues.opened" })).toBe(
      "When a GitHub issue opens (GitHub issues.opened)",
    );
    expect(
      eventDetail({ source: "github", eventType: "deployment_status" }),
    ).toBe("When a GitHub event arrives (GitHub deployment_status)");
  });
});

const goal = (
  subscriptions: ResponsibilityRecord["subscriptions"],
): ResponsibilityRecord => ({
  id: "g1",
  botId: "bot",
  conversationId: "c1",
  threadId: "t1",
  title: "Watch CI",
  instruction: "Tell me.",
  successCriteria: "",
  status: "active",
  progress: "",
  lastResult: null,
  subscriptions,
  recurring: false,
  endsWhenMet: false,
  createdAt: "2026-11-10T10:00:00Z",
  updatedAt: "2026-11-10T10:00:00Z",
  completedAt: null,
});

const schedule = (overrides: Partial<RoutineRecord> = {}): RoutineRecord => ({
  id: "r1",
  botId: "bot",
  schedule: "Weekdays at 09:00",
  cron: "0 9 * * 1-5",
  timezone: "Europe/Madrid",
  instruction: "Check.",
  title: null,
  conversation: { id: "c1", name: null, title: "CI", gone: false },
  enabled: true,
  nextRunAt: "2999-01-01T09:00:00.000Z",
  lastRun: null,
  goalId: "g1",
  createdAt: "2026-11-10T10:00:00Z",
  ...overrides,
});

describe("a goal's starts on the Routines list", () => {
  test("several events read as words, with the schedule's wording unchanged", () => {
    const starts = goalStarts(
      goal([
        { source: "github", eventType: "check_run.completed" },
        { source: "github", eventType: "issues.opened" },
      ]),
      [],
      [schedule()],
      describeEvent,
    );
    expect(starts).toBe(
      "Weekdays at 09:00, When a GitHub check finishes, When a GitHub issue opens",
    );
    expect(starts).not.toContain("check_run.completed");
    expect(starts).not.toContain("issues.opened");
  });
});

/*
 * FOUND 10 DECEMBER 2026: the server listens for a connected app's events by the app's own trigger
 * name, and leaves `connector` out of the sources it lists, so every connected-app event was said
 * never to start its goal. The names below are real: the first is Gmail's own, the other two are what
 * goals on OpenBot Cloud were saved with, and neither names an event an app sends.
 */
describe("which connected-app events start a goal", () => {
  // The sources a server lists today: connected apps are not among them.
  const listed = ["github", "linear", "sentry", "pagerduty", "email"];

  test.each([
    ["GMAIL_NEW_GMAIL_MESSAGE", true],
    ["SLACK_RECEIVE_MESSAGE", true],
    ["gmail.new_message", false],
    ["an email arrives in the uc3m inbox", false],
    ["", false],
    ["*", false],
  ] as const)("“%s” starts it: %p", (eventType, starts) => {
    expect(subscriptionStarts({ source: "connector", eventType }, listed)).toBe(
      starts,
    );
    // Whatever the server lists, or a trigger on the goal: the name alone decides.
    expect(
      subscriptionStarts({ source: "connector", eventType }, [
        ...listed,
        "connector",
      ]),
    ).toBe(starts);
    expect(
      subscriptionStarts({ source: "connector", eventType }, listed, [
        "connector",
      ]),
    ).toBe(starts);
  });

  test("other sources still follow what the server lists and the goal's triggers", () => {
    expect(
      subscriptionStarts({ source: "github", eventType: "push" }, listed),
    ).toBe(true);
    expect(
      subscriptionStarts({ source: "slack", eventType: "message" }, listed),
    ).toBe(false);
    expect(
      subscriptionStarts({ source: "slack", eventType: "message" }, listed, [
        "slack",
      ]),
    ).toBe(true);
    expect(
      subscriptionStarts({ source: "schedule", eventType: "tick" }, listed),
    ).toBe(false);
  });

  test("the Routines row names the app's own event as a start, and leaves the others out", () => {
    const valid = {
      source: "connector",
      eventType: "GMAIL_NEW_GMAIL_MESSAGE",
    } as const;
    const starts = goalStarts(
      goal([
        valid,
        { source: "connector", eventType: "gmail.new_message" },
        {
          source: "connector",
          eventType: "an email arrives in the uc3m inbox",
        },
      ]),
      [],
      [],
      describeEvent,
      (subscription) => subscriptionStarts(subscription, listed),
    );
    expect(starts).toBe(describeEvent(valid));
  });

  test("a goal waiting only on a misnamed app event says it runs when asked", () => {
    expect(
      goalStarts(
        goal([{ source: "connector", eventType: "gmail.new_message" }]),
        [],
        [],
        describeEvent,
        (subscription) => subscriptionStarts(subscription, listed),
      ),
    ).toBe("When you ask");
  });
});
