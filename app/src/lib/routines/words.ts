import { sayScheduleIn } from "@openbot/shared/scheduled-time";
import type { RunStopReason } from "@/lib/api/generated/model";
import { relativeTime } from "@/lib/relative-time";
import { STOPPED_STATUS, stoppedLabel } from "@/lib/run-stop";
import type { RoutineRecord } from "./queries";

/**
 * How a routine's schedule and last run are said, wherever a routine is drawn: its page, its row,
 * and the line under the Routines box. Here, not in a component, so the routine writes can say when
 * something they made starts without importing a page that imports them.
 */

/** The browser's own time zone, for saying a schedule's only where it differs. */
export function viewerTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return "UTC";
  }
}

/**
 * When a routine starts, as its row says it: the schedule, on its own clock, with its zone named
 * only where this device keeps another (shared/scheduled-time.ts, the one rule every scheduled time
 * follows). "Weekdays at 09:00" in Madrid, read in Madrid, needs no zone; read in New York it is
 * "Weekdays at 09:00 · Central European Time". One an app event starts says its event, on no clock.
 */
export function scheduleWords(
  routine: Pick<RoutineRecord, "schedule" | "timezone"> &
    Partial<Pick<RoutineRecord, "startsOn">>,
  localZone: string = viewerTimeZone(),
): string {
  if (routine.startsOn === "event") return routine.schedule;
  return sayScheduleIn(routine.schedule, {
    zone: routine.timezone,
    device: localZone,
  });
}

/**
 * Whether an event in one of the Bot's apps starts it, not a schedule (Bot admin's routines an app
 * event starts). Such a routine has no next run: its `nextRunAt` holds no time to show, so every
 * screen that says when a routine runs next asks this first. A server from before `startsOn` only
 * has routines on a schedule.
 */
export function startsOnEvent(
  routine: Pick<RoutineRecord, "startsOn">,
): boolean {
  return routine.startsOn === "event";
}

/** What a routine an event starts says where a scheduled one says its next run. */
export const WHEN_AN_EVENT_ARRIVES = "When an event arrives";

/** A run that waits on the person's answer before it goes on. */
export const WAITING_STATUS = "waiting";

/**
 * What the last-run cell says, and in what tone.
 *
 * `lastRun === null` and `lastRun.status === null` are different facts, and saying the wrong one
 * invents news: the first is "this routine has never finished a run," the second is "one is open
 * right now" — which is also what a run stuck open after repeated dispatch failures looks like from
 * here. Neither is a failure, so neither gets the destructive tone; only `status: "failed"` does.
 */
export function lastRunLabel(lastRun: RoutineRecord["lastRun"]): {
  text: string;
  className: string;
} {
  if (lastRun === null)
    return { text: "Hasn't run yet", className: "text-muted-foreground" };
  if (lastRun.status === null)
    return { text: "Running now", className: "text-muted-foreground" };
  const when = lastRun.at ? relativeTime(lastRun.at) : "recently";
  if (lastRun.status === "failed")
    return { text: `Failed ${when}`, className: "text-destructive" };
  if (lastRun.status === "skipped")
    return {
      text: `Skipped ${when}`,
      className: "text-warning",
    };
  // OpenBot stopped it before its Bot finished: not a success, and not a failure either.
  if (lastRun.status === STOPPED_STATUS)
    return { text: `Stopped ${when}`, className: "text-warning" };
  // It waits on the person: an approval, or a run nobody was watching that paused at its limit to
  // ask them whether to keep going. Their move, never a run that finished.
  if (lastRun.status === WAITING_STATUS)
    return { text: "Waiting for you", className: "text-warning" };
  if (lastRun.status === "succeeded")
    return { text: `Ran ${when}`, className: "text-muted-foreground" };
  // An outcome this app doesn't know degrades to a neutral label rather than an invented success.
  return { text: `Finished ${when}`, className: "text-muted-foreground" };
}

/**
 * Whether a routine's last run is one to tell the person about on a list that leaves out a quiet
 * success: it failed, was skipped, OpenBot stopped it, or it waits on them.
 *
 * FOUND IN THE PRODUCT (2026-12-11): a routine paused at its step limit to ask its person read
 * "Finished" on its page and nothing on the Routines list, so nobody knew it was waiting on them.
 */
export function lastRunNeedsYou(status: string | null | undefined): boolean {
  return (
    status === "failed" ||
    status === "skipped" ||
    status === STOPPED_STATUS ||
    status === WAITING_STATUS
  );
}

/**
 * What a run's status means for how it is drawn: under way, worked, failed, needs the person (a
 * skipped or a stopped run), waiting on their answer, or queued.
 */
export type RunTone =
  | "running"
  | "success"
  | "failure"
  | "attention"
  | "waiting"
  | "queued";

const RUN_STATUS: Partial<Record<string, { text: string; tone: RunTone }>> = {
  queued: { text: "Queued", tone: "queued" },
  running: { text: "Running now", tone: "running" },
  succeeded: { text: "Succeeded", tone: "success" },
  failed: { text: "Failed", tone: "failure" },
  skipped: { text: "Skipped", tone: "attention" },
  waiting: { text: "Waiting for you", tone: "waiting" },
};

/**
 * How a routine's or a goal's run says where it stands, on every list of runs. A run OpenBot stopped
 * says why in a few words (`stoppedLabel`), in the tone of what needs the person, and never
 * Succeeded. Null for a status a newer server sends that this app doesn't know: the run's own
 * sentence (`error`) still says what happened.
 */
export function runStatusWords(
  status: string,
  stopReason?: RunStopReason | null,
): { text: string; tone: RunTone } | null {
  if (status === STOPPED_STATUS)
    return { text: stoppedLabel(stopReason), tone: "attention" };
  return RUN_STATUS[status] ?? null;
}
