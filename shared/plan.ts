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
 * update is a call the model writes. So the description keeps it to long jobs, a short list in a few
 * words a step, the whole list on each update, and updates made beside the job's next call rather
 * than as a step of their own.
 *
 * A LONG JOB ONLY, NEVER A SHORT TASK (harness round, decision 1, 15 Dec 2026). This said to plan "a
 * job of three or more distinct steps", Claude Code's old TodoWrite line, so a task as short as
 * finding an email, drafting a reply and posting a note was told to keep a checklist. The leaders
 * have moved off that (read 15 Dec 2026): Claude Code leaves its task tools out on current models,
 * saying "On newer models, Claude keeps track of multi-step work without a written checklist", and
 * keeps them only for background and cloud sessions (code.claude.com/docs/en/tools-reference);
 * Codex made `update_plan` opt-in (openai/codex#41744, 31 Aug 2026) and its prompt says not to plan
 * simple work or pad it with filler steps; Cursor and Gemini CLI keep their to-do lists for complex
 * tasks. David kept the checklist a person watches on a long job, so the tool stays, and its
 * description says first that a task of a few steps, across several apps or not, gets none, and that
 * a plan is for a long job of four or more parts. Four, not five: measured live on Claude Opus 5.5
 * (15 Dec 2026), a job of four parts (three emails read, replied to, posted about, and a document of
 * actions) took ten steps and kept a four-step checklist, which is the long work the person should
 * still see; a task of three parts (find an email, reply, post a note) took three to five steps and
 * kept none, before and after. The same words reach every Bot, built-in or connected, since every
 * one is offered this tool from here.
 *
 * KEPT CURRENT AS THE JOB GOES, ONLY BESIDE A REAL CALL. A model left to itself can tick every step
 * at the end, so the description says to tick each one as it is done. It used to add a reminder from
 * the harness after five steps with the plan untouched; Claude Code sends none on current models
 * (plan-reminder.ts), so that was dropped (12 Dec 2026), and the description says once, in one
 * sentence, that an update goes only beside a real call, never as a step of its own.
 *
 * THE LEADERS' STATUSES, AND NO FAILED. FOUND IN THE PARITY RUNS (PX-51, 2026-12-12): a Bot posted
 * all six messages it was asked for, then sent its last plan with "Read transcripts and select
 * meetings" marked failed, because five recordings had no usable transcript. The job was done; the
 * checklist said "2 of 3 done" with a red cross on a step that was. The plan offered failed for "a
 * step you could not do", and the model read a step done with a gap as one. Claude Code's todo list
 * and Codex's plan have pending, in_progress and completed (Codex's prompt asks every item completed
 * or cancelled by the end); Cursor's and Gemini CLI's add cancelled. None has failed: a step is done,
 * or it was not done at all and is cancelled, and what went short is said in the answer. A plan with
 * failed is refused with the statuses it can send.
 *
 * CANCELLED IS NEEDED HERE because a job that ends on the Bot's answer has its open steps drawn done
 * (app/src/components/channels/plan-turns.ts), so the Bot need not spend a step on the last tick. A
 * step it did not do must say so, and cancelled is the one status that drawing leaves as it is.
 *
 * A PLAN ALREADY IN A CONVERSATION STILL READS AS IT WAS SENT. Plans written before this kept failed
 * in their arguments, and a conversation keeps them; they are drawn as they were (`PLAN_STEP_STATUSES_DRAWN`).
 */

// Named in plan-reminder.ts, which the engines' images copy alone; read from here everywhere else.
export { UPDATE_PLAN_TOOL };

/** The statuses a Bot sends. */
export const PLAN_STEP_STATUSES = [
  "pending",
  "in_progress",
  "completed",
  "cancelled",
] as const;

/**
 * The statuses a plan in a conversation can hold: what a Bot sends now, and failed, which plans sent
 * before it was taken out still hold.
 */
export const PLAN_STEP_STATUSES_DRAWN = [
  ...PLAN_STEP_STATUSES,
  "failed",
] as const;

export type PlanStepStatus = (typeof PLAN_STEP_STATUSES_DRAWN)[number];

export type PlanStep = { step: string; status: PlanStepStatus };

/** The most steps a plan holds: a longer list is a job to break up, not a checklist to read. */
export const MAX_PLAN_STEPS = 8;

function planOf<const S extends readonly [string, ...string[]]>(
  statuses: S,
  said: string,
) {
  const status = z.enum(statuses);
  return z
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
              status: said ? status.describe(said) : status,
            })
            .strict(),
        )
        .min(2)
        .max(MAX_PLAN_STEPS)
        .describe(
          "The whole plan, in order, every time: not only what changed.",
        ),
    })
    .strict();
}

/** What the Bot sends. Strict, so a misspelt field is refused and the Bot says it again properly. */
export const planParameters = planOf(
  PLAN_STEP_STATUSES,
  "pending: not started. in_progress: the one you are on. completed: done. cancelled: not done at all; say why in your answer.",
);

/**
 * A whole plan as a conversation holds it, a plan sent before failed was taken out included: what
 * the app draws, never what a Bot is offered.
 */
export const planAsHeld = planOf(PLAN_STEP_STATUSES_DRAWN, "");

export const UPDATE_PLAN_TOOL_DESCRIPTION = [
  "Keep a short checklist of a long job, which the person sees fill in while you work.",
  "Most tasks need no plan: never use it for a question, a lookup, or a task of a few steps, even across several apps. Use it only for a long job of four or more distinct parts, such as working through a list one by one, research across many sources, or building several documents. No filler steps.",
  "Send the whole list each time, 2 to 8 steps of a few words each. Mark the step you are on in_progress, one at a time, and each finished step completed.",
  "Send it only beside a real call, never as a step of its own: with your first calls, then, the moment a step is done, marked completed and the next one in_progress in the same step as your next call. Never save the ticks for the end.",
  "A step is done when what it was for is done, even if some of what it covered was missing: mark it completed and say what was missing in your answer. Mark a step cancelled only if you did not do it at all, and say why in your answer.",
  "You need not tick the last step before you answer: once you have answered, every step still pending or in_progress is shown done.",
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
      status: (PLAN_STEP_STATUSES_DRAWN as readonly unknown[]).includes(status)
        ? (status as PlanStepStatus)
        : "pending",
    });
  }
  return read;
}
