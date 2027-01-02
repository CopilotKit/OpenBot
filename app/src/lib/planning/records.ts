import type { GoalMeasure } from "@/lib/api/generated/model";
import type { ResponsibilityRecord } from "@/lib/responsibilities";
import { conversationOpens, type RoutineRecord } from "@/lib/routines/queries";
import { scheduleWords, WAITING_STATUS } from "@/lib/routines/words";

/*
 * A ROUTINE'S OR A GOAL'S ONE LINE, as the side panel's Routines and Goals tabs and its detail pages
 * say it. One fact, the one worth knowing first, in this order:
 *
 *   Waiting for your decision > Running now > Conversation deleted > Couldn't finish the last run >
 *   Completed > Paused > when it starts.
 *
 * Read from what the server says of the record (its last run, its conversation, its status), never
 * worked out from a list of runs.
 */

/** A routine or a goal, as one row of the panel. */
export type PlanRecord =
  | { kind: "routine"; id: string; botId: string; routine: RoutineRecord }
  | {
      kind: "goal";
      id: string;
      botId: string;
      goal: ResponsibilityRecord;
      /** The routines that start it, which are its schedules and not rows of their own. */
      schedules: RoutineRecord[];
    };

/** Whether a run of it is under way now. A routine's open last run has no status yet. */
export function recordRunning(record: PlanRecord): boolean {
  if (record.kind === "goal") return record.goal.running === true;
  const last = record.routine.lastRun;
  return last !== null && (last.status === null || last.status === "running");
}

/** Whether it is on: a routine switched on, a goal active. */
export function recordOn(record: PlanRecord): boolean {
  return record.kind === "routine"
    ? record.routine.enabled
    : record.goal.status === "active";
}

/**
 * Whether a run of it waits on the person, where they answer it, and how many of its times were
 * skipped meanwhile. Read from the routine's `waiting`, which a later skipped or Run now run doesn't
 * hide; from a server that predates it, a last run that waits, answered in the routine's own
 * conversation. Null when nothing waits.
 *
 * FOUND 1 JAN 2027: a routine skips its times while its run waits (cron's overlap rule), so its
 * newest run became a skipped one, and the row read "Skipped" or its schedule: nothing about the
 * question that was waiting.
 */
export function recordWaiting(
  record: PlanRecord,
): { conversationId: string | null; skippedRuns: number } | null {
  if (record.kind !== "routine") return null;
  const { routine } = record;
  if (routine.waiting)
    return {
      conversationId: routine.waiting.conversationId,
      skippedRuns: routine.waiting.skippedRuns,
    };
  if (routine.lastRun?.status !== WAITING_STATUS) return null;
  return {
    conversationId: conversationOpens(routine) ? routine.conversation.id : null,
    skippedRuns: 0,
  };
}

function waiting(record: PlanRecord): boolean {
  return recordWaiting(record) !== null;
}

/** "2 runs skipped": a waiting routine's times skipped meanwhile, said the same on Routines and Inbox. */
export function skippedRunsWords(skippedRuns: number): string {
  return `${skippedRuns} ${skippedRuns === 1 ? "run" : "runs"} skipped`;
}

/** "Waiting for your decision", with how many of its times were skipped meanwhile. */
export function waitingFact(skippedRuns: number): string {
  if (skippedRuns <= 0) return "Waiting for your decision";
  return `Waiting for your decision · ${skippedRunsWords(skippedRuns)}`;
}

/** A routine's last run failed. A goal says what its newest run said, not how it ended. */
function failedLast(record: PlanRecord): boolean {
  return (
    record.kind === "routine" && record.routine.lastRun?.status === "failed"
  );
}

/** Whether its conversation was deleted. */
export function conversationGone(record: PlanRecord): boolean {
  return record.kind === "routine" && record.routine.conversation.gone;
}

/** When a goal starts: the schedule of each routine that runs it, else when the person asks. */
export function goalWhen(
  goal: ResponsibilityRecord,
  schedules: readonly RoutineRecord[],
  localZone?: string,
): string {
  const on = schedules.filter((routine) => routine.enabled);
  if (on.length === 1 && on[0]) return scheduleWords(on[0], localZone);
  if (on.length > 1) return `${on.length} schedules`;
  if (goal.subscriptions.length > 0)
    return goal.subscriptions.length === 1
      ? "When an event arrives"
      : `${goal.subscriptions.length} events`;
  return schedules.length > 0 ? "Schedule off" : "When you ask";
}

/** The row's one line: the first fact worth knowing, in the order above. */
export function recordFact(record: PlanRecord, localZone?: string): string {
  const waits = recordWaiting(record);
  if (waits) return waitingFact(waits.skippedRuns);
  if (recordRunning(record)) return "Running now";
  if (conversationGone(record)) return "Conversation deleted";
  if (failedLast(record)) return "Couldn't finish the last run";
  if (record.kind === "goal" && record.goal.status === "completed")
    return "Completed";
  if (!recordOn(record)) return "Paused";
  return record.kind === "goal"
    ? goalWhen(record.goal, record.schedules, localZone)
    : scheduleWords(record.routine, localZone);
}

/** Whether its line is one to stop for: a deleted conversation, or a last run that couldn't finish. */
export function recordWarns(record: PlanRecord): boolean {
  return (
    !waiting(record) &&
    !recordRunning(record) &&
    (conversationGone(record) || failedLast(record))
  );
}

/**
 * A goal's progress as numbers: how far it is (`current`) toward what counts as success (`target`),
 * in the unit the Bot gave ("%", "signups"; none for a bare count). The goal's `measure`, which a
 * newer server sends beside `progress` (that stays the Bot's words) and an older one leaves out. A
 * goal without it, or with numbers that can't be drawn, has no measure: its row says its words and
 * draws no bar.
 */
export function goalMeasure(goal: ResponsibilityRecord): GoalMeasure | null {
  const sent = goal.measure;
  if (!sent) return null;
  const { current, target, unit } = sent;
  if (!Number.isFinite(current)) return null;
  if (!Number.isFinite(target) || target <= 0) return null;
  return { current, target, unit: unit?.trim() || null };
}

/** How full its bar is, 0 to 100. */
export function measureFilled(measure: GoalMeasure): number {
  return Math.max(0, Math.min(100, (measure.current * 100) / measure.target));
}

/** "14.2% · Target 16%" for a rate; "4,400 of 5,000 signups" for anything counted. */
export function measureLine(measure: GoalMeasure, locale?: string): string {
  const number = (value: number) => value.toLocaleString(locale);
  if (measure.unit === "%")
    return `${number(measure.current)}% · Target ${number(measure.target)}%`;
  const counted = `${number(measure.current)} of ${number(measure.target)}`;
  return measure.unit ? `${counted} ${measure.unit}` : counted;
}

/**
 * Whether a goal's row draws its progress: it has a measure and is active, and nothing it says first
 * (running, completed, paused, a deleted conversation, a last run that couldn't finish) stands in the
 * way, as the design draws it only for an active goal with nothing else to say.
 */
export function showsMeasure(record: PlanRecord): GoalMeasure | null {
  if (record.kind !== "goal") return null;
  if (recordMark(record) !== "goal" || recordWarns(record)) return null;
  return goalMeasure(record.goal);
}

/** The mark a row starts with. */
export type RecordMark = "running" | "done" | "paused" | "goal" | "routine";

export function recordMark(record: PlanRecord): RecordMark {
  if (recordRunning(record)) return "running";
  if (record.kind === "goal" && record.goal.status === "completed")
    return "done";
  if (!recordOn(record)) return "paused";
  return record.kind;
}

/**
 * The person's routines and goals as rows, for one Bot or (no `botId`) every Bot: a routine that runs
 * a goal is one of that goal's schedules, not a row of its own, unless its goal isn't in the goals
 * read. Running first, then those that are on, each kind in its own read's order, routines first.
 */
export function planRecords({
  routines,
  goals,
  botId,
}: {
  routines: readonly RoutineRecord[];
  goals: readonly ResponsibilityRecord[];
  botId?: string;
}): PlanRecord[] {
  const mine = <T extends { botId: string }>(rows: readonly T[]) =>
    rows.filter((row) => botId === undefined || row.botId === botId);
  const goalIds = new Set(goals.map((goal) => goal.id));
  const rows: PlanRecord[] = [
    ...mine(routines)
      .filter((routine) => !routine.goalId || !goalIds.has(routine.goalId))
      .map(
        (routine): PlanRecord => ({
          kind: "routine",
          id: routine.id,
          botId: routine.botId,
          routine,
        }),
      ),
    ...mine(goals).map(
      (goal): PlanRecord => ({
        kind: "goal",
        id: goal.id,
        botId: goal.botId,
        goal,
        schedules: routines.filter((routine) => routine.goalId === goal.id),
      }),
    ),
  ];
  return rows
    .map((row, index) => ({ row, index }))
    .sort(
      (a, b) =>
        Number(recordRunning(b.row)) - Number(recordRunning(a.row)) ||
        Number(recordOn(b.row)) - Number(recordOn(a.row)) ||
        a.index - b.index,
    )
    .map(({ row }) => row);
}

/** How many goals are active and not completed: the Goals tab's "2 active". */
export function activeGoals(records: readonly PlanRecord[]): number {
  return records.filter(
    (record) => record.kind === "goal" && record.goal.status === "active",
  ).length;
}

/** The record's title: a routine's own title, else what it does. */
export function recordTitle(record: PlanRecord): string {
  if (record.kind === "goal") return record.goal.title;
  return (
    record.routine.title ??
    (record.routine.goalId ? "Runs a goal" : record.routine.instruction)
  );
}
