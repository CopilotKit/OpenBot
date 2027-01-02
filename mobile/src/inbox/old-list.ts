/**
 * The Inbox's rows from the phone's own records, for a server that has no Tasks list (../task-list.ts places them),
 * and for its history where the server keeps none. Only ever used there: on a server with the list, the server's
 * entries are the rows, as it ranked them. Free of the app's packages so tests read it.
 */
import type { CheckInItem, Task, TaskListBot } from "../api/generated/model";
import { type ApprovalActionWords, approvalTitle } from "../approval-words";
import { plainMarkdown } from "../plain-markdown";
import {
  type ApprovalLike,
  buildTaskList,
  type ItemLike,
  type QuestionLike,
  type TaskEntry,
  type TaskLike,
  type TaskSection,
} from "../task-list";
import type { InboxEntry } from "./inbox-model";

type Bot = {
  id: string;
  name: string;
  avatarSeed?: string | null;
  finish?: string | null;
};

export type OldRecords = {
  approvals: readonly (ApprovalLike & { action: ApprovalActionWords })[];
  questions: readonly (QuestionLike & {
    question: string;
    why?: string | null;
  })[];
  items: readonly (ItemLike & { title: string; detail?: string | null })[];
  tasks: readonly (TaskLike & {
    title: string;
    next?: string | null;
    conversationId?: string | null;
  })[];
  bots: readonly Bot[];
};

const STATE: Record<TaskSection, string> = {
  needs_you: "needs_you",
  being_handled: "being_handled",
  done: "done",
};

function botOf(bots: readonly Bot[], id: string): TaskListBot {
  const bot = bots.find((one) => one.id === id);
  return {
    id,
    name: bot?.name ?? "Bot",
    avatarSeed: bot?.avatarSeed ?? null,
    ...(bot?.finish ? { finish: bot.finish } : {}),
    role: "holder",
  };
}

/** One of the old list's entries as an Inbox row. */
function rowOf(
  entry: TaskEntry,
  section: TaskSection,
  rank: number,
  bots: readonly Bot[],
): InboxEntry {
  const base = {
    id: entry.key,
    speed: entry.speed,
    rank,
    state: STATE[section],
    ask: "",
    taskId: null,
    conversationId: null,
    doneAt: null,
  };
  if (entry.kind === "approval") {
    const record = entry.record as OldRecords["approvals"][number];
    const bot = botOf(bots, record.action.botId);
    return {
      ...base,
      kind: "approval",
      sourceId: record.id,
      ask: "approve",
      title: approvalTitle(record.action, bot.name),
      detail: null,
      bots: [bot],
      raisedAt: record.createdAt,
      updatedAt: record.createdAt,
    };
  }
  if (entry.kind === "question") {
    const record = entry.record as OldRecords["questions"][number];
    return {
      ...base,
      kind: "question",
      sourceId: record.id,
      ask: "answer",
      // The Bot's words, markdown and all, as a row says them: in one line, plain.
      title: plainMarkdown(record.question),
      detail: record.why ?? null,
      bots: [botOf(bots, record.botId)],
      raisedAt: record.createdAt,
      updatedAt: record.createdAt,
    };
  }
  if (entry.kind === "item") {
    const record = entry.record as OldRecords["items"][number];
    return {
      ...base,
      kind: "item",
      sourceId: record.id,
      title: record.title,
      detail: record.detail ?? null,
      bots: [botOf(bots, record.botId)],
      raisedAt: record.createdAt,
      updatedAt: record.createdAt,
    };
  }
  if (entry.kind === "task") {
    const record = entry.record as OldRecords["tasks"][number];
    return {
      ...base,
      kind: "task",
      sourceId: record.id,
      title: record.title,
      detail: record.next ?? null,
      bots: [botOf(bots, record.botId)],
      taskId: record.id,
      conversationId: record.conversationId ?? null,
      raisedAt: record.createdAt,
      updatedAt: record.updatedAt,
      doneAt: section === "done" ? record.resolvedAt : null,
    };
  }
  // Listed: only from a server's list, which this server doesn't have.
  const said = entry.record;
  return {
    ...base,
    kind: String(said.kind),
    sourceId: said.sourceId,
    title: said.title,
    detail: said.detail,
    bots: said.bots?.length ? said.bots : [botOf(bots, "")],
    conversationId: said.conversationId ?? null,
    taskId: said.taskId ?? null,
    raisedAt: "",
    updatedAt: "",
  };
}

/** The old list, placed by the phone's own rule (Now first, what blocks a Bot first), as Inbox rows in that order. */
export function oldEntries(
  records: OldRecords,
  now = new Date(),
): InboxEntry[] {
  const list = buildTaskList(records, null, now);
  const sections: TaskSection[] = ["needs_you", "being_handled", "done"];
  let rank = 0;
  return sections.flatMap((section) =>
    list[section].map((entry) => rowOf(entry, section, ++rank, records.bots)),
  );
}

/** A finished task as a row of Done's history, where the server keeps no history: the tasks it still holds. */
export function resolvedTaskEntry(task: Task): InboxEntry {
  return {
    id: `task:${task.id}`,
    kind: "task",
    sourceId: task.id,
    state: "done",
    speed: "today",
    rank: 1,
    title: task.title,
    detail: null,
    ask: "",
    bots: [{ id: task.botId, name: "", avatarSeed: null, role: "holder" }],
    taskId: task.id,
    conversationId: task.conversationId ?? null,
    raisedAt: task.createdAt,
    updatedAt: task.updatedAt,
    doneAt: task.resolvedAt ?? task.updatedAt,
  };
}

/** An item the person hid, as a row of Dismissed's history, where the server keeps no history. */
export function hiddenItemEntry(item: CheckInItem): InboxEntry {
  return {
    id: `item:${item.id}`,
    kind: "item",
    sourceId: item.id,
    state: "dismissed",
    speed: "today",
    rank: 1,
    title: item.title,
    detail: item.detail ?? null,
    ask: "",
    bots: [{ id: item.botId, name: "", avatarSeed: null, role: "holder" }],
    taskId: null,
    conversationId: null,
    raisedAt: item.createdAt,
    // A hidden item is resolved when it was hidden.
    updatedAt: item.resolvedAt ?? item.createdAt,
    doneAt: null,
    dismissedAt: item.resolvedAt ?? item.createdAt,
  };
}
