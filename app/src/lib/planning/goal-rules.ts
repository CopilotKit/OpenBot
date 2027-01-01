import type { RoutineFormValues } from "@/lib/routines/form";
import type { RuleMessages } from "@/lib/routines/rules";

/**
 * What a goal's Starts says under its heading, in its view in the plan panel, as the design's goal
 * view says it (`view(g)`): why its starts won't start it while it is complete or paused; else, with
 * no start at all (no schedule, app event or trigger), that it runs when asked. Nothing over starts it
 * has. `has` is undefined while that isn't known, and then nothing is claimed. `shown` is false for a
 * completed goal with no start, whose Starts the design leaves out.
 */
export function goalStartsNote(
  status: string,
  has: boolean | undefined,
): { shown: boolean; note: string | null } {
  if (status === "completed")
    return { shown: has !== false, note: "This goal is complete." };
  if (status === "paused")
    return { shown: true, note: "Resume the goal to use these starts." };
  return {
    shown: true,
    note: has === false ? "Run this goal when you ask, or add a start." : null,
  };
}

/** What Done when says when Set a goal is pressed without it. */
export const DONE_WHEN_NEEDED = "Describe what counts as reaching this goal.";

/**
 * Set a goal's own rule, in the new design: a goal on a schedule says what counts as reaching it, as
 * the design's form asks (prototype `makeRoutine`, `forceGoal`). Only there. The New routine page of
 * the old design, the API and the Bot tools keep Done when optional, so a Bot or a released app that
 * leaves it out still makes its goal (`brokenRules`, `createGoal`'s `successCriteria` default).
 *
 * Nothing for Only tell you, which is never done, or for a start other than a schedule, which the
 * design leaves optional too.
 */
export function setGoalRules(values: RoutineFormValues): RuleMessages {
  if (values.does === "tell" || values.starts !== "schedule") return {};
  return values.doneWhen.trim() ? {} : { doneWhen: DONE_WHEN_NEEDED };
}
