import type { ReactNode } from "react";
import {
  TriggerStartRows,
  TriggerStartsAdd,
} from "@/components/plan-admin/goal-trigger-starts";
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
