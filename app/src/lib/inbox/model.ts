import { jobHeld } from "@openbot/shared/job-end";
import { JOB_HELD_LABEL } from "@openbot/shared/job-end-words";
import { formatDateTime } from "@openbot/shared/time-text";
import type {
  TaskListDay,
  TaskListEntry,
  TaskListResult,
} from "@/lib/api/generated/model";
import { windowTitle } from "@/lib/window-title";
import { INBOX_WORDS, WAITING_WORDS } from "./words";

/** A moment as the person's day reads it, in the zone the server counts their day in. */
function clock(
  at: number,
  zone: string | undefined,
  shape: Intl.DateTimeFormatOptions,
): string {
  try {
    return formatDateTime(at, {
      ...shape,
      ...(zone ? { timeZone: zone } : {}),
    });
  } catch {
    // A zone this browser doesn't know: its own zone, rather than nothing.
    return formatDateTime(at, shape);
  }
}

/**
 * WHEN, ON A ROW'S SECOND LINE: the time of day for today ("10:51 AM"), Yesterday, or the date, as the
 * design's rows say it. Today is the server's business day (`day`), never this device's clock, so a
 * row raised just before the person's midnight doesn't read as today on a device in another zone.
 */
export function rowWhen(
  entry: Pick<TaskListEntry, "doneAt" | "updatedAt">,
  day: TaskListDay | null | undefined,
): string {
  const at = Date.parse(entry.doneAt ?? entry.updatedAt);
  if (Number.isNaN(at)) return "";
  const zone = day?.timeZone || undefined;
  const start = day ? Date.parse(day.startsAt) : Number.NaN;
  if (Number.isNaN(start) || at >= start)
    return clock(at, zone, { hour: "numeric", minute: "2-digit" });
  if (at >= start - 86_400_000) return "Yesterday";
  return clock(at, zone, { day: "numeric", month: "short" });
}

/**
 * "Trying again at 10:51 AM": a task waiting out a failure that passes, at the moment the server
 * holds its turn until (`tryingAgainAt`). Empty when it isn't waiting to try again.
 */
export function tryingAgainWords(
  at: string | null | undefined,
  zone?: string,
): string {
  const moment = at ? Date.parse(at) : Number.NaN;
  if (Number.isNaN(moment)) return "";
  return `Trying again at ${clock(moment, zone || undefined, { hour: "numeric", minute: "2-digit" })}`;
}

/**
 * What a row's second line says instead of when, where the entry's state is the news: a task its
 * Bot says looks done, or one that couldn't finish. As the design's `meta`: a status replaces the time.
 */
export function rowNote(
  entry: Pick<
    TaskListEntry,
    "state" | "kind" | "ask" | "looksDone" | "reconnect"
  > &
    Partial<Pick<TaskListEntry, "waitingOn" | "tryingAgainAt" | "jobState">>,
  day?: TaskListDay | null,
): string {
  if (entry.state === "being_handled") {
    /*
     * Waiting out a failure that passes (a rate limit, a service that didn't answer): when it tries
     * again by itself, the moment the server holds its turn until, so a long wait reads as a wait.
     */
    const again = tryingAgainWords(entry.tryingAgainAt, day?.timeZone);
    if (again) return again;
    /*
     * In progress: that the person took it over, as its job's state says (`jobState`, from a server
     * that sends it), else what its Bot is on, in the words the Bot's Tasks tab and the old list say
     * it. Held by the one rule the phone reads (`jobHeld`).
     */
    if (jobHeld(entry)) return JOB_HELD_LABEL;
    return entry.waitingOn ? (WAITING_WORDS[entry.waitingOn] ?? "") : "";
  }
  if (entry.state !== "needs_you" || entry.kind !== "task") return "";
  if (entry.looksDone) return "Ready for review";
  // Stopped on an app whose account is signed out, as the server says (`reconnect`).
  if (entry.reconnect) return `${entry.reconnect.name} is offline`;
  if (entry.ask === "retry") return "Couldn’t finish";
  return "";
}

/*
 * INBOX: THE PERSON'S ONE WORK LIST ACROSS EVERY BOT, AS RULES. The page (components/inbox) and the
 * badges that count it (the rail, the phone's tab bar) all read these, so a row and its count never
 * disagree.
 *
 * The list is the server's Tasks list (listTaskListEntries, api/openapi/tasks.yaml), already ranked:
 * needs_you (its `now` entries first), being_handled, then done today in the person's own time zone.
 * Inbox never sorts it again and never mounts the Chief of Staff to fill it: reading it starts
 * nothing. Its three tabs are those three states, by the design's names:
 *
 * - For review: needs_you, split into Now (`speed` now) and Today, less anything the person saved
 *   for Later (`entry.later`), which sits in its own Later section under For review until they bring
 *   it back. Its count is the server's: needsYou less later.
 * - In progress: being_handled.
 * - Done today: done.
 */

export type InboxTab = "review" | "progress" | "done";

export const INBOX_TABS: readonly InboxTab[] = ["review", "progress", "done"];

/** Each tab's name, as the design writes it. */
export const TAB_NAMES: Record<InboxTab, string> = {
  review: INBOX_WORDS.review,
  progress: INBOX_WORDS.progress,
  done: INBOX_WORDS.doneToday,
};

/** What each tab says when it has nothing in it. Never "caught up" while it is still loading. */
export const TAB_EMPTY: Record<InboxTab, string> = {
  review: "You’re caught up.",
  progress: "No tasks in progress.",
  done: "Nothing finished today.",
};

/** The tab an entry is listed under, by where it stands. An unknown state reads as For review. */
export function tabOf(entry: Pick<TaskListEntry, "state">): InboxTab {
  if (entry.state === "being_handled") return "progress";
  if (entry.state === "done") return "done";
  return "review";
}

/** A tab from a search param, or the first one for anything else. */
export function parseTab(value: unknown): InboxTab {
  return value === "progress" || value === "done" ? value : "review";
}

export type InboxLists = {
  /** For review's urgent part: `now` entries, still in the server's order. */
  now: TaskListEntry[];
  /** For review's rest, in the server's order. */
  today: TaskListEntry[];
  /** Saved for Later: listed under For review, apart, with Bring back. */
  later: TaskListEntry[];
  progress: TaskListEntry[];
  done: TaskListEntry[];
};

/**
 * The list cut into the page's parts, keeping the server's order inside each. `laterIds` are the
 * entries the person saved for Later (by entry id).
 */
export function inboxLists(
  entries: readonly TaskListEntry[],
  laterIds: ReadonlySet<string> = new Set(),
): InboxLists {
  const lists: InboxLists = {
    now: [],
    today: [],
    later: [],
    progress: [],
    done: [],
  };
  const seen = new Set<string>();
  for (const entry of entries) {
    // Dismissed is off the list; a server's history carries it, never Inbox's tabs.
    if (entry.state === "dismissed") continue;
    // One row per entry id, whatever the pages repeat. Never deduplicated by task id: an approval and
    // the task it belongs to are two things to review.
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    const tab = tabOf(entry);
    if (tab === "progress") lists.progress.push(entry);
    else if (tab === "done") lists.done.push(entry);
    else if (entry.later || laterIds.has(entry.id)) lists.later.push(entry);
    else if (entry.speed === "now") lists.now.push(entry);
    else lists.today.push(entry);
  }
  return lists;
}

/**
 * How many are for review: the server's count of Needs you, less what the person put off for Later.
 * Never a sum of per-Bot counts. Null until the list has been read, so a badge shows nothing rather
 * than a guess.
 */
export function forReviewCount(
  needsYou: number | undefined,
  later: number,
): number | null {
  if (needsYou === undefined) return null;
  return Math.max(0, needsYou - later);
}

/** What the row's button says, and whether it opens in place (Review, Answer) or goes elsewhere. */
export type RowAction = {
  label: "Review" | "Answer" | "Open" | "Reconnect";
  /** The icon beside it, by what the entry is. */
  mark:
    | "approval"
    | "question"
    | "task"
    | "finding"
    | "computer"
    | "alert"
    | "open";
  /** Opens the row in place (aria-expanded). Open goes to where the entry is worked on instead. */
  expands: boolean;
};

export function rowAction(entry: TaskListEntry): RowAction {
  if (entry.state !== "needs_you") {
    return { label: "Open", mark: "open", expands: false };
  }
  if (entry.kind === "item")
    return { label: "Review", mark: "finding", expands: false };
  // A card asked in a conversation (an approval card, a choice, a form) is answered where it was
  // asked: its button opens the conversation, as the old list's Open did. A run paused at its limit
  // opens its own card under the row.
  if (entry.kind === "card" && !entry.pausedRun)
    return entry.ask === "approval"
      ? { label: "Review", mark: "approval", expands: false }
      : { label: "Answer", mark: "question", expands: false };
  if (
    entry.kind === "approval" ||
    (entry.kind === "card" && entry.ask === "approval")
  )
    return { label: "Review", mark: "approval", expands: true };
  if (entry.kind === "question" || entry.kind === "card")
    return {
      label: entry.pausedRun ? "Review" : "Answer",
      mark: "question",
      expands: true,
    };
  // Its app's account is signed out: Reconnect opens in place, with the app's own Reconnect.
  if (entry.kind === "task" && entry.reconnect)
    return { label: "Reconnect", mark: "alert", expands: true };
  // A hand-off between Bots: its conversation, or, stalled with none, the Activity of the Bot it came
  // from, where it is carried on (the old list's Open, AnswerHereRow).
  if (entry.kind === "handoff")
    return { label: "Open", mark: "open", expands: false };
  if (entry.kind === "task")
    return entry.ask === "retry"
      ? { label: "Review", mark: "alert", expands: true }
      : entry.ask === "input"
        ? { label: "Answer", mark: "question", expands: true }
        : // A tick only where its Bot says it looks done, as the design marks a result ready to review.
          {
            label: "Review",
            mark: entry.looksDone ? "task" : "alert",
            expands: true,
          };
  // Anything a newer server lists that this app doesn't know: where it is worked on, or under the row.
  return entry.conversationId
    ? { label: "Open", mark: "open", expands: false }
    : { label: "Review", mark: "alert", expands: true };
}

/**
 * Whether the person can take the entry off For review here. Where the server serves Inbox
 * (`inbox` on getDeployment), anything waiting on them (dismissTaskListEntry): it answers, declines
 * and stops nothing, and ends by itself when the entry changes. On an older server only what it can
 * dismiss already: a finding (dismissCheckInItem) and a question (dismissQuestion).
 */
export function dismissable(
  entry: TaskListEntry,
  inboxServed = false,
): boolean {
  if (entry.state !== "needs_you") return false;
  return inboxServed || entry.kind === "item" || entry.kind === "question";
}

/** The holder Bot first, as the server lists them; the one the row is drawn in. */
export function rowBot(entry: Pick<TaskListEntry, "bots">) {
  return entry.bots.find((bot) => bot.role === "holder") ?? entry.bots[0];
}

/**
 * Focus after a row leaves the list: the next row, else the one before, else nothing (the caller
 * focuses the active tab). Found by key in the list as it was, among the keys still listed, never by
 * index, so a whole section going still lands on a real row.
 */
export function nextFocus(
  before: readonly string[],
  removed: string,
  after: ReadonlySet<string>,
): string | null {
  const at = before.indexOf(removed);
  if (at < 0) return null;
  for (const key of before.slice(at + 1)) if (after.has(key)) return key;
  for (const key of before.slice(0, at).reverse())
    if (after.has(key)) return key;
  return null;
}

/**
 * What Copy puts on the clipboard for a task's row: what its last finished turn came to (`result`),
 * its words whole, with the kind of what it made ("document", "slides") for "Copy document", or null
 * for a plain Copy. Null when there is nothing to copy, and on a server from before `result`, so the
 * row has no Copy.
 */
export function resultToCopy(entry: TaskListEntry): TaskListResult | null {
  const result = entry.result;
  if (entry.kind !== "task" || !result?.text.trim()) return null;
  return { text: result.text, label: result.label?.trim() || null };
}

/** Copy's words: "Copy document" for a result of a kind, else "Copy". */
export function copyWords(result: TaskListResult): string {
  return result.label ? `Copy ${result.label}` : "Copy";
}

/** How long the Dismissed bar stays: 6.5 s, started again whenever it is hovered or focused at its end. */
export const UNDO_MS = 6_500;

/** The document's title on the page: "Inbox · OpenBot", or "{detail} · Inbox · OpenBot". */
export function inboxTitle(detail?: string): string {
  return windowTitle(detail, "Inbox");
}
