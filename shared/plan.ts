import { z } from "zod";
import { UPDATE_PLAN_TOOL } from "./plan-reminder";

/**
 * The checklist a Bot keeps of a long job, which the person watches fill in as the job runs.
 *
 * The server holds the tool and answers it at once, writing nothing: the plan lives in the
 * conversation's own messages, as each call's arguments. The app draws the turn's latest plan as one
 * checklist, open while the turn runs and folded with the rest of the work once the answer is in
 * (app/src/lib/copilot/plan-tool.tsx).
 *
 * WHY A TOOL. A Bot that writes its steps down and ticks them off keeps track of a long job: it does
 * not stop at step three of five and say it is done. And the person sees where it is, rather than a
 * column of steps with no end in sight.
 *
 * WHAT IT COSTS, AND THE RULES THAT KEEP IT SMALL. Its description rides on every request, and each
 * update is a call the model writes. So the description keeps it to jobs of three or more steps, a
 * short list in a few words a step, the whole list on each update, and updates made beside the
 * job's next call rather than as a step of their own.
 *
 * KEPT CURRENT AS THE JOB GOES. A model left to itself can tick every step at the end, so the
 * description says to tick each one as it is done, and a Bot that leaves its plan untouched for a
 * stretch is reminded of it (plan-reminder.ts).
 */

// Named in plan-reminder.ts, which the engines' images copy alone; read from here everywhere else.
export { UPDATE_PLAN_TOOL };

export const PLAN_STEP_STATUSES = [
  "pending",
  "in_progress",
  "completed",
  "failed",
] as const;

export type PlanStepStatus = (typeof PLAN_STEP_STATUSES)[number];

export type PlanStep = { step: string; status: PlanStepStatus };

/** The most steps a plan holds: a longer list is a job to break up, not a checklist to read. */
export const MAX_PLAN_STEPS = 8;

/** What the Bot sends. Strict, so a misspelt field is refused and the Bot says it again properly. */
export const planParameters = z
  .object({
    steps: z
      .array(
        z
          .object({
            step: z
              .string()
              .trim()
              .min(1)
              .max(120)
              .describe(
                'The step, in a few words the person would use: "Read the customer emails", "Draft a reply to each".',
              ),
            status: z
              .enum(PLAN_STEP_STATUSES)
              .describe(
                "pending: not started. in_progress: the one you are on. completed: done. failed: you could not do it.",
              ),
          })
          .strict(),
      )
      .min(2)
      .max(MAX_PLAN_STEPS)
      .describe("The whole plan, in order, every time: not only what changed."),
  })
  .strict();

export const UPDATE_PLAN_TOOL_DESCRIPTION = [
  "Keep a short checklist of a long job, which the person sees fill in while you work.",
  "Use it only for a job of three or more distinct steps, such as reading several things and then writing from them. Never for a question you can answer in one or two steps.",
  "Send the whole list each time, 2 to 8 steps of a few words each. Mark the step you are on in_progress, one at a time; each finished step completed; and a step you could not do failed, then say why in your answer.",
  "Send the plan with your first calls, in the same step. Then keep it current as you go: the moment a step is done, mark it completed and the next one in_progress, in the same step as your next call, never as a step of its own. Never save the ticks for the end.",
  "You need not tick the last step before you answer: once you have answered, every step still open is shown done. So a step you could not do is marked failed beside your last call.",
  "Do not repeat the list in your words: the person can see it.",
].join(" ");

/** The answer to an accepted plan: short, since it is read back on every later step of the run. */
export const PLAN_SAVED = "Plan updated. Carry on.";

/**
 * A plan's steps, from a call's arguments as the conversation keeps them: an object, or its JSON as
 * text. Tolerant, for a plan still arriving: a step with no words yet is left out, an unknown status
 * reads as pending. Null when there is no list at all.
 */
export function readPlan(args: unknown): PlanStep[] | null {
  let value = args;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (typeof value !== "object" || value === null) return null;
  const steps = (value as { steps?: unknown }).steps;
  if (!Array.isArray(steps)) return null;
  const read: PlanStep[] = [];
  for (const entry of steps) {
    if (typeof entry !== "object" || entry === null) continue;
    const { step, status } = entry as { step?: unknown; status?: unknown };
    if (typeof step !== "string" || step.trim() === "") continue;
    read.push({
      step: step.trim(),
      status: (PLAN_STEP_STATUSES as readonly unknown[]).includes(status)
        ? (status as PlanStepStatus)
        : "pending",
    });
  }
  return read;
}
