/**
 * The rows the trail holds for an approval waiting on the person, an allowed action not carried out, and a
 * question a Bot put to its person answered or put down, beside the rows already drawn there (a decision, a
 * withdrawal, a question put, an app call refused), as `GET .../audit-events` answers them. For the real-browser
 * check of Activity in audit-approval-trace-layout.test.tsx.
 */
import { OUTCOME_UNKNOWN } from "@openbot/shared/approval-outcomes";

export const TRACE_BOT = "agent_notes";

function row(
  id: string,
  minute: number,
  eventType: string,
  payload: Record<string, unknown>,
  extra: {
    targetType?: string;
    targetId?: string;
    initiatorKind?: string;
    initiatorId?: string;
  } = {},
) {
  return {
    id,
    actorUserId: "ben",
    initiatorKind: extra.initiatorKind ?? "person",
    initiatorId: extra.initiatorId ?? null,
    eventType,
    targetType: extra.targetType ?? "approval",
    targetId: extra.targetId ?? `request-${id}`,
    payload,
    createdAt: `2026-12-02T17:${String(minute).padStart(2, "0")}:00Z`,
  };
}

const call = { runId: "run-1", toolCallId: "call-1" };

/** Newest first, as the table draws them. */
export const TRACE_ROWS = [
  row("requested", 59, "approval.requested", {
    status: "pending",
    bot: TRACE_BOT,
    tool: "notes/create_note",
    effect: "write",
    scope: "notes",
    reason: "You asked to approve changes before they happen.",
    call,
  }),
  row("decided", 58, "approval.person_decided", {
    decidedBy: "person",
    decision: "allow_once",
    bot: TRACE_BOT,
    tool: "notes/create_note",
    scope: "notes",
  }),
  row(
    "not-carried-out",
    57,
    "approval.not_carried_out",
    {
      outcome: "outcome_unknown",
      // The words the server saves for it (`OUTCOME_UNKNOWN`), which Activity says in a person's.
      reason: OUTCOME_UNKNOWN,
      decision: "allow_once",
      bot: TRACE_BOT,
      tool: "notes/create_note",
      effect: "write",
      scope: "notes",
      call,
    },
    { initiatorKind: "routine", initiatorId: "routine-weekly" },
  ),
  row("withdrawn", 56, "approval.withdrawn", {
    bot: TRACE_BOT,
    tool: "notes/create_note",
    reason: "Approvals were turned off.",
  }),
  row(
    "escalated",
    55,
    "agent.escalated",
    {
      bot: TRACE_BOT,
      run: "run-2",
      question: "Which client is this for?",
      reached: "the person in the source conversation",
    },
    { targetType: "agent" },
  ),
  row(
    "answered",
    54,
    "agent.question_answered",
    {
      bot: TRACE_BOT,
      run: "run-2",
      question: "Which client is this for?",
      answerLength: 9,
      where: "queued",
    },
    { targetType: "agent" },
  ),
  row(
    "dismissed",
    53,
    "agent.question_dismissed",
    {
      bot: TRACE_BOT,
      run: "run-3",
      question: "Should I send the summary to the whole team?",
    },
    { targetType: "agent" },
  ),
  row(
    "rejected",
    52,
    "mcp.call_rejected",
    {
      actor: "ben",
      bot: TRACE_BOT,
      server: "notes",
      tool: "create_note",
      refusal: "unknown_arguments",
      reason:
        "create_note has no parameter named text, so nothing ran. It takes only: title. Call it again using those names.",
    },
    { targetType: "mcp_tool", targetId: "notes/create_note" },
  ),
];
