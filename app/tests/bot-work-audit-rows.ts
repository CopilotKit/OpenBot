/**
 * The rows the trail holds for a Bot's own work that used to leave none, as `GET .../audit-events`
 * answers them: a task it started, told more and stopped, a file it pulled and could not send, a
 * subtask that started and did not finish, and a hop whose chain a routine started. Shared by
 * audit-bot-work-rows.test.tsx and the real-browser check of the same screen.
 */
export const WORK_BOT = "agent_notes";
export const OTHER_BOT = "agent_research";

const TASK = "8c1d6a52-4f0e-4b7a-9d4c-2f3b1e6a7c90";

function row(
  id: string,
  minute: number,
  eventType: string,
  payload: Record<string, unknown>,
  initiator: { kind: string; id?: string } = { kind: "person" },
) {
  return {
    id,
    actorUserId: "ben",
    initiatorKind: initiator.kind,
    initiatorId: initiator.id ?? null,
    eventType,
    targetType: eventType.startsWith("task.") ? "task" : "agent",
    targetId: eventType.startsWith("task.") ? TASK : WORK_BOT,
    payload,
    createdAt: `2026-12-02T17:${String(minute).padStart(2, "0")}:00Z`,
  };
}

const task = {
  bot: WORK_BOT,
  task: TASK,
  title: "Check the venue",
  channel: "channel_task_venue",
};

/** Newest first, as the table draws them. */
export const WORK_ROWS = [
  {
    ...row("stop-refused", 59, "task.stop_refused", {
      bot: WORK_BOT,
      asked: "the moon landing (said: the moon one)",
      reason:
        'No task matches that. This conversation\'s tasks are: "Check the venue". Call again with the taskId of the one the person means, or ask them which.',
    }),
    targetType: "agent",
    targetId: WORK_BOT,
  },
  row("stopped", 59, "task.stopped", { ...task, said: "the venue one" }),
  row("followed", 58, "task.followed_up", {
    ...task,
    message: "Also check the parking.",
  }),
  row("delegated", 57, "task.delegated", task),
  row("send-refused", 56, "file.send_refused", {
    bot: WORK_BOT,
    action: "send_file",
    file: "reports/huge.csv",
    name: "huge.csv",
    reason:
      "huge.csv is larger than the 1 MB limit for files sent in a conversation. Nothing was sent.",
    sizeBytes: 1_400_000,
  }),
  row("send-failed", 55, "file.send_failed", {
    bot: WORK_BOT,
    action: "send_file",
    file: "reports/q3.csv",
    name: "q3.csv",
    reason: "Couldn't send q3.csv. Try again in a moment.",
    sizeBytes: 2_048,
  }),
  row("subtask-failed", 54, "agent.subagent_failed", {
    bot: WORK_BOT,
    subagent: "subagent-thread-1",
    run: "run-sub-1",
    task: "Read the broken ledger",
    reason:
      "Your model provider turned down the request. Try again, or ask an admin if it keeps happening.",
    ms: 1_200,
  }),
  row("subtask-started", 53, "agent.subagent_started", {
    bot: WORK_BOT,
    subagent: "subagent-thread-1",
    run: "run-sub-1",
    task: "Read the broken ledger",
  }),
  {
    // A hop's row is about the Bot it reached.
    ...row(
      "hop-delivered",
      52,
      "agent.handoff_delivered",
      {
        bot: WORK_BOT,
        origin: { kind: "routine", id: "routine_weekly" },
        from: WORK_BOT,
        to: OTHER_BOT,
        run: "run-hop-1",
        depth: 1,
        ms: 4_000,
      },
      { kind: "handoff", id: WORK_BOT },
    ),
    targetId: OTHER_BOT,
  },
];
