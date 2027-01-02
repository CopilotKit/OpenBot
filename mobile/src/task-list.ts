/**
 * The Tasks tab's list, as the web app's Tasks tab lists it (Claude Duet's Tasks: what needs you, what is being handled,
 * what is done): everything that waits on the person and everything their Bots are doing for them, in three parts.
 *
 * - Needs you: what a Bot asked to approve, the questions it asked, what proactivity raised and the person hasn't
 *   started or hidden, and the tasks that wait on the person. Now items first, then in the order the server ranked
 *   them, or the phone's own order where it ranks nothing.
 * - Being handled: the tasks a Bot is working on.
 * - Done: today's finished tasks.
 *
 * Where the server has the merged list (listTaskListEntries, api/openapi/tasks.yaml), each entry's part, speed and order
 * are the server's, so the phone and the web app say the same; the phone still draws each entry from the record it is
 * (an approval with its answers, an item with Useful and Not useful), since that is what the person acts on. An entry
 * the phone holds no record of (a stalled hand-off, or a kind newer than this app) is drawn from the server's own words,
 * so nothing the server lists is left off. On a server from before the list, the phone sorts the same records itself.
 * Either way a part nothing knows reads as Needs you, never lost.
 *
 * Imports nothing that needs a phone, so the tests read it.
 */

import type { TaskListEntry, TaskListPage } from "./api/generated/model";
import { askedOrder } from "./shared-copy/asked-order";
import { INBOX_WORDS } from "./shared-copy/inbox-words";
import { WAITS_ON_YOU } from "./tasks";

/** Which part of the list an entry is in. */
export type TaskSection = "needs_you" | "being_handled" | "done";

/** How soon it needs the person: Now pushes and goes first, Today waits for the morning brief. */
export type Speed = "now" | "today";

/** The records the list is drawn from, each as little as the list needs to place it. */
export type ApprovalLike = {
  id: string;
  status: string;
  createdAt: string;
  action: { botId: string };
};
export type QuestionLike = { id: string; botId: string; createdAt: string };
export type ItemLike = {
  id: string;
  botId: string;
  status: string;
  createdAt: string;
  /** S4: how soon it needs the person, on an item a Bot raised with `suggest_next_step`'s `speed`. Absent before. */
  speed?: string | null;
};
export type TaskLike = {
  id: string;
  botId: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
  /** The item it was started from, when one was. */
  suggestionId: string | null;
};

/**
 * One entry of the server's merged list, as much of it as the phone reads: which record it is (`kind`, `sourceId`), its
 * part, its speed and its place, and the words and Bots to draw it from where the phone holds no record of it. Every
 * enum is open: a value the phone doesn't know reads as the nearest it does.
 */
export type ServerEntry = Pick<
  TaskListEntry,
  "kind" | "sourceId" | "state" | "speed" | "rank" | "title" | "detail"
> &
  Partial<
    Pick<TaskListEntry, "bots" | "conversationId" | "taskId" | "pausedRun">
  >;

/** The server's list as the phone reads it: its entries (one page, by rank) and its counts of the whole list. */
export type ServerList = {
  entries: readonly ServerEntry[];
  counts?: TaskListPage["counts"];
};

/** One entry as the screen draws it. */
export type TaskEntry =
  | { kind: "approval"; key: string; speed: Speed; record: ApprovalLike }
  | { kind: "question"; key: string; speed: Speed; record: QuestionLike }
  | { kind: "item"; key: string; speed: Speed; record: ItemLike }
  | { kind: "task"; key: string; speed: Speed; record: TaskLike }
  /** One the server lists that the phone holds no record of: drawn from the server's own words. */
  | { kind: "listed"; key: string; speed: Speed; record: ServerEntry };

export type TaskList = Record<TaskSection, TaskEntry[]> & {
  /** The server's counts of the whole list, where it has one: the badge says these, past the page the phone holds. */
  counts?: TaskListPage["counts"];
};

/** A speed in the phone's words: only `now` is Now; anything else, said or not, is Today. */
export function speedOf(value: unknown): Speed {
  return value === "now" ? "now" : "today";
}

/** A part in the phone's words: one it doesn't know is Needs you, so nothing that may wait on the person is hidden. */
export function sectionOf(value: unknown): TaskSection {
  return value === "being_handled" || value === "done" ? value : "needs_you";
}

const waits = (status: string) =>
  (WAITS_ON_YOU as readonly string[]).includes(status);

/** Whether a moment falls on the same day as `now`, on the phone's own clock. */
function sameDay(at: string | null, now: Date): boolean {
  if (!at) return false;
  const when = new Date(at);
  return (
    !Number.isNaN(when.getTime()) &&
    when.getFullYear() === now.getFullYear() &&
    when.getMonth() === now.getMonth() &&
    when.getDate() === now.getDate()
  );
}

/** Which part a task is in by its status, or null when it is in none (done another day). */
function taskSection(task: TaskLike, now: Date): TaskSection | null {
  if (waits(task.status)) return "needs_you";
  if (task.status === "working") return "being_handled";
  if (task.status === "resolved")
    return sameDay(task.resolvedAt ?? task.updatedAt, now) ? "done" : null;
  // A status a newer server sends that this app doesn't know: the task is still the person's, so it is shown.
  return "needs_you";
}

/** The kinds, in the order the phone lists them in Needs you when the server ranks nothing: what blocks a Bot first. */
const KIND_ORDER: readonly TaskEntry["kind"][] = [
  "approval",
  "question",
  "item",
  "task",
  "listed",
];

/** Newest first, then where it was read, by the one rule every surface keeps (shared/asked-order.ts). */
const newestFirst = (
  a: { key: string; at: string; place: number },
  b: { key: string; at: string; place: number },
) =>
  askedOrder(
    { id: a.key, at: Date.parse(a.at) || 0, place: a.place },
    { id: b.key, at: Date.parse(b.at) || 0, place: b.place },
  );

/**
 * The list, from the records the phone holds and, where the server has it, its merged list.
 *
 * - Only pending approvals and open items are listed: the rest no longer wait on anybody.
 * - An item already started is not listed twice: the task it started is.
 * - With the server's list, an entry takes its part, speed and place from there; a record the server's list doesn't
 *   name yet (it arrived between the two reads) is placed by the phone's own rule after the server's, and an entry the
 *   phone holds no record of is drawn from the server's words.
 */
export function buildTaskList(
  records: {
    approvals: readonly ApprovalLike[];
    questions: readonly QuestionLike[];
    items: readonly ItemLike[];
    tasks: readonly TaskLike[];
  },
  server: ServerList | null,
  now = new Date(),
): TaskList {
  const entries: { entry: TaskEntry; section: TaskSection; at: string }[] = [];
  for (const record of records.approvals)
    if (record.status === "pending")
      entries.push({
        entry: {
          kind: "approval",
          key: `approval:${record.id}`,
          speed: "today",
          record,
        },
        section: "needs_you",
        at: record.createdAt,
      });
  for (const record of records.questions)
    entries.push({
      entry: {
        kind: "question",
        key: `question:${record.id}`,
        speed: "today",
        record,
      },
      section: "needs_you",
      at: record.createdAt,
    });
  for (const record of records.items)
    if (record.status === "open")
      entries.push({
        entry: {
          kind: "item",
          key: `item:${record.id}`,
          speed: speedOf(record.speed),
          record,
        },
        section: "needs_you",
        at: record.createdAt,
      });
  // A task whose run paused at its limit is listed once, as the card the person answers (`pausedRun`), which names the
  // task; the phone's own record of the task would list it a second time.
  const pausedTasks = new Set(
    (server?.entries ?? []).flatMap((entry) =>
      entry.pausedRun && entry.taskId ? [entry.taskId] : [],
    ),
  );
  for (const record of records.tasks) {
    if (pausedTasks.has(record.id)) continue;
    const section = taskSection(record, now);
    if (section)
      entries.push({
        entry: {
          kind: "task",
          key: `task:${record.id}`,
          speed: "today",
          record,
        },
        section,
        at: record.updatedAt,
      });
  }

  // The server's word on each entry, by the record it names (`kind` and `sourceId`), in its rank.
  const ranked = new Map<string, { rank: number; entry: ServerEntry }>();
  server?.entries.forEach((entry, index) => {
    const rank = Number.isFinite(entry.rank) ? entry.rank : index + 1;
    ranked.set(`${entry.kind}:${entry.sourceId}`, { rank, entry });
  });
  const placed = entries.map((one) => {
    const said = ranked.get(one.entry.key);
    if (!said) return { ...one, rank: Number.POSITIVE_INFINITY };
    ranked.delete(one.entry.key);
    return {
      entry: { ...one.entry, speed: speedOf(said.entry.speed) } as TaskEntry,
      section: sectionOf(said.entry.state),
      at: one.at,
      rank: said.rank,
    };
  });
  // What the server lists and the phone holds no record of: a stalled hand-off, a kind newer than this app, or a record
  // past the page the phone read. Drawn from the server's words, in its place.
  for (const [key, said] of ranked)
    placed.push({
      entry: {
        kind: "listed",
        key,
        speed: speedOf(said.entry.speed),
        record: said.entry,
      },
      section: sectionOf(said.entry.state),
      at: "",
      rank: said.rank,
    });

  const read = placed.map((one, place) => ({ ...one, place }));
  const order = (a: (typeof read)[number], b: (typeof read)[number]) => {
    // Now first, in every part.
    if (a.entry.speed !== b.entry.speed)
      return a.entry.speed === "now" ? -1 : 1;
    // Then the server's order, where it gave one; what it didn't name after.
    if (a.rank !== b.rank) return a.rank - b.rank;
    // Then the phone's own: what blocks a Bot first, newest first within each kind.
    const kinds =
      KIND_ORDER.indexOf(a.entry.kind) - KIND_ORDER.indexOf(b.entry.kind);
    if (kinds !== 0) return kinds;
    if (a.entry.kind === "task" && b.entry.kind === "task") {
      // Tasks that wait keep Needs you's order: to read, to answer, to retry.
      const status = (task: TaskLike) =>
        (WAITS_ON_YOU as readonly string[]).indexOf(task.status);
      const statuses = status(a.entry.record) - status(b.entry.record);
      if (statuses !== 0) return statuses;
    }
    return newestFirst(
      { key: a.entry.key, at: a.at, place: a.place },
      { key: b.entry.key, at: b.at, place: b.place },
    );
  };
  const list: TaskList = {
    needs_you: [],
    being_handled: [],
    done: [],
    ...(server?.counts ? { counts: server.counts } : {}),
  };
  for (const one of read.sort(order)) list[one.section].push(one.entry);
  return list;
}

/**
 * How many things the Tasks tab's badge says wait on the person: Needs you, and nothing else. The server's count of
 * its whole list where it has one, so an entry past the page the phone read still counts; the phone's own otherwise.
 */
export function needsYouCount(list: TaskList): number {
  const counted = list.counts?.needsYou;
  /*
   * What the person put off for Later waits, and counts for nothing until it comes back: the server's
   * Needs you less its Later (TaskListCounts.later), the web app's For review count. FOUND 1 JAN 2027:
   * the tab counted a request put off for Later as one more thing waiting.
   */
  const later = list.counts?.later;
  return typeof counted === "number" && counted >= 0
    ? Math.max(
        0,
        counted - (typeof later === "number" && later > 0 ? later : 0),
      )
    : list.needs_you.length;
}

/**
 * The tab's name, and the parts' headings, in the Inbox's words (src/inbox/inbox-model.ts): the values stay
 * `needs_you`, `being_handled` and `done`; a person reads For review, In progress and Done today.
 */
export const TASKS_TITLE = "Tasks";
export const SECTION_TITLES: Record<TaskSection, string> = {
  needs_you: INBOX_WORDS.review,
  being_handled: INBOX_WORDS.progress,
  done: INBOX_WORDS.doneToday,
};

/** A part's heading with how many are in it: "For review · 3". */
export function sectionHeading(section: TaskSection, count: number): string {
  return `${SECTION_TITLES[section]} · ${count}`;
}

/** What the tab says when nothing waits on the person, as the Inbox's empty For review does. */
export const NOTHING_NEEDS_YOU = "Nothing for review";
