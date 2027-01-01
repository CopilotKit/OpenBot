import { zoneName } from "./shared-copy/tool-name";
import { momentWhen } from "./when";

/** Run history in the words the routine page uses: Running, Succeeded, Failed. */
const RUN_LABELS: Record<string, string> = {
  running: "Running",
  succeeded: "Succeeded",
  failed: "Failed",
  skipped: "Skipped",
  waiting: "Waiting for you",
};
/** A run's status as the tone its words are drawn in (`Text`'s `tone`). */
export type RunTone = "default" | "muted" | "danger" | "success" | "warning";
const RUN_TONES: Record<string, RunTone> = {
  running: "default",
  succeeded: "success",
  failed: "danger",
  skipped: "muted",
  waiting: "warning",
  // OpenBot stopped it before its Bot finished: it needs the person, and it is not a failure.
  stopped: "warning",
};

/**
 * A run OpenBot stopped before its Bot finished, in a few words, by why: the step limit, a Bot that
 * kept repeating itself, or one whose last steps kept turning up nothing new, each in its own words
 * so they agree with the server's sentence under them. A reason a newer server sends that this app
 * doesn't know is a plain stop. The web app's words (app/src/lib/run-stop.ts).
 */
export function stoppedLabel(reason: string | null | undefined): string {
  if (reason === "step_limit") return "Stopped at the step limit";
  if (reason === "repeating") return "Stopped: kept repeating";
  if (reason === "no_progress") return "Stopped: no progress";
  return "Stopped";
}

/**
 * A run's status in words: one OpenBot stopped says why, never Succeeded. Null for one a newer
 * server sends that this app doesn't know.
 */
export function runLabel(
  status: string,
  stopReason?: string | null,
): string | null {
  if (status === "stopped") return stoppedLabel(stopReason);
  return RUN_LABELS[status] ?? null;
}

/** A run's status as a tone, muted for one this app doesn't know. */
export function runTone(status: string | null | undefined): RunTone {
  return (status && RUN_TONES[status]) || "muted";
}

/** The Bot screen's line about a routine's last run. Null when there is none, or its status is unknown. */
export function lastRunLine(
  status: string | null | undefined,
  stopReason?: string | null,
): string | null {
  const label = status ? runLabel(status, stopReason) : null;
  return label ? `Last run: ${label}` : null;
}

/**
 * When a routine runs or ran, as a sentence reads it ("Tomorrow, 9:00 AM"); "Not yet" when it hasn't. On the routine's
 * own clock (`zone`, the one its schedule is kept in), named when the phone keeps another, so its next run and its
 * schedule are one clock (shared/scheduled-time.ts).
 */
export const when = (iso: string | null | undefined, zone?: string | null) =>
  momentWhen(iso, new Date(), zone) || "Not yet";

/** What a routine says it waits on: a routine list row and the routine screen's Active row. */
export type RoutineClock = {
  enabled: boolean;
  nextRunAt?: string | null;
  /** What starts it: an event one has no next run to say (the API's `startsOn`). */
  startsOn?: "schedule" | "event";
  timezone?: string | null;
};

/**
 * When it runs next: Paused, "When an event arrives" for one an app event starts (its kept next run
 * is a placeholder, never a time), else its next run on its own clock.
 */
export function nextRunLine(routine: RoutineClock): string {
  if (!routine.enabled) return "Paused";
  if (routine.startsOn === "event") return "When an event arrives";
  return `Next run ${when(routine.nextRunAt, routine.timezone)}`;
}

/**
 * What starts it, as the routine screen's Schedule row says it: an event in its own words (no clock
 * to name), else the schedule and the clock it is kept on.
 */
export function startsLine(routine: {
  schedule: string;
  timezone: string;
  startsOn?: "schedule" | "event";
}): string {
  return routine.startsOn === "event"
    ? routine.schedule
    : `${routine.schedule}, ${zoneName(routine.timezone)}`;
}
/** What the API says of a run of a routine that waits on its person (`RoutineWaiting`). */
type Waiting = { conversationId: string; skippedRuns: number };

/**
 * Whether a run of it waits on the person, and where they answer it: the API's `waiting`, which a
 * later skipped or Run now run doesn't hide, else (a server from before it) a last run that waits,
 * answered in the routine's own chat. Null when nothing waits.
 */
export function routineWaiting(routine: {
  waiting?: Waiting;
  lastRun?: { status: string | null } | null;
  conversation?: { id: string; gone: boolean };
}): { conversationId: string | null; skippedRuns: number } | null {
  if (routine.waiting)
    return {
      conversationId: routine.waiting.conversationId,
      skippedRuns: routine.waiting.skippedRuns,
    };
  if (routine.lastRun?.status !== "waiting") return null;
  const chat = routine.conversation;
  return {
    conversationId: chat && !chat.gone ? chat.id : null,
    skippedRuns: 0,
  };
}

/** "Waiting for your decision", and how many of its times were skipped meanwhile: the web's words. */
export function waitingLine(waiting: { skippedRuns: number }): string {
  const skipped = waiting.skippedRuns;
  if (skipped <= 0) return "Waiting for your decision";
  return `Waiting for your decision · ${skipped} ${skipped === 1 ? "run" : "runs"} skipped`;
}

/**
 * What a routine's row says under its name: when it runs next (or that it is paused), and its last
 * run only when that wasn't the usual success. A failed last run is the row's alert, in the color
 * of what failed, so it doesn't read as one more gray line. One OpenBot stopped says so and why, in
 * the line, never as a failure. A run waiting on the person comes first: its times are skipped until
 * they answer, so the list never goes quiet about it.
 */
export function routineLines(
  routine: RoutineClock & {
    lastRun?: { status: string | null; stopReason?: string | null } | null;
    waiting?: Waiting;
  },
): { description: string; alert?: string } {
  const waiting = routineWaiting(routine);
  // Said first, never as a failure's alert: it waits on the person, nothing went wrong.
  if (waiting)
    return {
      description: `${waitingLine(waiting)} · ${nextRunLine(routine)}`,
    };
  const status = routine.lastRun?.status;
  const unusual =
    status && status !== "succeeded" && status !== "failed"
      ? lastRunLine(status, routine.lastRun?.stopReason)
      : null;
  return {
    description: [nextRunLine(routine), unusual].filter(Boolean).join(" · "),
    alert: status === "failed" ? "Last run failed" : undefined,
  };
}
