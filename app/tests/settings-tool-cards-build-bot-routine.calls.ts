/**
 * The calls `build_bot_routine` makes in a conversation, with what the server answers for each, in
 * the API's shapes: a draft waiting on the person, then drafted, paused; a description that isn't a
 * routine; where it posts changed; a test waiting on the person, then started; its result read back;
 * a change refused at once, before any card asked (the person isn't allowed to make it); the apps
 * whose events can start a routine; and a trigger from Gmail's new email, waiting, then drafted. Shared
 * by the test that draws them in the transcript, the screens' layout test and the one that checks
 * every card reads OpenBot's notes on a result.
 */

import {
  getDraftBotRoutineResponseMock,
  getGetBotRoutineTestResponseMock,
  getTestBotRoutineResponseMock,
  getUpdateBotRoutineResponseMock,
} from "@/lib/api/generated/bot-routine-drafts/bot-routine-drafts.msw";
import {
  getCreateBotRoutineTriggerResponseMock,
  getListBotRoutineEventsResponseMock,
} from "@/lib/api/generated/bot-routine-events/bot-routine-events.msw";
import type { BotRoutineDetail } from "@/lib/api/generated/model";
import { ranResult, readResult } from "./settings-tool-cards-skills.calls";

const BOT = "sales-desk";
const SALES_DESK = { id: BOT, name: "Sales desk" };
const READING = getDraftBotRoutineResponseMock();
const DRAFTED = READING.routine as BotRoutineDetail;
const ROUTINE_ID = DRAFTED.item.id;
/** The screen every answer names, as the server does. */
const ROUTINES = [{ label: "Routines", path: `/bots/${BOT}/routines` }];

/** Why each draft, change and test asks every time, in the tool's own words (`askReason`). */
export const BUILD_ASKS =
  "A Bot's routine runs as the person who set it up, so drafting, changing or testing one is asked every time.";

/** Where each run posts, changed to one conversation per deal. */
const PER_DEAL: BotRoutineDetail = {
  ...getUpdateBotRoutineResponseMock().routine,
  destination: {
    mode: "per_event",
    conversationTitle: null,
    titleTemplate: "Deal: {deal.name}",
    eventKey: "{deal.id}",
    words: "One conversation per deal",
  },
};

export const DRAFT_CHANGE = {
  summary: `Draft the routine "${DRAFTED.item.name}" for Sales desk, paused`,
  before: null,
  after: { routine: DRAFTED },
  changes: [
    { label: "Runs", before: "", after: DRAFTED.item.when },
    { label: "State", before: "", after: "Paused" },
  ],
  bot: SALES_DESK,
};

const POSTS_CHANGE = {
  summary: `Change where "${DRAFTED.item.name}" on Sales desk posts`,
  before: { routine: DRAFTED },
  after: { routine: PER_DEAL },
  changes: [
    {
      label: "Posts in",
      before: DRAFTED.destination.words,
      after: PER_DEAL.destination.words,
    },
  ],
  bot: SALES_DESK,
};

export const TEST_CHANGE = {
  summary: `Test "${DRAFTED.item.name}" on Sales desk now, as you, with writes simulated`,
  before: null,
  after: null,
  changes: [{ label: "Writes to apps", before: "", after: "Simulated" }],
  bot: SALES_DESK,
};

/** A trigger drafted from Gmail's new email, paused: the routine `createBotRoutineTrigger` makes. */
export const FROM_EVENT = getCreateBotRoutineTriggerResponseMock()
  .routine as BotRoutineDetail;

/** The apps whose events can start a routine, as `listBotRoutineEvents` answers. */
export const CATALOGUE = getListBotRoutineEventsResponseMock();

export const FROM_EVENT_CHANGE = {
  summary: `Draft the trigger "${FROM_EVENT.item.name}" for Sales desk, paused`,
  before: null,
  after: { routine: FROM_EVENT },
  changes: [
    { label: "Routine", before: "None", after: "Drafted, paused" },
    { label: "Starts when", before: "None", after: "Gmail sends New email" },
  ],
  bot: SALES_DESK,
};

export type Call = {
  id: string;
  ask: string;
  tool: "build_bot_routine";
  args: Record<string, unknown>;
  change?: Record<string, unknown>;
  state: "waiting" | "running" | "done" | "refused" | "failed";
  result?: string;
};

const DESCRIPTION =
  "Every weekday at 9, summarize deals that changed overnight";

export const CALLS: Call[] = [
  {
    id: "call-build-routine-draft-waiting",
    ask: "Set up a routine on Sales desk: every weekday at 9, summarize deals that changed overnight.",
    tool: "build_bot_routine",
    args: { action: "draft", botId: BOT, description: DESCRIPTION },
    change: DRAFT_CHANGE,
    state: "waiting",
  },
  {
    id: "call-build-routine-draft-done",
    ask: "Yes.",
    tool: "build_bot_routine",
    args: { action: "draft", botId: BOT, description: DESCRIPTION },
    state: "done",
    result: ranResult({
      botId: BOT,
      screens: ROUTINES,
      reading: READING,
      routine: DRAFTED,
      ...DRAFT_CHANGE,
    }),
  },
  {
    id: "call-build-routine-not-routine",
    ask: "Make it remember my coffee order.",
    tool: "build_bot_routine",
    args: {
      action: "draft",
      botId: BOT,
      description: "Remember my coffee order",
    },
    state: "done",
    result: readResult({
      botId: BOT,
      screens: ROUTINES,
      reading: { outcome: "notRoutine", routine: null, detail: null },
    }),
  },
  {
    id: "call-build-routine-change",
    ask: "Post each deal in its own conversation instead.",
    tool: "build_bot_routine",
    args: {
      action: "change",
      botId: BOT,
      routineId: ROUTINE_ID,
      destination: {
        mode: "per_event",
        eventKey: "{deal.id}",
        titleTemplate: "Deal: {deal.name}",
      },
    },
    state: "done",
    result: ranResult({
      botId: BOT,
      screens: ROUTINES,
      routine: PER_DEAL,
      ...POSTS_CHANGE,
    }),
  },
  {
    id: "call-build-routine-test-waiting",
    ask: "Test it, but don't send anything.",
    tool: "build_bot_routine",
    args: {
      action: "test",
      botId: BOT,
      routineId: ROUTINE_ID,
      writes: "simulated",
    },
    change: TEST_CHANGE,
    state: "waiting",
  },
  {
    id: "call-build-routine-test-done",
    ask: "Yes.",
    tool: "build_bot_routine",
    args: {
      action: "test",
      botId: BOT,
      routineId: ROUTINE_ID,
      writes: "simulated",
    },
    state: "done",
    result: ranResult({
      botId: BOT,
      screens: ROUTINES,
      routine: PER_DEAL,
      test: getTestBotRoutineResponseMock().test,
      ...TEST_CHANGE,
    }),
  },
  {
    id: "call-build-routine-test-result",
    ask: "How did the test go?",
    tool: "build_bot_routine",
    args: {
      action: "test_result",
      botId: BOT,
      routineId: ROUTINE_ID,
      testId: getGetBotRoutineTestResponseMock().test.id,
    },
    state: "done",
    result: readResult({
      botId: BOT,
      screens: ROUTINES,
      routine: PER_DEAL,
      test: getGetBotRoutineTestResponseMock().test,
    }),
  },
  {
    id: "call-build-routine-change-refused",
    ask: "Change where the Monday review posts.",
    tool: "build_bot_routine",
    args: {
      action: "change",
      botId: BOT,
      routineId: ROUTINE_ID,
      destination: { mode: "new_each_run" },
    },
    state: "refused",
    result:
      "Refused. Only this Bot's owner, its Bot admins and organization admins can manage its routines.",
  },
];

/**
 * The calls that start a routine from an app event: the apps whose events can start one, and a
 * trigger from Gmail's new email, waiting, then drafted. A conversation of their own, so each list
 * fits the transcript's first page of rows.
 */
export const EVENT_CALLS: Call[] = [
  {
    id: "call-build-routine-events",
    ask: "What can start a routine on Sales desk?",
    tool: "build_bot_routine",
    args: { action: "events", botId: BOT },
    state: "done",
    result: readResult({ botId: BOT, catalogue: CATALOGUE, screens: ROUTINES }),
  },
  {
    id: "call-build-routine-from-event-waiting",
    ask: "When Gmail gets a new email, summarize it.",
    tool: "build_bot_routine",
    args: {
      action: "from_event",
      botId: BOT,
      appId: "gmail",
      eventType: "GMAIL_NEW_GMAIL_MESSAGE",
    },
    change: FROM_EVENT_CHANGE,
    state: "waiting",
  },
  {
    id: "call-build-routine-from-event-done",
    ask: "Yes.",
    tool: "build_bot_routine",
    args: {
      action: "from_event",
      botId: BOT,
      appId: "gmail",
      eventType: "GMAIL_NEW_GMAIL_MESSAGE",
    },
    state: "done",
    result: ranResult({
      botId: BOT,
      screens: ROUTINES,
      routine: FROM_EVENT,
      ...FROM_EVENT_CHANGE,
    }),
  },
];

/** The Gmail trigger with its Only if set: a rule on the event, as `updateBotRoutine` answers it. */
export const WITH_ONLY_IF: BotRoutineDetail = {
  ...FROM_EVENT,
  item: { ...FROM_EVENT.item, onlyIf: 'Subject contains "redline"' },
  onlyIf: {
    words: 'Subject contains "redline"',
    checkedBy: "rule",
    checkedByWords: "Checked by a rule. Exact, and costs nothing.",
    rules: [{ field: "subject", operator: "contains", value: "redline" }],
  },
};

export const ONLY_IF_CHANGE = {
  summary: `Change when "${FROM_EVENT.item.name}" on Sales desk runs`,
  before: { routine: FROM_EVENT },
  after: { routine: WITH_ONLY_IF },
  changes: [
    {
      label: "Only if",
      before: "None",
      after: 'Subject contains "redline" (checked by a rule)',
    },
  ],
  bot: SALES_DESK,
};

const ONLY_IF_ARGS = {
  action: "change",
  botId: BOT,
  routineId: FROM_EVENT.item.id,
  onlyIf: {
    checkedBy: "rule",
    rules: [{ field: "subject", operator: "contains", value: "redline" }],
  },
};

/**
 * An Only if set on the Gmail trigger: waiting on the person, with the condition before and after,
 * then saved, the routine showing it. A conversation of its own.
 */
export const ONLY_IF_CALLS: Call[] = [
  {
    id: "call-build-routine-only-if-waiting",
    ask: "Only run the email routine when the subject says redline.",
    tool: "build_bot_routine",
    args: ONLY_IF_ARGS,
    change: ONLY_IF_CHANGE,
    state: "waiting",
  },
  {
    id: "call-build-routine-only-if-done",
    ask: "Yes.",
    tool: "build_bot_routine",
    args: ONLY_IF_ARGS,
    state: "done",
    result: ranResult({
      botId: BOT,
      screens: ROUTINES,
      routine: WITH_ONLY_IF,
      ...ONLY_IF_CHANGE,
    }),
  },
];

/** The approvals waiting, as the approvals inbox serves them. */
export function waitingRequests(): unknown[] {
  return [...CALLS, ...EVENT_CALLS, ...ONLY_IF_CALLS]
    .filter((call) => call.state === "waiting")
    .map((call) => ({
      id: `approval-${call.id}`,
      status: "pending",
      createdAt: "2026-12-16T10:00:00.000Z",
      action: {
        botId: BOT,
        toolRef: `openbot-settings/${call.tool}`,
        effect: "write",
        scope: "openbot-settings",
        threadId: "thread-build-bot-routine",
        toolCallId: call.id,
        args: call.args,
        target: { change: call.change },
        /*
         * As the server raises it: build_bot_routine never runs unattended, so every draft, change and
         * test asks every time (`alwaysAsk`), closed to standing answers, with the tool's own reason.
         */
        policy: {
          behaviour: "ask",
          source: "safety",
          kind: "security_settings",
          reason: BUILD_ASKS,
          closed: true,
        },
      },
    }));
}
