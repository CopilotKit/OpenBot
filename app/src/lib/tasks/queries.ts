import {
  JOB_COULD_NOT_FINISH_WORD,
  JOB_DONE_WORD,
  JOB_STOPPED_WORD,
} from "@openbot/shared/job-end-words";
import { queryOptions } from "@tanstack/react-query";
import type {
  Reaction,
  RunStopReason,
  Task,
  TaskEnding,
  TaskJobState,
  TaskSuccessRecord,
  TaskTurn,
} from "@/lib/api/generated/model";
import { listReactions } from "@/lib/api/generated/reactions/reactions";
import {
  getTask,
  listTasks,
  listTaskTurns,
} from "@/lib/api/generated/tasks/tasks";
import { organizationId } from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import { HINTED_STALE_MS, hintedInterval, hintsSent } from "@/lib/live/hinted";
import { AFTER_FIRST_CONTENT } from "@/lib/request-lanes";
import { stoppedLabel } from "@/lib/run-stop";

/*
 * The person's tasks: what Start makes of an item a Bot's check-in found. Each runs in a conversation
 * of its own, as the person's own turn, so every send or change it makes meets the approval gate.
 *
 * `status` is the server's word, worked out on every read from the work queue, the approval inbox and
 * the questions its Bot asked, never stored (the server). The app adds one thing the server
 * cannot see: a turn running in the person's own browser, from the conversation's live busy signal.
 */

/**
 * Where a task stands. First match wins, in this order: an approval or a question in its
 * conversation waits on the person; its turn is queued or running; the person marked it done; its
 * turn ran out of runs; its Bot replied.
 */
export type KnownTaskStatus =
  | "needs_input"
  | "working"
  | "resolved"
  | "failed"
  | "ready_for_review"
  /** OpenBot stopped its turn before its Bot finished (`stopReason`); a reply carries it on. */
  | "stopped";

/**
 * A task's status as the server answers it: one of `KnownTaskStatus`, or one a newer server added
 * that this app doesn't know, which every screen reads as other.
 */
export type TaskStatus = string;

export type BotTask = {
  id: string;
  agentId: string;
  /** The task's own conversation, where the person reads it and replies. */
  channelId: string;
  /** That conversation's thread, which its approvals and questions name. Null once it is gone. */
  threadId: string | null;
  title: string;
  why: string | null;
  /** A check-in's item the person started, or work a Bot handed out of a conversation. */
  origin: "check_in" | "delegated";
  suggestionId: string | null;
  sourceApp: string | null;
  sourceLink: string | null;
  /** The conversation a delegated task was asked for in, where its result is said. */
  originChannelId: string | null;
  status: TaskStatus;
  /**
   * Why OpenBot stopped its turn, while `stopped`: the step limit, or a Bot that kept repeating
   * itself. Null otherwise, and absent from a server that predates it.
   */
  stopReason?: RunStopReason | null;
  /**
   * Why its turn couldn't finish, in plain words, while `failed`, or why OpenBot stopped it, while
   * `stopped`. Null otherwise.
   */
  failure: string | null;
  failedAt: string | null;
  /**
   * When the person stopped its run. Its status is `failed` while this is set, and its card reads
   * Stopped. Null once it carries on.
   */
  stoppedAt?: string | null;
  /**
   * False when trying it again can't change how it ends: it couldn't finish for a reason asking
   * again gets the same answer to (a Bot it asked isn't shared with the person). Absent from a
   * server that does not say, which reads as true.
   */
  canTryAgain?: boolean;
  /** One line on what comes next, from the last thing said in its conversation. */
  next: string | null;
  /** When the work it is doing now began, for how long it has been working. Null unless working. */
  workingSince?: string | null;
  /**
   * When its turn will next be tried, while it waits to try again after a failure that passes (a
   * rate limit, a service that did not answer). Null or absent when it is not waiting.
   */
  tryingAgainAt?: string | null;
  /** When it last did something: a step of its work, or a line said in its conversation. */
  lastActivityAt?: string;
  resolvedAt: string | null;
  /**
   * The agent doing the work, when the Bot handed it to one of the agents it may use. Null for a
   * task the Bot does itself; absent from a server that does not name it. An agent private to
   * somebody else is named "Private agent".
   */
  agent?: { id: string; name: string } | null;
  /**
   * Another of the person's Bots its work went to: the first its thread asked, or ran a subagent as,
   * whether or not the person tagged it. Null when it reached none; absent from a server that doesn't
   * say. Its orb sits beside the Bot's on the task's row.
   */
  with?: { id: string; name: string } | null;
  /** The latest thing the person told it directly in its conversation, unasked. See `TaskSteer`. */
  steer?: { text: string; at: string } | null;
  /**
   * Where it stands as a job (`TaskJobState`). Unlike `status`, one the person stopped reads
   * `stopped`. Absent from a server that does not say; a value this app doesn't know says nothing.
   */
  jobState?: TaskJobState;
  /** Which run of it this is, from 1: a reply that carries it on, or Try again, starts the next. */
  runNumber?: number;
  /** What it was handed out to achieve, and the limit OpenBot holds it to. See `TaskSuccessRecord`. */
  successRecord?: TaskSuccessRecord | null;
  /**
   * The line its job ended on, as OpenBot said it in its conversation: a notice that conversation's
   * messages never hold, so its subthread shows it (`TaskEnding`). Null or absent otherwise.
   */
  ending?: TaskEnding | null;
  /**
   * The steps a take over by the person cut, by their call ids: they read "held" for good, and
   * under way again once the job carries on, never "interrupted". Absent from a server that doesn't say.
   */
  heldSteps?: string[];
  createdAt: string;
  updatedAt: string;
};

export const taskKeys = {
  all: ["tasks"] as const,
  list: ["tasks", "list"] as const,
  /** Every task read on its own, whichever it is: what a card in a conversation reads. */
  ones: ["tasks", "one"] as const,
  one: (id: string) => ["tasks", "one", id] as const,
  reactions: (threadId: string) => ["tasks", "reactions", threadId] as const,
  turns: (id: string) => ["tasks", "turns", id] as const,
};

/** A Bot's reaction to one of the person's messages, in place of a line of its own. */
export type { Reaction };

/**
 * A task is working, on a server that sends no word of what moved: read again soon, so its steps and
 * its end show. Where the server says so, its own turn's edges and the word that what waits on the
 * person changed (`needsYou`, `lib/live/hinted.ts`) keep it current instead (`lib/tasks/live.ts`).
 *
 * WAITING ON THE PERSON IS NOT MOVING. A task that needs input waits for them, which can be days, and
 * the list used to be read every three seconds for as long as one did. Their answer, and anything
 * else that moves the task, is announced.
 */
const LIVE_MS = 3_000;
const moving = (status: TaskStatus) => status === "working";

/**
 * Every open task of the person's, and the ones marked done in the last 7 days, kept live while any
 * of them is under way.
 */
/**
 * A task as the API answers it, in the names the app's screens use: the API calls a task's Bot
 * `botId` and its conversation `conversationId`.
 */
export function botTaskOf({
  botId,
  conversationId,
  originConversationId,
  ...rest
}: Task): BotTask {
  return {
    ...rest,
    agentId: botId,
    channelId: conversationId,
    originChannelId: originConversationId,
  };
}

export const taskListQueryOptions = () =>
  queryOptions({
    queryKey: taskKeys.list,
    queryFn: async ({ signal }): Promise<BotTask[]> => {
      const tasks: BotTask[] = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      // Read to the end; a cursor handed back twice ends the list too.
      do {
        const page = await listTasks(
          organizationId(),
          { limit: 100, ...(cursor ? { cursor } : {}) },
          { signal, fallback: "Couldn't load your tasks" },
        );
        tasks.push(...page.tasks.map(botTaskOf));
        if (cursor) seen.add(cursor);
        cursor = page.nextCursor ?? undefined;
      } while (cursor && !seen.has(cursor));
      return tasks;
    },
    staleTime: HINTED_STALE_MS,
    /*
     * Every change of a task's state is announced (`needsYou`), so the list, read to its end, is read
     * on that word alone. Only a server that sends no such word has it read every few seconds while
     * a task works.
     */
    refetchInterval: (query) =>
      !hintsSent("needsYou") &&
      query.state.data?.some((task) => moving(task.status))
        ? LIVE_MS
        : hintedInterval("needsYou"),
    // After what a screen shows: its messages never wait for the task list (lib/request-lanes.ts).
    meta: AFTER_FIRST_CONTENT,
  });

/**
 * The conversations a Bot handed work out of that is still working, each once, in order.
 *
 * A Bot that hands part of its work to a task (`delegate`) ends its own turn on "On it", and the work
 * goes on in the task's own conversation, which the roster does not list. Read from the task list,
 * where the server works out what each task is doing, so the conversation that asked reads as
 * working for as long as its work is under way, across a reload too.
 */
function workingOrigins(tasks: BotTask[]): string[] {
  const origins = new Set<string>();
  for (const task of tasks)
    if (task.status === "working" && task.originChannelId)
      origins.add(task.originChannelId);
  return [...origins].sort();
}

/** The task list, read as the conversations whose delegated work is still working. */
export const delegatingConversationsQueryOptions = () =>
  queryOptions({ ...taskListQueryOptions(), select: workingOrigins });

/**
 * Whether a refusal says this OpenBot has no such task for the person: the task's own not-found,
 * never the organization's (a 404 `ORGANIZATION_NOT_FOUND`, which the query client answers for the
 * whole app).
 */
export function taskNotFound(error: unknown): boolean {
  return (
    error instanceof ClientError &&
    error.status === 404 &&
    error.code === "NOT_FOUND"
  );
}

/**
 * One task, as its card in the conversation that asked for it reads it: kept live while it works or
 * waits on the person, and left alone once it is done or couldn't finish.
 *
 * NULL IS AN ANSWER: THIS OPENBOT HAS NO SUCH TASK. A conversation can name a task that is not here:
 * a conversation moved from another OpenBot carries its messages, and with them the cards of tasks
 * that stayed behind. Read as a failure, such a task was asked for again by every card that drew it,
 * on every mount and on every work event in any conversation, and its card said Working for ever.
 * Answered as null it is asked once, never read again (`staleTime`), and its cards draw nothing.
 */
export const taskQueryOptions = (id: string) =>
  queryOptions({
    queryKey: taskKeys.one(id),
    queryFn: async ({ signal }): Promise<BotTask | null> => {
      try {
        return botTaskOf(
          (
            await getTask(organizationId(), id, {
              signal,
              fallback: "Couldn't load this task",
            })
          ).task,
        );
      } catch (error) {
        if (taskNotFound(error)) return null;
        throw error;
      }
    },
    /*
     * KEPT CURRENT BY THE SERVER'S WORDS, NOT BY EACH PART THAT DRAWS IT (lib/tasks/live.ts). Its turn
     * starting or ending, and a word that some task moved, read it again (or lay it from the task
     * list's answer) whatever this says; a card, its steer line and its report mounting one after
     * another read it once. Only a server that sends no such word has it read every few seconds while
     * it works.
     */
    staleTime: (query) =>
      query.state.status === "success" && query.state.data === null
        ? Number.POSITIVE_INFINITY
        : hintsSent("needsYou")
          ? HINTED_STALE_MS
          : LIVE_MS,
    refetchInterval: (query) =>
      !hintsSent("needsYou") &&
      query.state.data &&
      moving(query.state.data.status)
        ? LIVE_MS
        : false,
  });

/** One finished turn of a task: what it answered, how long it worked, and which model answered. */
export type { TaskTurn };

/**
 * How long a task worked on each thing it was asked, oldest first. A turn is listed once it ends,
 * so while one is under way, or has just ended and is not listed yet, it is read again soon
 * (`live`); otherwise only when something asks.
 */
export const taskTurnsQueryOptions = (id: string, live = false) =>
  queryOptions({
    queryKey: taskKeys.turns(id),
    queryFn: async ({ signal }): Promise<TaskTurn[]> => {
      const turns: TaskTurn[] = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      // Read to the end; a cursor handed back twice ends the list too.
      do {
        const page = await listTaskTurns(
          organizationId(),
          id,
          { limit: 100, ...(cursor ? { cursor } : {}) },
          { signal, fallback: "Couldn't load how long this task worked." },
        );
        turns.push(...page.turns);
        if (cursor) seen.add(cursor);
        cursor = page.nextCursor ?? undefined;
      } while (cursor && !seen.has(cursor));
      return turns;
    },
    refetchInterval: live ? LIVE_MS : false,
  });

/**
 * The reactions a Bot left in one of the person's conversations, by its thread. Read again when a
 * turn there ends, which is when a new one can appear.
 */
export const reactionsQueryOptions = (threadId: string) =>
  queryOptions({
    queryKey: taskKeys.reactions(threadId),
    queryFn: async ({ signal }): Promise<Reaction[]> => {
      const reactions: Reaction[] = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      // Read to the end; a cursor handed back twice ends the list too.
      do {
        const page = await listReactions(
          organizationId(),
          { threadId, limit: 100, ...(cursor ? { cursor } : {}) },
          { signal, fallback: "Couldn't load reactions." },
        );
        reactions.push(...page.reactions);
        if (cursor) seen.add(cursor);
        cursor = page.nextCursor ?? undefined;
      } while (cursor && !seen.has(cursor));
      return reactions;
    },
    staleTime: 10_000,
  });

/**
 * Where a task stands right now. A reply the person typed in the task's conversation runs in their
 * browser, which the server cannot see; the conversation's working dot can, so it counts as Working
 * too. Waiting on the person still comes first.
 */
export function liveStatus(status: TaskStatus, busy: boolean): TaskStatus {
  return busy && status !== "needs_input" ? "working" : status;
}

/** Each status in a word or two, as a row says it. */
export const TASK_STATUS_LABEL: Record<KnownTaskStatus, string> = {
  ready_for_review: "Ready for review",
  needs_input: "Needs input",
  failed: "Failed",
  working: "Working",
  resolved: "Resolved",
  stopped: "Stopped",
};

/**
 * A task's status in a word or two, as every row and card says it: one OpenBot stopped says why
 * (`stoppedLabel`), never Done or Failed. Nothing for a status a newer server sends that this app
 * doesn't know.
 */
export function taskStateLabel(task: {
  status: TaskStatus;
  stopReason?: RunStopReason | null;
}): string | null {
  return task.status === "stopped"
    ? stoppedLabel(task.stopReason)
    : taskStatusLabel(task.status);
}

/**
 * Whether OpenBot stopped this task's turn before its Bot finished: at the step limit of a run
 * nobody watches, or because its Bot kept repeating itself. Not the person's own stop
 * (`stoppedByYou`), and not a failure: a reply in its conversation carries it on.
 */
export function stoppedByOpenBot(task: { status?: TaskStatus }): boolean {
  return task.status === "stopped";
}

/** A status in a word or two, or nothing for one a newer server sends that this app doesn't know. */
export function taskStatusLabel(status: TaskStatus): string | null {
  const known: Partial<Record<string, string>> = TASK_STATUS_LABEL;
  return known[status] ?? null;
}

/** What a failed task says after its status: "Couldn't finish: <reason>." */
export function couldNotFinish(failure: string | null): string {
  return failure ? `Couldn't finish: ${failure}.` : "Couldn't finish.";
}

/**
 * A task that couldn't finish, in a word or two: what its card in the conversation says, and its
 * row on the Needs you board, so the two never name one state twice.
 */
export const TASK_FAILED_LABEL = JOB_COULD_NOT_FINISH_WORD;

/**
 * Why a task couldn't finish, as a line of its own after a status that already says so: a
 * sentence. The server words its reason to follow "Couldn't finish:" ("Pipeline Bot isn't shared
 * with you"), so on its own it starts in capitals and ends with a full stop.
 */
export function failureSentence(failure: string): string {
  const said = failure.trim();
  if (!said) return said;
  const sentence = `${said[0]?.toUpperCase()}${said.slice(1)}`;
  return /[.!?]$/.test(sentence) ? sentence : `${sentence}.`;
}

/**
 * Whether Try again is offered: only on a task that couldn't finish, and not on one the server says
 * asking again can't change, which would only be refused the same way again.
 */
export function canTryAgain(task: {
  status: TaskStatus;
  canTryAgain?: boolean;
}): boolean {
  return task.status === "failed" && task.canTryAgain !== false;
}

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
 * WHETHER THE PERSON HOLDS THE JOB: they took its subthread over while it was under way, and haven't
 * handed it back. Never an ending and never a Stop: nothing says it stopped, and the step the take over
 * cut reads held, then under way again once it is handed back. FOUND ON STAGING (1.5, build 358): a
 * job taken over read "Stopped", with the Stop mark, and the cut step "interrupted" after it finished.
 */
export function jobHeld(task: { jobState?: string } | null | undefined) {
  return jobStateOf(task ?? undefined) === "held";
}

/** A held job, in a word or two, wherever it is listed: the person's own doing, never a stop. */
export const JOB_HELD_LABEL = "You took over";

/**
 * A task's job state, when its server says one this app knows. Undefined for an older server, and
 * for a state a newer server added: every reader then goes by `status`, as before.
 */
export function jobStateOf(
  task: { jobState?: string } | undefined,
): KnownJobState | undefined {
  const said = task?.jobState;
  return JOB_STATES.find((known) => known === said);
}

/**
 * Whether the person stopped this task. A server that says the job's state says it: `stopped`,
 * where OpenBot didn't stop it (`stoppedByOpenBot`). An older one keeps the status `failed` either
 * way, and only a stop sets `stoppedAt`. A stop is the person's own choice, so nothing that lists
 * the task calls it a failure.
 */
export function stoppedByYou(
  task:
    | { status?: TaskStatus; stoppedAt?: string | null; jobState?: string }
    | undefined,
): boolean {
  const job = jobStateOf(task);
  if (job) return job === "stopped" && !stoppedByOpenBot(task ?? {});
  return task?.status === "failed" && Boolean(task.stoppedAt);
}

/**
 * WHETHER A JOB IS UNDER WAY: handed out, at work, or waiting on the person. Only then is its Bot
 * driving it and only then is there anything to stop, so every place that says "{Bot} is driving",
 * offers Take over or offers the job's Stop reads this one rule: the subthread's bar and the work
 * item's menu.
 * Read by the job's state where the server says one this app knows, else by its status, as an older
 * server says it.
 */
export function jobUnderWay(
  task:
    | { status?: TaskStatus; stoppedAt?: string | null; jobState?: string }
    | undefined,
): boolean {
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
 * approval), and reads as under way, never "interrupted" (`carriedOnAtEnd` in chat-transcript.tsx).
 * From an older server that says no job state, its status says the same.
 */
export function jobAtWork(
  task:
    | { status?: TaskStatus; stoppedAt?: string | null; jobState?: string }
    | undefined,
): boolean {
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
 * WHETHER A JOB'S BOT STILL DRIVES THE CONVERSATION IT WORKS IN: only while the job is under way
 * (`jobUnderWay`). Once it has ended, however it ended (done, couldn't finish, stopped by the person
 * or by OpenBot), nothing runs or waits there, so nothing says its Bot is driving, and nothing offers
 * to take it over or stop it: there is no driver bar at all, and the job's row and card say where it
 * stands. The design's stopped job is over ("the old attempt is terminal"), and a work item's menu
 * is offered only while the work is open. With no job known (none read yet, or none there) the
 * conversation's own driver decides, as before.
 */
export function jobKeepsItsBotDriving(
  task:
    | { status?: TaskStatus; stoppedAt?: string | null; jobState?: string }
    | null
    | undefined,
): boolean {
  return !task || jobUnderWay(task);
}

/**
 * HOW A JOB ENDED, BY THE ONE RULE EVERY PLACE THAT SHOWS A JOB READS: done, stopped by the person,
 * stopped by OpenBot (a reply carries it on), or couldn't finish. Null while it is under way
 * (`jobUnderWay`), and for no job. Read by the job's state where the server says one this app
 * knows, else by its status, as an older server says it. The job's subthread, its row under the
 * reply that handed it out, its card, and the sidebar's For review all read this, so no place says
 * a job is still going that another says has ended (staging 1.5, build 347: a job the person stopped
 * said nothing in its subthread, nothing beside its row in the main chat, and sat in For review).
 */
export type JobEnd = "done" | "stopped" | "stopped_short" | "failed";

export function jobEnded(
  task:
    | {
        status?: TaskStatus;
        stoppedAt?: string | null;
        jobState?: string;
      }
    | null
    | undefined,
): JobEnd | null {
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
 * How a job ended, in a word or two, as every place that shows an ended job says it: Done, Stopped,
 * Couldn't finish, or why OpenBot stopped it (`taskStateLabel`). Null while it is under way.
 */
export function jobEndedLabel(
  task:
    | {
        status?: TaskStatus;
        stoppedAt?: string | null;
        jobState?: string;
        stopReason?: RunStopReason | null;
      }
    | null
    | undefined,
): string | null {
  switch (jobEnded(task)) {
    case "done":
      return TASK_DONE_LABEL;
    case "stopped":
      return TASK_STOPPED_LABEL;
    case "stopped_short":
      return (
        (task?.status
          ? taskStateLabel({ ...task, status: task.status })
          : null) ?? TASK_STOPPED_LABEL
      );
    case "failed":
      return TASK_FAILED_LABEL;
    default:
      return null;
  }
}

/** The limit a task's success record holds it to, as its label; nothing for no limit. */
const SUCCESS_LIMIT_LABEL: Partial<Record<string, string>> = {
  read_only: "Read only",
  draft_only: "Draft only",
};

/**
 * The limit OpenBot holds a task to, as the label its row shows: "Draft only" or "Read only".
 * Nothing for no limit, no record, or a limit this app doesn't know.
 */
export function successLimitLabel(
  task: { successRecord?: TaskSuccessRecord | null } | undefined,
): string | null {
  const limit = task?.successRecord?.limit;
  return (limit && SUCCESS_LIMIT_LABEL[limit]) ?? null;
}

/**
 * What a task was handed out to achieve, in one line: its goal, and the limit OpenBot holds it to
 * when there is one ("Goal: A list of renewals · Draft only"). The limit is said even where no goal
 * was written. Nothing for a task handed out without a record, or from a server that doesn't keep
 * one; a limit this app doesn't know says nothing. The run number is not shown: the design draws
 * none on the job.
 */
export function successLine(
  task: { successRecord?: TaskSuccessRecord | null } | undefined,
): string | null {
  const record = task?.successRecord;
  if (!record) return null;
  const result = record.result.trim();
  const said = [
    result ? `Goal: ${result}` : null,
    successLimitLabel(task),
  ].filter(Boolean);
  return said.length ? said.join(" · ") : null;
}

/**
 * A finished task's status in a word, on its card and on its row under Done on a Bot's Activity
 * page. One name for one state: a row under Done never reads "Ready for review".
 */
export const TASK_DONE_LABEL = JOB_DONE_WORD;

/** A stopped task's status in a word, on its card and on every row that lists it. */
export const TASK_STOPPED_LABEL = JOB_STOPPED_WORD;

/**
 * What a task OpenBot stopped says after its status, when the server gave no sentence of its own:
 * the one way on. The limit is fixed, so nothing offers to raise it.
 */
export const TASK_STOPPED_SHORT = "Reply in its conversation to carry it on.";

/** What a stopped task says after its status. Stopping never undoes what was already done. */
export const TASK_STOPPED =
  "You stopped this. Anything it had already done stays done.";
