import { expect, test } from "bun:test";
import {
  type PlanReminderEntry,
  planReminderPlaces,
  remindersAt,
  STALE_PLAN_STEPS,
} from "../plan-reminder";

/*
 * When a Bot is reminded to keep its plan current (plan-reminder.ts), on the shape of the run that
 * found it: OpenBot Cloud, 2026-12-08, a six-step plan written beside the first call and ticked all
 * at once in the last of 33 steps.
 */

const plan = (...statuses: string[]) => ({
  steps: statuses.map((status, index) => ({
    step: `Step ${index + 1}`,
    status,
  })),
});

const OPEN = plan(
  "in_progress",
  "pending",
  "pending",
  "pending",
  "pending",
  "pending",
);
const DONE = plan(...Array(6).fill("completed"));

type Step = { plan?: unknown; calls?: boolean };

/** A conversation: the person's ask, then each step's message and its results. */
function job(steps: Step[]): PlanReminderEntry[] {
  const entries: PlanReminderEntry[] = [{ kind: "person" }];
  for (const step of steps) {
    const calls = step.calls ?? true;
    entries.push({
      kind: "model",
      calls,
      plans: step.plan === undefined ? [] : [step.plan],
    });
    if (calls) entries.push({ kind: "result" });
  }
  return entries;
}

/** The step (1-based) whose results each reminder follows. */
function stepsReminded(steps: Step[]): number[] {
  const entries = job(steps);
  return planReminderPlaces(entries).map(
    (place) =>
      entries.slice(0, place + 1).filter((entry) => entry.kind === "model")
        .length,
  );
}

test("Jordan's run: a plan written at step 1 and never sent again over 33 steps is reminded once, after step 6", () => {
  const steps: Step[] = [{ plan: OPEN }, ...Array(32).fill({})];
  expect(stepsReminded(steps)).toEqual([1 + STALE_PLAN_STEPS]);
});

test("Not before five steps have left it as it was", () => {
  expect(stepsReminded([{ plan: OPEN }, ...Array(4).fill({})])).toEqual([]);
});

test("The reminder lands on the latest results, so the next call is the first one sent it", () => {
  const entries = job([{ plan: OPEN }, ...Array(5).fill({})]);
  expect(planReminderPlaces(entries)).toEqual([entries.length - 1]);
});

test("Ticked as the job goes: never reminded", () => {
  const steps: Step[] = Array.from({ length: 30 }, (_, index) =>
    index % 4 === 0 ? { plan: OPEN } : {},
  );
  expect(stepsReminded(steps)).toEqual([]);
});

test("An update starts the count again, and a plan that stays stale earns a second reminder only after the next update", () => {
  const steps: Step[] = [
    { plan: OPEN },
    ...Array(7).fill({}),
    { plan: OPEN },
    ...Array(6).fill({}),
  ];
  expect(stepsReminded(steps)).toEqual([6, 14]);
});

test("Every step done, or every step failed or done: nothing left to tick, never reminded", () => {
  expect(stepsReminded([{ plan: DONE }, ...Array(10).fill({})])).toEqual([]);
  expect(
    stepsReminded([
      { plan: plan("completed", "failed", "completed") },
      ...Array(10).fill({}),
    ]),
  ).toEqual([]);
});

test("No plan, or a refused one with no steps: never reminded", () => {
  expect(stepsReminded(Array(20).fill({}))).toEqual([]);
  expect(
    stepsReminded([{ plan: { steps: [] } }, ...Array(10).fill({})]),
  ).toEqual([]);
});

test("A plan sent as JSON text, as a provider's call arguments arrive, counts the same", () => {
  const steps: Step[] = [{ plan: JSON.stringify(OPEN) }, ...Array(5).fill({})];
  expect(stepsReminded(steps)).toEqual([6]);
});

test("The person speaking starts a new job: an old turn's plan is never reminded in the next", () => {
  const entries: PlanReminderEntry[] = [
    ...job([{ plan: OPEN }, ...Array(3).fill({})]),
    { kind: "model", calls: false, plans: [] },
    ...job(Array(10).fill({})),
  ];
  expect(planReminderPlaces(entries)).toEqual([]);
});

test("Never between the results and the person's own next words", () => {
  const entries: PlanReminderEntry[] = [
    ...job([{ plan: OPEN }, ...Array(5).fill({})]),
    { kind: "person" },
  ];
  expect(planReminderPlaces(entries)).toEqual([]);
});

test("A step that writes a line and then calls, in two messages, is one step", () => {
  const entries: PlanReminderEntry[] = [{ kind: "person" }];
  entries.push(
    { kind: "model", calls: true, plans: [OPEN] },
    { kind: "result" },
  );
  for (let step = 0; step < 5; step += 1)
    entries.push(
      { kind: "model", calls: false, plans: [] },
      { kind: "model", calls: true, plans: [] },
      { kind: "result" },
    );
  expect(planReminderPlaces(entries)).toEqual([entries.length - 1]);
});

test("Both reminders on the same results are one note", () => {
  const at = remindersAt([
    { places: [3, 9], text: "Say a line." },
    { places: [9], text: "Tick the plan." },
  ]);
  expect([...at]).toEqual([
    [3, "Say a line."],
    [9, "Say a line. Tick the plan."],
  ]);
});
