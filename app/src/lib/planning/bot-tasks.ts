import { INBOX_WORDS } from "@openbot/shared/inbox-words";
import { jobHeld } from "@openbot/shared/job-end";
import { JOB_HELD_LABEL } from "@openbot/shared/job-end-words";
import type { TaskListEntry } from "@/lib/api/generated/model";
import { groupTasksList } from "@/lib/tasks-list/groups";
import { pausedEntry } from "@/lib/tasks-list/paused-run";

/*
 * ONE BOT'S TASKS, AS ITS PANEL LISTS THEM. The side panel's Tasks tab shows what one Bot holds on the
 * person's Tasks list (`listTaskListEntries`), in the server's order and in its three groups, so the
 * tab, the Inbox and the Bot rail's counts never disagree about what waits on the person:
 *
 * - For review: what needs the person (`needs_you`): a task to read or try again, an approval, a
 *   question, a run paused at its limit, something the Bot found.
 * - In progress: what the Bot is working on (`being_handled`).
 * - Done: what was finished, folded.
 *
 * Only entries the Bot holds are listed (`role: holder`): an item the Chief of Staff raised from what
 * this Bot found belongs to the Chief of Staff's list, not to this one.
 */

export type BotTaskGroups = {
  review: TaskListEntry[];
  progress: TaskListEntry[];
  done: TaskListEntry[];
};

/** Whether this Bot holds the entry: raised the item, asks the question, works the task. */
export function heldBy(entry: TaskListEntry, botId: string): boolean {
  return entry.bots.some((bot) => bot.id === botId && bot.role === "holder");
}

/** The Bot's entries, grouped as its Tasks tab shows them, each group in the server's order. */
export function botTaskGroups(
  entries: readonly TaskListEntry[],
  botId: string,
): BotTaskGroups {
  const { needsYou, beingHandled, done } = groupTasksList(
    entries.filter((entry) => heldBy(entry, botId)),
  );
  return { review: needsYou, progress: beingHandled, done };
}

/** What a row's answer button does, by what the entry is and where it stands. */
export type RowAnswer =
  /** A task its Bot says looks finished: Mark done and Keep open. */
  | "review-done"
  /** A task that couldn't finish: Try again, and Mark done. */
  | "retry"
  /** An approval asked outside a conversation card: Review opens what it would do, with its answers. */
  | "approve"
  /** A question: Answer opens a box to answer in. */
  | "answer"
  /** A run paused at its limit: Answer opens Keep going and Stop here. */
  | "paused"
  /** Answered in its conversation: the button opens it there. */
  | "open-review"
  | "open-answer"
  /** A task its Bot is working on: Stop. */
  | "stop"
  /** A task marked done: Reopen. */
  | "reopen"
  | null;

/**
 * The one answer a row offers. A card in a conversation (an approval card, a choice, a form) is
 * answered where it was asked, so its button opens it there; an approval or a question the inbox holds
 * is answered on the row, as everywhere the Tasks list draws it.
 */
export function rowAnswer(entry: TaskListEntry): RowAnswer {
  if (entry.state === "needs_you") {
    if (pausedEntry(entry)) return "paused";
    switch (entry.kind) {
      case "task":
        if (entry.looksDone) return "review-done";
        if (entry.ask === "retry") return "retry";
        return entry.conversationId ? "open-answer" : null;
      case "approval":
        return "approve";
      case "question":
        return "answer";
      case "card":
        return entry.ask === "approval" ? "open-review" : "open-answer";
      case "item":
        return "open-review";
      default:
        return entry.conversationId ? "open-review" : null;
    }
  }
  if (entry.kind !== "task") return null;
  if (entry.state === "being_handled") return "stop";
  return entry.doneAt ? "reopen" : null;
}

/** What a waiting entry asks, as its row's quiet line starts. */
const ASKS: Record<string, string> = {
  approval: "Needs approval",
  question: "Needs a reply",
  input: "Needs a reply",
  review: "Ready for review",
  retry: "Couldn't finish",
  decision: "Needs a decision",
  action: "Needs action",
  information: "For information",
};

/** What an entry being handled is on. */
const WAITING: Record<string, string> = {
  working: "Working on it",
  app: "Waiting on a connector",
  bot: "Waiting on another Bot",
  approval: "Finishing the rest",
};

/**
 * A row's status in a word or two, before its time: what it asks of the person, what it is on, or
 * Done. A word a newer server sends that this app doesn't know says the group's own word.
 */
export function rowStatus(entry: TaskListEntry): string {
  if (entry.state === "needs_you") {
    if (pausedEntry(entry)) return "Needs a decision";
    if (entry.kind === "task" && entry.looksDone) return "Ready for review";
    return ASKS[entry.ask] ?? INBOX_WORDS.review;
  }
  if (entry.state === "being_handled") {
    // Taken over by the person, as its job's state says (`jobHeld`): theirs, never "Working".
    if (jobHeld(entry)) return JOB_HELD_LABEL;
    return (
      (entry.waitingOn ? WAITING[entry.waitingOn] : undefined) ?? "Working"
    );
  }
  return "Done";
}

/** The icon a row starts with, by what it is and where it stands. */
export type RowIcon =
  | "task"
  | "approval"
  | "question"
  | "paused"
  | "failed"
  | "working"
  | "held"
  | "done"
  | "found";

export function rowIcon(entry: TaskListEntry): RowIcon {
  if (entry.state === "done") return "done";
  if (entry.state === "being_handled")
    return jobHeld(entry) ? "held" : "working";
  if (pausedEntry(entry)) return "paused";
  if (entry.kind === "approval") return "approval";
  if (entry.kind === "card")
    return entry.ask === "approval" ? "approval" : "question";
  if (entry.kind === "question") return "question";
  if (entry.kind === "task")
    return entry.ask === "retry"
      ? "failed"
      : entry.looksDone
        ? "task"
        : "question";
  return "found";
}

/**
 * Whether the row stacks its answers under its words, rather than beside them: a task to review or
 * try again shows what it found and two answers, as the design's Tasks tab does.
 */
export function stacked(answer: RowAnswer): boolean {
  return answer === "review-done" || answer === "retry";
}
