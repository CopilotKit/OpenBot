/*
 * NO LONGER SENT (12 Dec 2026). Claude Code, the standard for this harness, sends no plan reminder on
 * current models: it offers no task tool on Opus 5.5 ("only on Opus 4.7, Sonnet 4.6, Haiku 4.5, and
 * earlier", code.claude.com/docs/en/tools-reference), and none of its transcripts on this project's
 * machine since 19 Nov holds one. So no engine calls `planReminderPlaces` any more; the plan tool's
 * description says once that an update goes only beside a real call (plan.ts). `PLAN_REMINDER`,
 * `STALE_PLAN_STEPS` and `planReminderPlaces` stay exported only so a server built against this file
 * before it stopped calling them still compiles; remove them once no server imports them.
 * `UPDATE_PLAN_TOOL` and `remindersAt` are still used.
 *
 * A PLAN LEFT AS IT WAS WRITTEN: THE REMINDER A BOT WAS SENT WHEN ITS CHECKLIST STOPPED MOVING.
 *
 * FOUND ON OPENBOT CLOUD (2026-12-08). A Bot on Claude Opus 5.5 wrote a six-step plan for a 16-minute
 * job, worked through all of it in 33 steps without sending the plan again, and ticked all six at
 * once in its last step. The person watched "0 of 6 done" the whole time. The app draws every update
 * as it arrives; the Bot never sent one. The description asked for updates beside the next call, and
 * nothing noticed when the Bot stopped making them.
 *
 * WHAT THE LEADERS DO. Claude Code's TodoWrite tells the model to "Update task status in real-time as
 * you work" and "Mark tasks complete IMMEDIATELY after finishing (don't batch completions)", and
 * Claude Code adds a system reminder when the list "hasn't been used recently". Codex tells its model
 * to mark a step completed "before moving on to the next step". Gemini CLI marks a step in progress
 * "just prior to beginning work on" it. So: that rule in the tool's description (plan.ts), and a
 * reminder from the harness when the plan goes stale (here).
 *
 * THE RULE. A step that calls tools and leaves the plan as it was is a stale step, while the plan has
 * a step not yet done. After five in a row, the next model call is sent the reminder right after the
 * fifth step's results, once per stale stretch: an update starts the count again. The person speaking
 * ends the job's plan, as the app's checklist ends there. Placed as the progress reminder is, in the
 * same place on every call, so the prompt cache holds and it never reads as a stream of injected
 * text. Only in what the model is sent: never in the conversation, its events or what the person sees.
 *
 * Shared by every engine that reminds (the server's built-in Bots, the LangGraph TypeScript engine,
 * the Mastra engine), each reading its own messages as `PlanReminderEntry`s. No imports, so an
 * engine's image copies it alone.
 */

/** The plan tool's name (plan.ts, which reads it from here). */
export const UPDATE_PLAN_TOOL = "update_plan";

/** Stale steps in a row before the reminder: the progress reminder's count, for the same reason. */
export const STALE_PLAN_STEPS = 5;

export const PLAN_REMINDER =
  "Your plan hasn't been updated in a while. If you've finished a step or moved on to the next, send the plan again with them marked, in the same step as your next call.";

/** One message of a conversation, as the plan reminder reads it. */
export type PlanReminderEntry =
  /** The person's own words: a new job, and a new plan. */
  | { kind: "person" }
  /** One of the model's messages: the plans among its calls (their arguments), and whether it called anything. */
  | { kind: "model"; plans: readonly unknown[]; calls: boolean }
  /** A tool's result. */
  | { kind: "result" }
  /** Anything else: instructions, a note from the app. */
  | { kind: "other" };

/**
 * The statuses of a plan's steps, from a call's arguments as an object or its JSON. Null when there
 * is no list of steps.
 */
function statusesOf(args: unknown): string[] | null {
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
  if (!Array.isArray(steps) || steps.length === 0) return null;
  return steps.map((step) =>
    typeof step === "object" && step !== null
      ? String((step as { status?: unknown }).status ?? "pending")
      : "pending",
  );
}

/** A step is left while it is pending or in progress: completed, cancelled and failed are over. */
function unfinished(statuses: readonly string[] | null): boolean {
  return (
    statuses?.some(
      (status) => status === "pending" || status === "in_progress",
    ) ?? false
  );
}

/**
 * Where plan reminders go: the index of each message a reminder follows, the last result of the step
 * that ended a stale stretch. The model's messages in a row are one step. Never between results and
 * the person's own next words, and only after results.
 */
export function planReminderPlaces(
  entries: readonly PlanReminderEntry[],
): number[] {
  type Unit = {
    kind: PlanReminderEntry["kind"];
    last: number;
    plans: unknown[];
    calls: boolean;
  };
  const units: Unit[] = [];
  for (const [index, entry] of entries.entries()) {
    const previous = units.at(-1);
    if (entry.kind === "model" && previous?.kind === "model") {
      previous.plans.push(...entry.plans);
      previous.calls ||= entry.calls;
      previous.last = index;
      continue;
    }
    units.push({
      kind: entry.kind,
      last: index,
      plans: entry.kind === "model" ? [...entry.plans] : [],
      calls: entry.kind === "model" && entry.calls,
    });
  }
  const places: number[] = [];
  let plan: string[] | null = null;
  let stale = 0;
  let reminded = false;
  /** The step whose results end with a reminder, once they are all in. */
  let due = false;
  for (const [position, unit] of units.entries()) {
    if (due && unit.kind !== "result") {
      const before = units[position - 1];
      if (unit.kind !== "person" && before?.kind === "result")
        places.push(before.last);
      due = false;
    }
    if (unit.kind === "person") {
      plan = null;
      stale = 0;
      reminded = false;
      continue;
    }
    if (unit.kind !== "model" || !unit.calls) continue;
    const sent = unit.plans.length ? statusesOf(unit.plans.at(-1)) : null;
    if (sent) {
      plan = sent;
      stale = 0;
      reminded = false;
      continue;
    }
    if (!unfinished(plan)) continue;
    stale += 1;
    if (stale >= STALE_PLAN_STEPS && !reminded) {
      due = true;
      reminded = true;
    }
  }
  // The latest results: the call about to be made is the first one sent the reminder.
  const latest = units.at(-1);
  if (due && latest?.kind === "result") places.push(latest.last);
  return places;
}

/**
 * Each place a reminder goes, with the words it says there: the progress reminder's and the plan's,
 * one note where both land on the same results.
 */
export function remindersAt(
  reminders: readonly { places: readonly number[]; text: string }[],
): Map<number, string> {
  const at = new Map<number, string>();
  for (const { places, text } of reminders)
    for (const place of places) {
      const said = at.get(place);
      at.set(place, said ? `${said} ${text}` : text);
    }
  return at;
}
