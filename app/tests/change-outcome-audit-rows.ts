/**
 * The rows the trail holds for a change that failed, one whose end nobody could confirm, and one that went through,
 * as `GET .../audit-events` answers them. Shared by audit-change-outcome-rows.test.tsx and the real-browser check of
 * the same screen.
 */
export const OUTCOME_BOT = "agent_notes";

function row(
  id: string,
  minute: number,
  eventType: string,
  payload: Record<string, unknown>,
) {
  return {
    id,
    actorUserId: "ben",
    initiatorKind: "person",
    initiatorId: null,
    eventType,
    targetType: "computer",
    targetId: OUTCOME_BOT,
    payload: {
      bot: OUTCOME_BOT,
      computer: "org/org-two/person:ben",
      actor: "ben",
      ...payload,
    },
    createdAt: `2026-12-02T17:${String(minute).padStart(2, "0")}:00Z`,
  };
}

/** Newest first, as the table draws them. */
export const OUTCOME_ROWS = [
  row("failed-stop", 59, "computer.stopped", {
    outcome: "failed",
    error: "The computer did not answer.",
  }),
  row("unknown-reset", 58, "computer.reset", {
    outcome: "unknown",
    error: "OpenBot started this change and could not record how it ended.",
  }),
  row("stopped", 57, "computer.stopped", {
    reason: "the computer was stopped",
  }),
];
