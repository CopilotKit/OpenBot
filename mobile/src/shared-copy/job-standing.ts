/**
 * Written by scripts/generate-mobile-shared.ts from shared/job-standing.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * WHERE A JOB STANDS, BY ONE RULE, IN THE WEB APP AND ON THE PHONE: at work, waiting on the person,
 * held by them, or how it ended. Every surface that shows a job reads this (its card, its row in the
 * chat that handed it out, the task lists, Inbox, the phone's Tasks tab), so no screen says a job is
 * working that another says the person took over.
 *
 * Read by the job's state (`Task.jobState`, and a task's entry on the Tasks list) where the server
 * says one this app knows. An older server says none, and a newer one may say a state this app
 * doesn't know: both are read by the task's status, as before. The status keeps saying `working` for
 * a held job, so an app that reads no job state shows it as it always has.
 *
 * FOUND IN 1.5: a job the person took over read held in its subthread and on its row in the main
 * chat, and "Working" on the task list, in Inbox and on the phone, which read its status.
 */
import { WAITING_WORDS } from "./inbox-words";

/** The job states this app knows (`TaskJobState`), in the order a job moves through them. */
export const JOB_STATES = [
  "accepted",
  "at_work",
  "waiting_for_you",
  "held",
  "succeeded",
  "failed",
  "stopped",
] as const;
export type KnownJobState = (typeof JOB_STATES)[number];

/**
 * Where a job stands: working, waiting on the person (`needs`), held by the person who took it over,
 * done, couldn't finish (`failed`), stopped by the person, or stopped by OpenBot before its Bot
 * finished (`stopped_short`: a reply carries it on).
 */
export type JobStanding =
  | "working"
  | "needs"
  | "held"
  | "done"
  | "failed"
  | "stopped"
  | "stopped_short";

/** As much of a task, or a Tasks list entry, as where its job stands is read from. */
export type JobLike = {
  status?: string;
  stoppedAt?: string | null;
  jobState?: string | null;
};

/** A held job, in a word or two, wherever it is shown: the person's own doing, never a stop. */
export const JOB_HELD_WORD = "You took over";

/** The job's state, when its server says one this app knows; undefined otherwise. */
export function jobStateOf(
  task: { jobState?: string | null } | null | undefined,
): KnownJobState | undefined {
  const said = task?.jobState;
  return JOB_STATES.find((known) => known === said);
}

/**
 * Whether a job is held by the person who took it over. Said only by the job's state: a Tasks-list
 * entry's `state`, `ask` and `waitingOn` read as any job at work, and a server that predates
 * `jobState` on the entry sends none, so the entry then reads as before.
 */
export function jobHeld(
  task: { jobState?: string | null } | null | undefined,
): boolean {
  return jobStateOf(task) === "held";
}

/**
 * What an In progress entry says in place of the time: that the person took it over, or what its
 * Bot is on (`WAITING_WORDS`, by the entry's `waitingOn`). Empty for a word a newer server sends.
 */
export function inProgressNote(entry: {
  waitingOn?: string | null;
  jobState?: string | null;
}): string {
  if (jobHeld(entry)) return JOB_HELD_WORD;
  return entry.waitingOn ? (WAITING_WORDS[entry.waitingOn] ?? "") : "";
}

/** Where the job stands (`JobStanding`), by its job state, else by its status. */
export function jobStanding(task: JobLike | null | undefined): JobStanding {
  switch (jobStateOf(task)) {
    case "accepted":
    case "at_work":
      return "working";
    case "waiting_for_you":
      return "needs";
    case "held":
      return "held";
    case "succeeded":
      return "done";
    case "failed":
      return "failed";
    case "stopped":
      // OpenBot's stop says why in the status (`stopped`); the person's is `failed` with `stoppedAt`.
      return task?.status === "stopped" ? "stopped_short" : "stopped";
    case undefined:
      break;
  }
  switch (task?.status) {
    case "needs_input":
      return "needs";
    case "failed":
      return task.stoppedAt ? "stopped" : "failed";
    case "ready_for_review":
    case "resolved":
      return "done";
    case "stopped":
      return "stopped_short";
    default:
      return "working";
  }
}
