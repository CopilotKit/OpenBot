import { expect, test } from "bun:test";
import type { Goal, Routine, TaskListEntry } from "@/lib/api/generated/model";
import { botTaskGroups, rowAnswer } from "@/lib/planning/bot-tasks";
import {
  activeGoals,
  planRecords,
  recordFact,
  recordWarns,
} from "@/lib/planning/records";
import { scheduleWords } from "@/lib/routines/words";

/*
 * The rules a Bot's plan panel draws by, held against entries, routines and goals shaped as the API
 * answers them: which of the Tasks list's entries are this Bot's and in which group, the one answer
 * each row offers, and the one fact a routine's or a goal's row says first.
 */

const BOT = { id: "growth", name: "Growth Analyst", avatarSeed: "g" };
const OTHER = { id: "sales", name: "Sales", avatarSeed: "s" };

const entry = (over: Partial<TaskListEntry> & { id: string }): TaskListEntry =>
  ({
    kind: "task",
    sourceId: over.id.slice(over.id.indexOf(":") + 1),
    state: "needs_you",
    speed: "today",
    rank: 1,
    title: over.id,
    detail: null,
    ask: "decision",
    bots: [{ ...BOT, role: "holder" }],
    taskId: null,
    conversationId: "conv",
    link: null,
    sourceApp: null,
    waitingOn: null,
    looksDone: null,
    returnedAt: null,
    raisedAt: "2026-12-31T10:00:00Z",
    updatedAt: "2026-12-31T10:00:00Z",
    doneAt: null,
    ...over,
  }) as TaskListEntry;

test("a Bot's tab lists what it holds, in the list's groups and order, and none it only came from", () => {
  const entries = [
    entry({ id: "task:review", rank: 1 }),
    entry({ id: "task:working", state: "being_handled", rank: 2 }),
    entry({
      id: "task:done",
      state: "done",
      rank: 3,
      doneAt: "2026-12-31T09:00:00Z",
    }),
    entry({ id: "task:theirs", bots: [{ ...OTHER, role: "holder" }] }),
    // Raised by the Chief of Staff from what this Bot found: the Chief of Staff's, not this Bot's.
    entry({
      id: "item:found",
      kind: "item",
      bots: [
        { ...OTHER, role: "holder" },
        { ...BOT, role: "origin" },
      ],
    }),
  ];
  const groups = botTaskGroups(entries, BOT.id);
  expect(groups.review.map((one) => one.id)).toEqual(["task:review"]);
  expect(groups.progress.map((one) => one.id)).toEqual(["task:working"]);
  expect(groups.done.map((one) => one.id)).toEqual(["task:done"]);
});

test("each row offers the answer its entry takes", () => {
  const looksDone = {
    botId: BOT.id,
    note: "Done.",
    at: "2026-12-31T10:00:00Z",
  };
  expect(rowAnswer(entry({ id: "task:a", looksDone }))).toBe("review-done");
  expect(rowAnswer(entry({ id: "task:b", ask: "retry" }))).toBe("retry");
  expect(
    rowAnswer(entry({ id: "approval:c", kind: "approval", ask: "approval" })),
  ).toBe("approve");
  expect(
    rowAnswer(entry({ id: "question:d", kind: "question", ask: "question" })),
  ).toBe("answer");
  // A card is answered in the conversation it was asked in.
  expect(
    rowAnswer(entry({ id: "card:e", kind: "card", ask: "approval" })),
  ).toBe("open-review");
  expect(rowAnswer(entry({ id: "card:f", kind: "card", ask: "input" }))).toBe(
    "open-answer",
  );
  expect(rowAnswer(entry({ id: "task:g", state: "being_handled" }))).toBe(
    "stop",
  );
  expect(
    rowAnswer(
      entry({ id: "task:h", state: "done", doneAt: "2026-12-31T09:00:00Z" }),
    ),
  ).toBe("reopen");
  // Only a task is stopped or reopened from its row.
  expect(
    rowAnswer(entry({ id: "item:i", kind: "item", state: "being_handled" })),
  ).toBeNull();
});

const routine = (over: Partial<Routine> & { id: string }): Routine => ({
  botId: BOT.id,
  schedule: "Every weekday at 8:30 AM",
  cron: "30 8 * * 1-5",
  timezone: "UTC",
  instruction: "Check organic traffic.",
  title: over.id,
  conversation: { id: "c", name: null, title: "c", gone: false },
  enabled: true,
  nextRunAt: "2027-01-01T08:30:00Z",
  lastRun: { status: "succeeded", at: "2026-12-30T08:30:00Z" },
  goalId: null,
  createdAt: "2026-12-01T00:00:00Z",
  ...over,
});

const goal = (over: Partial<Goal> & { id: string }): Goal => ({
  botId: BOT.id,
  conversationId: "c",
  threadId: "t",
  title: over.id,
  instruction: "Grow signups.",
  successCriteria: "",
  status: "active",
  progress: "",
  lastResult: null,
  subscriptions: [],
  recurring: false,
  endsWhenMet: true,
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
  completedAt: null,
  ...over,
});

test("a routine's or a goal's row says the first fact worth knowing", () => {
  const fact = (record: Parameters<typeof recordFact>[0]) =>
    recordFact(record, "UTC");
  const rows = planRecords({
    routines: [
      routine({ id: "waiting", lastRun: { status: "waiting", at: null } }),
      routine({ id: "running", lastRun: { status: null, at: null } }),
      routine({
        id: "gone",
        conversation: { id: "c", name: null, title: null, gone: true },
        lastRun: { status: "failed", at: null },
      }),
      routine({ id: "failed", lastRun: { status: "failed", at: null } }),
      routine({ id: "paused", enabled: false }),
      routine({ id: "starts", goalId: "goal" }),
      routine({ id: "theirs", botId: OTHER.id }),
    ],
    goals: [
      goal({ id: "goal" }),
      goal({ id: "finished", status: "completed" }),
    ],
    botId: BOT.id,
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  // The routine that starts a goal is the goal's schedule, not a row; another Bot's isn't here.
  expect(byId.has("starts")).toBe(false);
  expect(byId.has("theirs")).toBe(false);
  // Running first, then those that are on.
  expect(rows[0]?.id).toBe("running");
  expect(rows.at(-1)?.id).toBe("finished");
  const get = (id: string) => {
    const row = byId.get(id);
    if (!row) throw new Error(`no row ${id}`);
    return row;
  };
  expect(fact(get("waiting"))).toBe("Waiting for your decision");
  expect(fact(get("running"))).toBe("Running now");
  expect(fact(get("gone"))).toBe("Conversation deleted");
  expect(recordWarns(get("gone"))).toBe(true);
  expect(fact(get("failed"))).toBe("Couldn't finish the last run");
  expect(fact(get("paused"))).toBe("Paused");
  expect(fact(get("finished"))).toBe("Completed");
  // A goal starts when its routine's schedule says.
  expect(fact(get("goal"))).toBe(
    scheduleWords(routine({ id: "starts", goalId: "goal" }), "UTC"),
  );
  expect(activeGoals(rows)).toBe(1);
});
