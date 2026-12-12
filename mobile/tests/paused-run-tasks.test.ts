/**
 * A run nobody was watching, paused at its limit, waits on the person on the phone's Tasks tab too, answered there with
 * answerPausedRun as an approval is. A task whose run paused is listed once, as the card that names it: the phone's own
 * record of the task would have listed it a second time. And the answer's outcome reads from the server's refusal the
 * way the web app's does: answered already somewhere else (409 PAUSED_RUN_ANSWERED) or nothing left to carry on (410).
 */
import { expect, test } from "bun:test";
import {
  PAUSE_ANSWERED,
  PAUSE_ANSWERED_BEFORE,
  PAUSE_GONE,
  pausedOutcomeOf,
  pausedOutcomeSaid,
} from "../src/run-paused";
import { buildTaskList, type ServerEntry } from "../src/task-list";

const NOW = new Date("2026-12-11T15:00:00");

const pausedCard = (over: Partial<ServerEntry> = {}): ServerEntry => ({
  kind: "card",
  sourceId: "thread_1:call_1",
  state: "needs_you",
  speed: "now",
  rank: 1,
  title: "Keep going?",
  detail: "Read 40 of the 120 renewal emails.",
  bots: [{ id: "bot_sales", name: "Sales", avatarSeed: null, role: "holder" }],
  conversationId: "conv_task",
  taskId: "t_paused",
  pausedRun: {
    id: "3f0c9a7e2b5d41c8a6e91d04b7f2c853",
    reason: "step_limit",
    verdict: "progressing",
    steps: 100,
    host: { kind: "task", title: "Renewals" },
  },
  ...over,
});

test("a task whose run paused is listed once, as the card the person answers", () => {
  const list = buildTaskList(
    {
      approvals: [],
      questions: [],
      items: [],
      tasks: [
        {
          id: "t_paused",
          botId: "bot_sales",
          status: "needs_input",
          createdAt: "2026-12-11T09:00:00Z",
          updatedAt: "2026-12-11T09:10:00Z",
          resolvedAt: null,
          suggestionId: null,
        },
      ],
    },
    { entries: [pausedCard()] },
    NOW,
  );
  expect(list.needs_you.map((entry) => [entry.kind, entry.key])).toEqual([
    ["listed", "card:thread_1:call_1"],
  ]);
  const only = list.needs_you[0];
  expect(only?.kind === "listed" && only.record.pausedRun?.id).toBe(
    "3f0c9a7e2b5d41c8a6e91d04b7f2c853",
  );
});

test("a task's other cards still leave the task listed as itself", () => {
  const list = buildTaskList(
    {
      approvals: [],
      questions: [],
      items: [],
      tasks: [
        {
          id: "t_paused",
          botId: "bot_sales",
          status: "needs_input",
          createdAt: "2026-12-11T09:00:00Z",
          updatedAt: "2026-12-11T09:10:00Z",
          resolvedAt: null,
          suggestionId: null,
        },
      ],
    },
    { entries: [pausedCard({ pausedRun: null })] },
    NOW,
  );
  expect(list.needs_you.map((entry) => entry.key).sort()).toEqual([
    "card:thread_1:call_1",
    "task:t_paused",
  ]);
});

test("the answer's outcome: taken, answered already, gone, or a failure to say", () => {
  expect(pausedOutcomeOf(null, "keep_going")).toEqual({
    kind: "taken",
    choice: "keep_going",
  });
  expect(
    pausedOutcomeOf({ status: 409, code: "PAUSED_RUN_ANSWERED" }, "stop"),
  ).toEqual({ kind: "before" });
  expect(
    pausedOutcomeOf({ status: 410, code: "PAUSED_RUN_GONE" }, "stop"),
  ).toEqual({ kind: "gone" });
  // A reused Idempotency-Key is a 409 too, but not an answer: it is said as the screen's error.
  expect(
    pausedOutcomeOf({ status: 409, code: "IDEMPOTENCY_KEY_CONFLICT" }, "stop"),
  ).toBeNull();
  expect(pausedOutcomeOf({ status: 500 }, "stop")).toBeNull();
  expect(pausedOutcomeSaid({ kind: "taken", choice: "stop" })).toContain(
    PAUSE_ANSWERED.stop,
  );
  expect(pausedOutcomeSaid({ kind: "before" })).toContain(
    PAUSE_ANSWERED_BEFORE,
  );
  expect(pausedOutcomeSaid({ kind: "gone" })).toContain(PAUSE_GONE);
});
