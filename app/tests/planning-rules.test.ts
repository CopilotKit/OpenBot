import { expect, test } from "bun:test";
import type {
  Goal,
  GoalMeasure,
  Routine,
  TaskListEntry,
} from "@/lib/api/generated/model";
import { botTaskGroups, rowAnswer } from "@/lib/planning/bot-tasks";
import {
  activeGoals,
  goalMeasure,
  measureFilled,
  measureLine,
  planRecords,
  recordFact,
  recordWarns,
  showsMeasure,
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

test("a goal draws its numbers and a bar only when the server sends them and it is active", () => {
  const withMeasure = (
    measure: GoalMeasure | null,
    over: Partial<Goal> = {},
  ): Goal => goal({ id: "g", ...over, measure });
  const row = (one: Goal) => {
    const [first] = planRecords({ routines: [], goals: [one] });
    if (!first) throw new Error("no row");
    return first;
  };
  // An older server sends no measure: no bar, and the row keeps its words.
  expect(goalMeasure(goal({ id: "g" }))).toBeNull();
  expect(showsMeasure(row(goal({ id: "g" })))).toBeNull();
  // A newer server whose Bot recorded no number says so: no bar either.
  expect(showsMeasure(row(withMeasure(null)))).toBeNull();
  // A count, with the Bot's unit, and how full its bar is.
  const count = goalMeasure(
    withMeasure({ current: 4400, target: 5000, unit: "signups" }),
  );
  expect(count).toEqual({ current: 4400, target: 5000, unit: "signups" });
  if (!count) throw new Error("no measure");
  expect(measureLine(count, "en-US")).toBe("4,400 of 5,000 signups");
  expect(measureFilled(count)).toBe(88);
  // A rate says its target; a bare count says only its numbers.
  const rate = goalMeasure(
    withMeasure({ current: 14.2, target: 16, unit: "%" }),
  );
  if (!rate) throw new Error("no measure");
  expect(measureLine(rate, "en-US")).toBe("14.2% · Target 16%");
  const bare = goalMeasure(withMeasure({ current: 3, target: 10, unit: null }));
  if (!bare) throw new Error("no measure");
  expect(measureLine(bare, "en-US")).toBe("3 of 10");
  // Past the target the bar is full, never wider.
  const past = goalMeasure(withMeasure({ current: 7, target: 5, unit: null }));
  if (!past) throw new Error("no measure");
  expect(measureFilled(past)).toBe(100);
  // Numbers that can't be drawn are no measure.
  expect(
    goalMeasure(withMeasure({ current: 1, target: 0, unit: null })),
  ).toBeNull();
  expect(
    goalMeasure(withMeasure({ current: Number.NaN, target: 5, unit: null })),
  ).toBeNull();
  // Only an active goal with nothing else to say draws its bar.
  const numbers = { current: 1, target: 2, unit: null };
  expect(showsMeasure(row(withMeasure(numbers)))).not.toBeNull();
  expect(
    showsMeasure(row(withMeasure(numbers, { status: "completed" }))),
  ).toBeNull();
  expect(
    showsMeasure(row(withMeasure(numbers, { status: "paused" }))),
  ).toBeNull();
  expect(showsMeasure(row(withMeasure(numbers, { running: true })))).toBeNull();
});
