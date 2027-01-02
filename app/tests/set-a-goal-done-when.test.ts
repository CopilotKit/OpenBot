import { describe, expect, test } from "bun:test";
import { CreateGoalBody } from "@/lib/api/generated/goals/goals.zod";
import { DONE_WHEN_NEEDED, setGoalRules } from "@/lib/planning/goal-rules";
import {
  NEW_CONVERSATION,
  ROUTINE_FORM_DEFAULTS,
  type RoutineFormValues,
} from "@/lib/routines/form";
import { planRoutine } from "@/lib/routines/plan";
import { brokenRules } from "@/lib/routines/rules";

/**
 * Done when on Set a goal: required in the new design's dialog (the design's `makeRoutine` with
 * `forceGoal`), and nowhere else. The old design's New routine page, the API and the Bot tools keep
 * it optional, so a Bot or a released app that leaves it out still makes its goal. The dialog's
 * refusal, through the real form, is in planning-panel.test.tsx.
 */
const answers = (over: Partial<RoutineFormValues>): RoutineFormValues => ({
  ...ROUTINE_FORM_DEFAULTS,
  agentId: "growth",
  channelId: NEW_CONVERSATION,
  instruction: "Grow monthly signups to 5,000.",
  ...over,
});

describe("Done when on Set a goal", () => {
  test("the new design's Set a goal refuses a goal on a schedule without it", () => {
    for (const doneWhen of ["", "   ", "\n"])
      expect(setGoalRules(answers({ doneWhen }))).toEqual({
        doneWhen: DONE_WHEN_NEEDED,
      });
    expect(
      setGoalRules(answers({ doneWhen: "5,000 signups in a month." })),
    ).toEqual({});
  });

  test("it asks nothing of Only tell you, or of a start the design leaves optional", () => {
    expect(setGoalRules(answers({ does: "tell" }))).toEqual({});
    expect(setGoalRules(answers({ starts: "now" }))).toEqual({});
    expect(
      setGoalRules(answers({ starts: "event", eventType: "issues.opened" })),
    ).toEqual({});
  });

  test("the old design's form, the API and the Bot tools still make a goal without it", () => {
    // The old New routine page holds the answers to these rules only: no Done when among them.
    const now = answers({ starts: "now" });
    expect(brokenRules(now, true, [])).toEqual({});
    const plan = planRoutine(now, "UTC");
    expect(plan.kind).toBe("goal");
    if (plan.kind !== "goal") return;
    expect(plan.goal.successCriteria).toBe("");
    // createGoal, as the API describes it to apps and Bot tools: Done when may be left out.
    const { successCriteria: _left, ...withoutIt } = {
      ...plan.goal,
      conversationId: "conv_goal",
    };
    const parsed = CreateGoalBody.safeParse(withoutIt);
    expect(parsed.success).toBe(true);
    expect(parsed.data?.successCriteria).toBe("");
  });
});
