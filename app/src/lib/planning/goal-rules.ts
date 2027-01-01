import type { RoutineFormValues } from "@/lib/routines/form";
import type { RuleMessages } from "@/lib/routines/rules";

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
