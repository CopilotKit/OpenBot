/**
 * Written by scripts/generate-mobile-shared.ts from shared/job-end.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * WHERE A JOB STANDS, BY THE ONE RULE THE WEB APP AND THE PHONE BOTH READ: under way, at work, ended
 * and how, and whether its end is still where its conversation stands. Each app keeps its own words
 * for a state (shared/job-end-words.ts for the ones both say), but never its own copy of this rule,
 * so no screen says a job is going that another says has ended. The phone reads a copy of this file
 * (`bun run mobile:shared`); it imports nothing.
 *
 * Read by the job's state (`jobState`) where the server says one the apps know, else by its status,
 * as an older server says it.
 */

/**
 * A job as far as this rule cares: the fields of the server's `Task` it reads, or of a task's entry on
 * the Tasks list, whose `jobState` a server that predates it leaves out.
 */
export type JobLike = {
  status?: string;
  stoppedAt?: string | null;
  jobState?: string | null;
};

/** The job states the apps know (`TaskJobState`), in the order a job moves through them. */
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
 * A job's state, when its server says one the apps know. Undefined for an older server, and for a
 * state a newer server added: every reader then goes by `status`, as before.
 */
export function jobStateOf(
  task: { jobState?: string | null } | null | undefined,
): KnownJobState | undefined {
  const said = task?.jobState;
  return JOB_STATES.find((known) => known === said);
}

/**
 * Whether OpenBot stopped the job's turn before its Bot finished: at the step limit of a run nobody
 * watches, or because its Bot kept repeating itself. Not the person's own stop (`stoppedByYou`), and
 * not a failure: a reply in its conversation carries it on.
 */
export function stoppedByOpenBot(task: { status?: string }): boolean {
  return task.status === "stopped";
}

/**
 * Whether the person stopped the job. A server that says the job's state says it: `stopped`, where
 * OpenBot didn't stop it. An older one keeps the status `failed` either way, and only a stop sets
 * `stoppedAt`. A stop is the person's own choice, so nothing that lists the job calls it a failure.
 */
export function stoppedByYou(task: JobLike | null | undefined): boolean {
  const job = jobStateOf(task);
  if (job) return job === "stopped" && !stoppedByOpenBot(task ?? {});
  return task?.status === "failed" && Boolean(task.stoppedAt);
}

/**
 * WHETHER THE PERSON HOLDS THE JOB: they took its subthread over while it was under way, and haven't
 * handed it back. Never an ending and never a Stop (`jobEnded` is null for it): nothing says it
 * stopped, and the step the take over cut reads held, then under way again once it is handed back.
 * SEEN IN REAL USE: a job taken over read "Stopped", with the Stop mark, and the
 * cut step "interrupted" after it finished.
 */
export function jobHeld(task: { jobState?: string | null } | null | undefined) {
  return jobStateOf(task) === "held";
}

/**
 * WHERE A JOB STANDS, ON EVERY SURFACE THAT SHOWS IT: working, waiting on the person (`needs`), held
 * by the person who took it over, done, couldn't finish (`failed`), stopped by the person, or stopped
 * by OpenBot before its Bot finished (`stopped_short`: a reply carries it on). Its card, its row in
 * the chat that handed it out, the task lists, Inbox and the phone's Tasks tab all read this, so no
 * screen says a job is working that another says the person took over. A Tasks-list entry's status
 * keeps saying working for a held job, so an app that reads no job state shows it as before.
 * FOUND IN 1.5: a held job read "Working" on the task list, in Inbox and on the phone.
 */
export type JobStanding =
  | "working"
  | "needs"
  | "held"
  | "done"
  | "failed"
  | "stopped"
  | "stopped_short";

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
      return stoppedByYou(task) ? "stopped" : "stopped_short";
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

/**
 * WHETHER A JOB IS UNDER WAY: handed out, at work, waiting on the person, or held by them after a
 * take over. Only then is there anything to stop, and only then has it not ended.
 */
export function jobUnderWay(task: JobLike | null | undefined): boolean {
  switch (jobStateOf(task)) {
    case "accepted":
    case "at_work":
    case "waiting_for_you":
    // Taken over by the person: theirs until they hand it back, and then it carries on.
    case "held":
      return true;
    case undefined:
      return task?.status === "working" || task?.status === "needs_input";
    default:
      return false;
  }
}

/**
 * WHETHER A JOB IS AT WORK: accepted or working, not waiting on the person and not ended. A step cut
 * off at the end of its conversation is then being carried on (after Hand back, an answer or an
 * approval), and reads as under way, never "interrupted".
 */
export function jobAtWork(task: JobLike | null | undefined): boolean {
  switch (jobStateOf(task)) {
    case "accepted":
    case "at_work":
      return true;
    case undefined:
      return task?.status === "working";
    default:
      return false;
  }
}

/**
 * WHETHER A JOB'S BOT STILL DRIVES THE CONVERSATION IT WORKS IN: only while the job is under way.
 * Once it has ended, however it ended, nothing runs or waits there, so nothing says its Bot is
 * driving and nothing offers to take it over or stop it: no driver bar at all. With no job known
 * (none read yet, or none there) the conversation's own driver decides, as before.
 */
export function jobKeepsItsBotDriving(
  task: JobLike | null | undefined,
): boolean {
  return !task || jobUnderWay(task);
}

/**
 * A JOB AS THE SERVER READS IT FROM THE MOMENT THE PERSON'S STOP LANDS (the API's `Task`, tasks/stop.ts
 * writes the stop before anything else): stopped by them, its status failed with `stoppedAt` as the
 * apps already out read a person's Stop. Laid on a job the moment its Stop is pressed, before the
 * server answers, so nothing that reads the job (its thread's driver bar and message box, its row, its
 * strip) draws it at work meanwhile; put back if the server refuses the Stop.
 *
 * SEEN ON STAGING (1.5, a built-in Bot and a stock AG-UI one): a job's thread opened 0.1 s after its
 * Stop said "{Bot} is driving" with the message box taken away until the Stop's answer came back, 2 to
 * 3 s later, as the server already read the job stopped.
 */
export function stoppedByYouNow<Job extends JobLike>(
  task: Job,
  at: string,
): Job {
  if (!jobUnderWay(task)) return task;
  return {
    ...task,
    status: "failed",
    jobState: "stopped",
    stoppedAt: at,
    stoppedBy: "person",
    stopReason: null,
  };
}

/**
 * WHETHER A STOPPED RUN IN A JOB'S CONVERSATION IS SAID AS A STOP ("The Bot was stopped before it
 * finished", shared/turn-stopped.ts), where nobody pressed Stop on this screen. A take over ends the
 * run under way through the same stop as the person's Stop, so the thread's last run is kept as
 * `cancelled` either way, and only the job's record says which it was. A job its person holds was
 * never stopped; nor was one they took over and handed back, unless it reads stopped since. So the
 * run's stop is said only for a conversation with no job, one nobody ever took over, or a job that
 * reads stopped. Read the same live and after a reload, held or handed back, on every surface that
 * says a turn stopped (the web app's conversation, the phone's).
 *
 * `takenOver`: the conversation was taken over since the job was handed out, as the server counts
 * it (`run` above 0: it goes up on every take over and every hand back), or the person holds it now.
 *
 * SEEN ON STAGING (1.5): a job's thread, opened about four minutes after Take over, said "The Bot
 * was stopped before it finished" under its Held card, though nobody had stopped anything.
 */
export function runStopSaid(
  task: JobLike | null | undefined,
  takenOver: boolean,
): boolean {
  if (!task) return true;
  if (jobHeld(task)) return false;
  if (!takenOver) return true;
  const end = jobEnded(task);
  return end === "stopped" || end === "stopped_short";
}

/**
 * HOW A JOB ENDED: done, stopped by the person, stopped by OpenBot (a reply carries it on), or
 * couldn't finish. Null while it is under way, and for no job.
 */
export type JobEnd = "done" | "stopped" | "stopped_short" | "failed";

export function jobEnded(task: JobLike | null | undefined): JobEnd | null {
  if (!task || jobUnderWay(task)) return null;
  switch (jobStateOf(task)) {
    case "succeeded":
      return "done";
    case "failed":
      return "failed";
    case "stopped":
      return stoppedByYou(task) ? "stopped" : "stopped_short";
    case undefined:
      break;
    default:
      return null;
  }
  if (task.status === "failed")
    return stoppedByYou(task) ? "stopped" : "failed";
  if (task.status === "ready_for_review" || task.status === "resolved")
    return "done";
  if (stoppedByOpenBot(task)) return "stopped_short";
  return null;
}

/**
 * THE JOB A SUBTHREAD IS FOR: the one under way there, else the newest there. What its bar's Stop
 * stops, whether its Bot still drives it, and how it ended all read this one job.
 */
export function subthreadJob<Job extends JobLike & { updatedAt: string }>(
  tasks: readonly Job[],
): { live: Job | null; latest: Job | null } {
  const live = tasks.find(jobUnderWay) ?? null;
  const newest = tasks.reduce<Job | null>(
    (last, task) =>
      last === null || task.updatedAt > last.updatedAt ? task : last,
    null,
  );
  return { live, latest: live ?? newest };
}

/** A line a job ended on, as OpenBot said it in the job's conversation, and when (`TaskEnding`). */
export type JobEnding = { text: string; at: string };

/**
 * EVERY LINE A JOB ENDED ON, OLDEST FIRST, as its server keeps them (`endings`): each stays in the
 * conversation's history, at its moment, for good. From a server that keeps only the last one
 * (`ending`, served while it is the last thing said), that one.
 */
export function jobEndings(
  task:
    | {
        endings?: readonly JobEnding[] | null;
        ending?: JobEnding | null;
      }
    | null
    | undefined,
): readonly JobEnding[] {
  if (task?.endings?.length) return task.endings;
  return task?.ending ? [task.ending] : [];
}

/** A message in the conversation, as these rules read it: which, whose, and when the history says. */
export type SaidLine = {
  id: string;
  /** The person wrote it (not a Bot). */
  person: boolean;
  /** When it was written, as the history says; absent on one still arriving. */
  at?: string;
};

/**
 * WHAT WAS ALREADY ON SCREEN WHEN EACH END WAS FIRST READ, by the end's time: the messages with no
 * time of their own then. A message still arriving has no time until its history is read again, so
 * time alone can't say whether it came before an end: the stopped turn's own last words, drawn live
 * as the person pressed Stop, came before it; what the person writes after, live, came after it.
 * Each app keeps this for as long as the conversation is open (`notedOnArrival`); after a reload
 * every message has its time and it is empty.
 */
export type SeenOnArrival = ReadonlyMap<string, ReadonlySet<string>>;

/**
 * `held`, with each of `moments` not read before noted with the messages with no time on screen now.
 * Answers `held` itself when nothing is new, so an app can keep it as it is.
 */
export function notedOnArrival(
  held: SeenOnArrival,
  moments: readonly string[],
  said: readonly SaidLine[],
): SeenOnArrival {
  const fresh = moments.filter((moment) => !held.has(moment));
  if (fresh.length === 0) return held;
  const untimed = new Set(
    said.filter((line) => !line.at).map((line) => line.id),
  );
  const next = new Map(held);
  for (const moment of fresh) next.set(moment, untimed);
  return next;
}

/** Whether `line` was said before the end at `moment`: by its time, else by what was on screen. */
function saidBefore(
  line: SaidLine,
  moment: string,
  seen: SeenOnArrival,
): boolean {
  if (line.at) return Date.parse(line.at) <= Date.parse(moment);
  return seen.get(moment)?.has(line.id) ?? false;
}

/**
 * When the job's current end came about: its latest ending line, else when it was stopped or failed.
 * Undefined for a job done with its Bot's reply, whose end is that reply.
 */
export function endedAt(
  task:
    | (JobLike & {
        failedAt?: string | null;
        endings?: readonly JobEnding[] | null;
        ending?: JobEnding | null;
      })
    | null
    | undefined,
): string | undefined {
  const end = jobEnded(task);
  if (!end || end === "done") return undefined;
  return (
    jobEndings(task).at(-1)?.at ??
    task?.stoppedAt ??
    task?.failedAt ??
    undefined
  );
}

/**
 * WHETHER A JOB'S END IS STILL WHERE ITS CONVERSATION STANDS: the strip that closes it ("{Bot} ·
 * Stopped") is drawn only then. It stands once the job has ended, until the person writes there
 * again: their message starts a new run, and from then on the conversation shows that run's state,
 * never the old end. A job that carries on (Hand back, an answered ask, Try again) is under way
 * again, so it has no end to show until it ends again. A job done with its Bot's reply stands while
 * the newest message is not the person's.
 *
 * `said` is the conversation's messages, oldest first. Read from the job's state and the newest
 * messages, so it reads the same live and after a reload. Claude Code and ChatGPT do the same: a
 * stopped turn stays a line in the history, and the next message is a new turn shown as it goes.
 * Reported on 1.5: a job the person stopped kept "{Bot} · Stopped" under the new exchange after
 * they wrote in its subthread again.
 *
 * THE PERSON'S OWN TURNS AFTER AN END ARE THEIRS, NOT THE JOB'S. A job that ended on a line (stopped,
 * couldn't finish) and that the person then wrote in is carried on by their turn, and its server reads
 * it done once the Bot answers them (as after a failure). That is their exchange ending, not the job:
 * nothing closes it with "Done", as the design's strip reads "Subthread" once the person drives it.
 * Only an end said after their last message stands. SEEN ON 1.5 (staging): a job the person stopped,
 * then wrote in, read "{Bot} · Done" under the Bot's answer after a reload.
 */
export function jobEndStands(
  task: Parameters<typeof endedAt>[0],
  said: readonly SaidLine[],
  seen: SeenOnArrival = new Map(),
): boolean {
  if (!jobEnded(task)) return false;
  const moment = endedAt(task) ?? jobEndings(task).at(-1)?.at;
  if (moment === undefined) return said.at(-1)?.person !== true;
  return !said.some((line) => line.person && !saidBefore(line, moment, seen));
}

/**
 * WHERE EACH LINE A JOB ENDED ON SITS IN ITS CONVERSATION: after the last message said before it, so
 * before whatever came after it (the person's next message, or the work a carried-on job did), or at
 * the end when nothing has come since. Answers, for each ending in order, the id of the message it
 * sits before, or null for the end. The history holds no message of its own for it (it is OpenBot's
 * notice), so it is placed by its time, the same live and after a reload.
 */
export function endingPlaces(
  endings: readonly JobEnding[],
  said: readonly SaidLine[],
  seen: SeenOnArrival = new Map(),
): (string | null)[] {
  return endings.map((ending) => {
    const last = said.findLastIndex((line) =>
      saidBefore(line, ending.at, seen),
    );
    return said[last + 1]?.id ?? null;
  });
}
