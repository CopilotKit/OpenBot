/**
 * The calls `manage_bot_routines` makes in a conversation, with what the server answers for each, in
 * the API's shapes: the Bot's routines and triggers, a pause waiting on the person (an approval
 * request whose target carries the tool's preview), the pause once it ran, a resume refused, and one
 * item's run history. Shared by the test that draws them in the transcript and the one that checks
 * every card reads OpenBot's notes on a result.
 */

import {
  getListBotRoutineOrTriggerRunsResponseMock,
  getListBotRoutinesAndTriggersResponseMock,
  getPauseBotRoutineOrTriggerResponseMock,
} from "@/lib/api/generated/bot-routines-and-triggers/bot-routines-and-triggers.msw";
import { ranResult, readResult } from "./settings-tool-cards-skills.calls";

const BOT = "sales-desk";
const [ROUTINE, , TRIGGER] = getListBotRoutinesAndTriggersResponseMock().items;
const PAUSED = getPauseBotRoutineOrTriggerResponseMock().item;
/** The screen every answer names, as the server does. */
const ROUTINES = [{ label: "Routines", path: `/bots/${BOT}/routines` }];

/** Why a pause or resume asks every time, in the tool's own words (`askReason`). */
export const BOT_ADMIN_ASKS =
  "Pausing or resuming a Bot's routine changes work somebody set up, so it's asked every time.";

/** The preview of pausing the Monday review, as the server words it. */
export const PAUSE_CHANGE = {
  summary: `Pause Maya Chen's routine "Monday pipeline review" on Sales desk`,
  before: { item: ROUTINE },
  after: { item: PAUSED },
  changes: [{ label: "State", before: "On", after: "Paused" }],
  bot: { id: BOT, name: "Sales desk" },
};

export type Call = {
  id: string;
  ask: string;
  tool: "manage_bot_routines";
  args: Record<string, unknown>;
  change?: Record<string, unknown>;
  state: "waiting" | "running" | "done" | "refused" | "failed";
  result?: string;
};

export const CALLS: Call[] = [
  {
    id: "call-bot-routines-list",
    ask: "What runs on its own on the Sales desk Bot?",
    tool: "manage_bot_routines",
    args: { action: "list", botId: BOT },
    state: "done",
    result: readResult({
      botId: BOT,
      screens: ROUTINES,
      ...getListBotRoutinesAndTriggersResponseMock(),
    }),
  },
  {
    id: "call-bot-routines-pause-waiting",
    ask: "Pause the Monday review.",
    tool: "manage_bot_routines",
    args: {
      action: "pause",
      botId: BOT,
      itemKind: "routine",
      itemId: ROUTINE?.id,
    },
    change: PAUSE_CHANGE,
    state: "waiting",
  },
  {
    id: "call-bot-routines-pause-done",
    ask: "Yes.",
    tool: "manage_bot_routines",
    args: {
      action: "pause",
      botId: BOT,
      itemKind: "routine",
      itemId: ROUTINE?.id,
    },
    state: "done",
    result: ranResult({
      botId: BOT,
      screens: ROUTINES,
      item: PAUSED,
      ...PAUSE_CHANGE,
    }),
  },
  {
    id: "call-bot-routines-resume-refused",
    ask: "Turn the webhook back on.",
    tool: "manage_bot_routines",
    args: {
      action: "resume",
      botId: BOT,
      itemKind: "trigger",
      itemId: TRIGGER?.id,
    },
    state: "refused",
    result:
      "Refused. Only this Bot's owner, its Bot admins and organization admins can manage its routines.",
  },
  {
    id: "call-bot-routines-runs",
    ask: "Why didn't the webhook do anything on Friday?",
    tool: "manage_bot_routines",
    args: {
      action: "runs",
      botId: BOT,
      itemKind: "trigger",
      itemId: TRIGGER?.id,
    },
    state: "done",
    result: readResult({
      botId: BOT,
      screens: ROUTINES,
      item: TRIGGER,
      ...getListBotRoutineOrTriggerRunsResponseMock(),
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
      botId: BOT,
      toolRef: `openbot-settings/${call.tool}`,
      effect: "write",
      scope: "openbot-settings",
      threadId: "thread-bot-routines",
      toolCallId: call.id,
      args: call.args,
      target: { change: call.change },
      /*
       * As the server raises it: manage_bot_routines never runs unattended, so every pause and resume
       * asks every time (`alwaysAsk`), closed to standing answers, with the tool's own reason.
       */
      policy: {
        behaviour: "ask",
        source: "safety",
        kind: "security_settings",
        reason: BOT_ADMIN_ASKS,
        closed: true,
      },
    },
  }));
}
