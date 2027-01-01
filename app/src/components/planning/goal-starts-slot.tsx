import type { ReactNode } from "react";
import type { ResponsibilityRecord } from "@/lib/responsibilities";

/*
 * MOUNT POINT FOR A GOAL'S OTHER STARTS, in its view in the plan panel (`record-detail.tsx`, under
 * Starts). The goal's schedules are drawn there already. What else starts a goal, its triggers and its
 * app-event starts, and the buttons that add a start (the design's Schedule and Trigger beside
 * Starts, `goalStartControls`), are drawn here, by the goal triggers work. Until then both draw
 * nothing.
 */

/** Beside the Starts heading: the buttons that add a start to the goal. */
export function GoalStartsAdd(_props: {
  goal: ResponsibilityRecord;
}): ReactNode {
  return null;
}

/** Under the goal's schedules: its triggers and app-event starts, each a row. */
export function GoalTriggerStarts(_props: {
  goal: ResponsibilityRecord;
}): ReactNode {
  return null;
}
