/**
 * The calls `manage_event_wake_ups` makes in a conversation, with what the server answers for each:
 * a change waiting on the person (an approval request whose target carries the tool's preview), and
 * calls that ran, were refused, or are still running. Shared by the test that draws them in the
 * transcript and the one that checks every card reads OpenBot's notes on a result.
 */

import { ranResult, readResult } from "./settings-tool-cards-skills.calls";

const BOSS = "only emails from my boss, Priya Nair";

const GMAIL = {
  id: "ewu-gmail",
  eventName: "A new email arrives in Gmail",
  source: "app",
  app: "gmail",
  eventType: "GMAIL_NEW_GMAIL_MESSAGE",
  condition: null,
  enabled: true,
  delivery: "realtime",
  address: null,
  waitingForSecret: false,
  lastEventAt: "2026-12-11T08:00:00.000Z",
  lastWokeAt: "2026-12-11T08:00:00.000Z",
};

const SLACK = {
  id: "ewu-slack",
  eventName: "A message is posted in Slack",
  source: "app",
  app: "slack",
  eventType: "SLACK_RECEIVE_MESSAGE",
  condition: "only messages in #vendor-renewals",
  enabled: false,
  delivery: "realtime",
  address: null,
  waitingForSecret: false,
  lastEventAt: null,
  lastWokeAt: null,
};

const PROACTIVITY = [
  { label: "Proactivity", path: "/bots/bot-scout/proactivity" },
];

/** The preview of setting the Gmail wake-up's condition, as the server words it. */
export const CONDITION_CHANGE = {
  summary: `When a new email arrives in Gmail, wake this check-in only when: ${BOSS}`,
  before: { eventWakeUp: GMAIL },
  after: { eventWakeUp: { ...GMAIL, condition: BOSS } },
  changes: [{ label: "Only when", before: "Every event", after: BOSS }],
};

export type Call = {
  id: string;
  ask: string;
  tool: "manage_event_wake_ups";
  args: Record<string, unknown>;
  change?: Record<string, unknown>;
  state: "waiting" | "running" | "done" | "refused" | "failed";
  result?: string;
};

export const CALLS: Call[] = [
  {
    id: "call-wake-list",
    ask: "What wakes Scout between its looks?",
    tool: "manage_event_wake_ups",
    args: { action: "list" },
    state: "done",
    result: readResult({
      checkInId: "check-in-vendor",
      eventWakeUps: [GMAIL, SLACK],
      screens: PROACTIVITY,
    }),
  },
  {
    id: "call-wake-change-waiting",
    ask: "Only wake Scout for emails from my boss.",
    tool: "manage_event_wake_ups",
    args: { action: "change", eventWakeUpId: "ewu-gmail", condition: BOSS },
    change: CONDITION_CHANGE,
    state: "waiting",
  },
  {
    id: "call-wake-change-done",
    ask: "Yes.",
    tool: "manage_event_wake_ups",
    args: { action: "change", eventWakeUpId: "ewu-gmail", condition: BOSS },
    state: "done",
    result: ranResult({
      checkInId: "check-in-vendor",
      eventWakeUp: { ...GMAIL, condition: BOSS },
      screens: PROACTIVITY,
      ...CONDITION_CHANGE,
    }),
  },
  {
    id: "call-wake-test",
    ask: "Would my last few emails have woken it?",
    tool: "manage_event_wake_ups",
    args: {
      action: "test",
      source: "app",
      app: "gmail",
      eventType: "GMAIL_NEW_GMAIL_MESSAGE",
      condition: BOSS,
    },
    state: "done",
    result: readResult({
      checkInId: "check-in-vendor",
      tested: {
        events: [
          {
            summary: "Priya Nair: Vendor renewal, the numbers",
            receivedAt: "2026-12-11T07:40:00.000Z",
            wouldWake: true,
            reason: "It's from Priya Nair.",
            origin: "read",
          },
          {
            summary: "Weekly newsletter: what's new in freight",
            receivedAt: "2026-12-11T06:10:00.000Z",
            wouldWake: false,
            reason: "It isn't from your boss.",
            origin: "read",
          },
        ],
        readFrom: "Gmail",
        note: null,
      },
    }),
  },
  {
    id: "call-wake-off",
    ask: "Stop the Slack one waking it for now.",
    tool: "manage_event_wake_ups",
    args: { action: "change", eventWakeUpId: "ewu-slack", enabled: false },
    state: "refused",
    result: "Refused. That's already how it is: nothing to change.",
  },
  {
    id: "call-wake-remove",
    ask: "Stop Slack waking it at all.",
    tool: "manage_event_wake_ups",
    args: { action: "remove", eventWakeUpId: "ewu-slack" },
    state: "done",
    result: ranResult({
      checkInId: "check-in-vendor",
      eventWakeUp: SLACK,
      screens: PROACTIVITY,
      summary: "Stop A message is posted in Slack waking this check-in",
      before: [GMAIL, SLACK],
      after: [GMAIL],
      changes: [
        { label: "Event", before: "A message is posted in Slack", after: null },
      ],
    }),
  },
];

/** The approvals waiting, as the approvals inbox serves them. */
export function waitingRequests(): unknown[] {
  return CALLS.filter((call) => call.state === "waiting").map((call) => ({
    id: `approval-${call.id}`,
    status: "pending",
    createdAt: "2026-12-11T10:00:00.000Z",
    action: {
      botId: "bot-scout",
      toolRef: `openbot-settings/${call.tool}`,
      effect: "write",
      scope: "openbot-settings",
      threadId: "thread-wake-ups",
      toolCallId: call.id,
      args: call.args,
      target: { change: call.change },
      policy: {
        behaviour: "ask",
        source: "person",
        reason: "You asked to approve changes first.",
        closed: false,
      },
    },
  }));
}
