/**
 * The calls `get_bot_audit_log` makes in a conversation, with what the server answers for each, in
 * the tool's shapes (built from the API's own examples): a page of a Bot's audit log, one run's
 * trace, and a call refused because the person isn't one of the organization's admins. Shared by the
 * test that draws them in the transcript, the one that checks every card reads OpenBot's notes on a
 * result, and the layout test's page.
 */

import { botAuditSentence } from "@openbot/shared/audit-words";
import {
  getGetBotRunTraceResponseMock,
  getListBotAuditLogResponseMock,
} from "@/lib/api/generated/bot-admin-audit/bot-admin-audit.msw";
import { readResult } from "./settings-tool-cards-skills.calls";

const PAGE = getListBotAuditLogResponseMock();
const TRACE = getGetBotRunTraceResponseMock();
const NOTES = [
  "Nothing anybody wrote or the Bot answered is in it: entries name who and when, and a trace's steps say hidden where there was content.",
];

/** What the tool answers for a page of the log: each entry in the prototype's words. */
export const LIST_ANSWER = {
  kind: "bot_audit_log",
  action: "list",
  botId: "deal-desk",
  log: {
    entries: PAGE.entries.map((entry) => ({
      id: entry.id,
      kind: entry.kind,
      at: entry.at,
      who: entry.actor.name,
      what: botAuditSentence(entry),
      runId: entry.runId,
      shared: entry.conversation?.shared ?? false,
    })),
    nextCursor: PAGE.nextCursor,
    total: PAGE.total,
    totalIsAtLeast: PAGE.totalIsAtLeast,
    retention: PAGE.retention,
  },
  notes: NOTES,
  screens: [{ label: "Activity", path: "/bot-admin/bots/deal-desk/activity" }],
};

/** What the tool answers for one run: its steps with their timings and tokens. */
export const TRACE_ANSWER = {
  kind: "bot_audit_log",
  action: "trace",
  botId: TRACE.botId,
  trace: {
    runId: TRACE.runId,
    botName: TRACE.botName,
    startedBy: TRACE.startedBy,
    who: TRACE.person?.name ?? null,
    shared: TRACE.shared,
    startedAt: TRACE.startedAt,
    endedAt: TRACE.endedAt,
    durationMs: TRACE.durationMs,
    ending: TRACE.ending,
    totals: TRACE.totals,
    steps: TRACE.steps.map((step) => ({
      kind: step.kind,
      title: step.title,
      offsetMs: step.offsetMs,
      durationMs: step.durationMs,
      status: step.status,
      tokens: step.tokens
        ? (step.tokens.input ?? 0) + (step.tokens.output ?? 0)
        : null,
    })),
    toolSteps: TRACE.toolSteps,
  },
  notes: NOTES,
  screens: [
    {
      label: "Trace",
      path: `/bot-admin/bots/${TRACE.botId}/activity?trace=${TRACE.runId}`,
    },
  ],
};

export type Call = {
  id: string;
  ask: string;
  tool: "get_bot_audit_log";
  args: Record<string, unknown>;
  state: "done" | "refused";
  result: string;
};

export const CALLS: Call[] = [
  {
    id: "call-bot-audit-list",
    ask: "Who has been using Deal Desk, and what changed?",
    tool: "get_bot_audit_log",
    args: { action: "list", botId: "deal-desk" },
    state: "done",
    result: readResult(LIST_ANSWER),
  },
  {
    id: "call-bot-audit-trace",
    ask: "Why was Omar's last run slow?",
    tool: "get_bot_audit_log",
    args: { action: "trace", botId: "deal-desk", runId: TRACE.runId },
    state: "done",
    result: readResult(TRACE_ANSWER),
  },
  {
    id: "call-bot-audit-refused",
    ask: "Show me Deal Desk's audit log.",
    tool: "get_bot_audit_log",
    args: { action: "list", botId: "deal-desk" },
    state: "refused",
    result:
      "Refused. Only your organization's admins can see a Bot's audit log and traces.",
  },
];
