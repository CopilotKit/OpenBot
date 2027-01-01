import type { ReactNode } from "react";
import {
  TriggerStartRows,
  TriggerStartsAdd,
} from "@/components/plan-admin/goal-trigger-starts";
import { useGoalTriggers } from "@/components/responsibilities/use-goal-reads";
import type { ResponsibilityRecord } from "@/lib/responsibilities";

/*
 * MOUNT POINT FOR A GOAL'S OTHER STARTS, in its view in the plan panel (`record-detail.tsx`, under
 * Starts). The goal's schedules are drawn there already. What else starts a goal, its triggers and its
 * app-event starts, and the button that adds a trigger (the design's Trigger beside Starts), are drawn
 * by the goal triggers work (plan-admin/goal-trigger-starts.tsx).
 */

/** Beside the Starts heading: the buttons that add a start to the goal. */
export function GoalStartsAdd(props: {
  goal: ResponsibilityRecord;
}): ReactNode {
  return <TriggerStartsAdd goal={props.goal} />;
}

/** Under the goal's schedules: its triggers and app-event starts, each a row. */
export function GoalTriggerStarts(props: {
  goal: ResponsibilityRecord;
}): ReactNode {
  return <TriggerStartRows goal={props.goal} />;
}

/**
 * Whether the goal has a start other than a schedule: an app event it is subscribed to, or a
 * trigger. Undefined while that isn't known yet (its triggers not read, or not readable). The Starts
 * note reads it, so "Run this goal when you ask" is said only of a goal that has no start at all.
 * Its triggers are the same read as the rows above (`useGoalTriggers`), so it asks nothing more.
 */
export function useGoalOtherStarts(
  goal: ResponsibilityRecord,
): boolean | undefined {
  const triggers = useGoalTriggers(goal.id);
  if (goal.subscriptions.length > 0) return true;
  return triggers.data ? triggers.data.length > 0 : undefined;
}
