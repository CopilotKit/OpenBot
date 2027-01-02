/**
 * Inbox on the phone, in the new design: the person's work list across their Bots, in place of Tasks. These are its
 * rules, free of the app's packages so tests read them.
 *
 * - THE SERVER'S RANKING IS KEPT. On a server that serves Inbox (`inbox` on getDeployment), the list is the server's
 *   own list (listTaskListEntries), read a page at a time with its cursor, each entry keeping its id, its source (`kind`
 *   and `sourceId`), its rank and its claim (`looksDone`). Nothing the phone holds is merged into it: the server leaves
 *   work out on purpose (work an approval or a question already stands for, delegated results, yesterday's), and
 *   merging the phone's own records back in brought them back or counted them twice.
 * - The phone's own projection (../task-list.ts) is used only where the server has no list at all. An error, or a row
 *   missing from the first page, never sends the phone to the old list.
 * - Tabs: For review is what waits on the person and isn't saved for Later; Later is listed under it; In progress is what
 *   a Bot is on; Done today is what was finished on the person's business day, the server's day, never the device's.
 * - Swipes only look or dismiss (./sweep.ts): no swipe starts work, answers, approves or takes over.
 */

import type {
  TaskListCounts,
  TaskListDay,
  TaskListEntry,
} from "../api/generated/model";
import { rankedOrder } from "../shared-copy/asked-order";
import { INBOX_WORDS } from "../shared-copy/inbox-words";
import { jobHeld } from "../shared-copy/job-end";
import { JOB_HELD_LABEL } from "../shared-copy/job-end-words";
import { formatDate, formatTime } from "../shared-copy/tool-name";

/** What of an entry the Inbox reads. Every enum is open: a value it doesn't know reads as the nearest it does. */
export type InboxEntry = Pick<
  TaskListEntry,
  | "id"
  | "kind"
  | "sourceId"
  | "state"
  | "speed"
  | "rank"
  | "title"
  | "detail"
  | "ask"
  | "bots"
  | "taskId"
  | "conversationId"
  | "raisedAt"
  | "updatedAt"
  | "doneAt"
> &
  Partial<
    Pick<
      TaskListEntry,
      | "later"
      | "dismissedAt"
      | "day"
      | "pausedRun"
      | "looksDone"
      | "link"
      | "sourceApp"
      | "returnedAt"
      | "waitingOn"
      | "jobState"
    >
  > & {
    /** From the checks across Bots (the coordinator's Bot, in the new design), as {@link fromChecks} reads it. */
    checks?: boolean;
  };

/** The screen's name, where Tasks was. */
export const INBOX_TITLE = "Inbox";

/** The three tabs, in order, and their names. */
export type InboxTab = "review" | "progress" | "done";
export const INBOX_TABS: readonly { tab: InboxTab; label: string }[] = [
  { tab: "review", label: INBOX_WORDS.review },
  { tab: "progress", label: INBOX_WORDS.progress },
  { tab: "done", label: INBOX_WORDS.doneToday },
];

/** Where an entry is drawn: one of the tabs, the Later list under For review, or nowhere (dismissed). */
export type InboxPlace = InboxTab | "later" | null;

/**
 * Where an entry goes. A state the phone doesn't know reads as waiting on the person, so nothing that may need them is
 * hidden; a dismissed entry is in no tab (only in the history of what was dismissed).
 */
export function placeOf(
  entry: Pick<InboxEntry, "state" | "later">,
): InboxPlace {
  if (entry.state === "dismissed") return null;
  if (entry.state === "being_handled") return "progress";
  if (entry.state === "done") return "done";
  return entry.later ? "later" : "review";
}

/** The entries of one place, in the server's rank (the order it sent them in, where two say the same rank). */
export function entriesIn<T extends InboxEntry>(
  entries: readonly T[],
  place: Exclude<InboxPlace, null>,
): T[] {
  return entries
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => placeOf(entry) === place)
    .sort((a, b) =>
      rankedOrder(
        { id: a.entry.id, rank: a.entry.rank, index: a.index },
        { id: b.entry.id, rank: b.entry.rank, index: b.index },
      ),
    )
    .map(({ entry }) => entry);
}

/**
 * How many are for review: the server's count of its whole list where it has one (Needs you less what was saved for
 * Later), so an entry past the pages read still counts; else what the phone holds.
 */
export function forReviewCount(
  counts: Partial<TaskListCounts> | undefined | null,
  entries: readonly InboxEntry[],
): number {
  if (typeof counts?.needsYou === "number" && counts.needsYou >= 0)
    return Math.max(0, counts.needsYou - (counts.later ?? 0));
  return entries.filter((entry) => placeOf(entry) === "review").length;
}

/** How many of a tab the server says the whole list has, or null where it doesn't say. */
export function tabTotal(
  tab: InboxTab,
  counts: Partial<TaskListCounts> | undefined | null,
): number | null {
  if (!counts) return null;
  if (tab === "review") return forReviewCount(counts, []);
  const total = tab === "progress" ? counts.beingHandled : counts.done;
  return typeof total === "number" && total >= 0 ? total : null;
}

/** Now and Today, the subheads of For review: what can't wait first, each in the server's rank. */
export function bySpeed<T extends Pick<InboxEntry, "speed">>(
  entries: readonly T[],
): { speed: "now" | "today"; entries: T[] }[] {
  const now = entries.filter((entry) => entry.speed === "now");
  const today = entries.filter((entry) => entry.speed !== "now");
  return [
    ...(now.length ? [{ speed: "now" as const, entries: now }] : []),
    ...(today.length ? [{ speed: "today" as const, entries: today }] : []),
  ];
}

export const SPEED_TITLES = { now: "Now", today: "Today" } as const;

/** A line of a tab's list: a subhead (Now with its dot), an entry, or what an empty tab says. */
export type InboxLine<T extends InboxEntry = InboxEntry> =
  | { kind: "subhead"; key: string; text: string; now?: boolean }
  | { kind: "entry"; key: string; entry: T }
  | { kind: "empty"; key: string; text: string };

/**
 * A tab's lines, in the order the screen draws them, and the one place they are built: the screen and the
 * development gallery both draw from here, so the gallery shows what the screen ships. For review is Now, then Today,
 * each under its subhead, then what was saved for Later under "Later · n"; the other tabs are their entries alone. An
 * empty tab says so once the list has loaded.
 */
export function tabLines<T extends InboxEntry>(
  entries: readonly T[],
  tab: InboxTab,
  { loaded, laterCount }: { loaded: boolean; laterCount?: number | null },
): InboxLine<T>[] {
  const entry = (one: T): InboxLine<T> => ({
    kind: "entry",
    key: `list:${one.id}`,
    entry: one,
  });
  const out: InboxLine<T>[] = [];
  if (tab !== "review") {
    const here = entriesIn(entries, tab);
    out.push(...here.map(entry));
    if (!here.length && loaded)
      out.push({ kind: "empty", key: "empty", text: EMPTY_TAB[tab] });
    return out;
  }
  for (const group of bySpeed(entriesIn(entries, "review")))
    out.push(
      {
        kind: "subhead",
        key: `h:${group.speed}`,
        text: SPEED_TITLES[group.speed],
        now: group.speed === "now",
      },
      ...group.entries.map(entry),
    );
  if (!out.length && loaded)
    out.push({ kind: "empty", key: "empty", text: EMPTY_TAB.review });
  const later = entriesIn(entries, "later");
  if (later.length)
    out.push(
      {
        kind: "subhead",
        key: "h:later",
        text: `Later · ${laterCount ?? later.length}`,
      },
      ...later.map(entry),
    );
  return out;
}

/** The word on a row's review button: Answer where a Bot asked a question, else Review. */
export function reviewVerb(entry: Pick<InboxEntry, "kind" | "ask">): string {
  const ask = String(entry.ask ?? "").toLowerCase();
  return entry.kind === "question" || ask === "answer" ? "Answer" : "Review";
}

/** The Bot that holds an entry: the first of its Bots. */
export function holderOf(entry: Pick<InboxEntry, "bots">) {
  return entry.bots?.[0];
}

/**
 * An entry as a row says who it is from: a Bot the person's lists leave out (the coordinator's, in the new design) is
 * named by `from` ("Checks across Bots", ../use-listed-bots.ts), with no orb of its own, so no row names or paints it:
 * the entry is marked `checks`, and its row leads with the checks' own mark (`rowLead`). The row still opens in place
 * on the finding.
 */
export function fromChecks(
  entry: InboxEntry,
  from: (botId: string, name: string) => string,
): InboxEntry {
  if (!(entry.bots ?? []).some((bot) => from(bot.id, bot.name) !== bot.name))
    return entry;
  return {
    ...entry,
    checks: true,
    bots: entry.bots.map((bot) => {
      const name = from(bot.id, bot.name);
      return name === bot.name
        ? bot
        : { id: bot.id, name, avatarSeed: null, role: bot.role };
    }),
  };
}

/** A time as the person reads it, in their own zone (the server's day), never the device's. */
export function clockTime(at: string, timeZone?: string): string {
  const when = new Date(at);
  if (Number.isNaN(when.getTime())) return "";
  // Through the shared time text, so "10:51 AM" never breaks before AM, on every engine alike.
  const shape = { hour: "numeric", minute: "2-digit" } as const;
  try {
    return formatTime(
      when,
      { ...shape, ...(timeZone ? { timeZone } : {}) },
      "en-US",
    );
  } catch {
    // A zone this phone doesn't know: its own clock, rather than no time.
    return formatTime(when, shape, "en-US");
  }
}

/** The calendar day a moment falls on in a zone, YYYY-MM-DD. */
export function dayIn(at: string, timeZone?: string): string | null {
  const when = new Date(at);
  if (Number.isNaN(when.getTime())) return null;
  try {
    // en-CA writes dates as YYYY-MM-DD.
    return (
      formatDate(
        when,
        {
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          ...(timeZone ? { timeZone } : {}),
        },
        "en-CA",
      ) || null
    );
  } catch {
    return null;
  }
}

/**
 * The line under a row's title: the Bot that holds it, then what it's waiting on, or the time it reached the list (or
 * was done), in the person's zone; a day other than today says its day instead.
 */
export function rowMeta(
  entry: InboxEntry,
  day: Pick<TaskListDay, "date" | "timeZone"> | null | undefined,
): string {
  const bot = holderOf(entry)?.name;
  const at =
    (entry.state === "done" ? entry.doneAt : null) ??
    (entry.state === "dismissed" ? entry.dismissedAt : null) ??
    entry.raisedAt;
  let when = "";
  // Taken over by the person, as its job's state says: theirs, said in place of the time (`jobHeld`).
  if (entry.state === "being_handled" && jobHeld(entry)) when = JOB_HELD_LABEL;
  else if (entry.state === "being_handled" && entry.waitingOn) when = "";
  else if (at) {
    const on = entry.day ?? dayIn(at, day?.timeZone);
    when =
      day && on && on !== day.date
        ? dayLabel(on, day.date)
        : clockTime(at, day?.timeZone);
  }
  return [bot, when].filter(Boolean).join(" · ");
}

/** Today, Yesterday, or the date, for a YYYY-MM-DD day against the person's today. */
export function dayLabel(on: string, today: string): string {
  if (on === today) return "Today";
  if (on === shiftDay(today, -1)) return "Yesterday";
  const [year, month, date] = on.split("-").map(Number);
  if (!year || !month || !date) return on;
  const asDate = new Date(Date.UTC(year, month - 1, date));
  const sameYear = today.slice(0, 4) === on.slice(0, 4);
  return formatDate(
    asDate,
    {
      month: "short",
      day: "numeric",
      ...(sameYear ? {} : { year: "numeric" }),
      timeZone: "UTC",
    },
    "en-US",
  );
}

/** A YYYY-MM-DD day moved by whole days. */
export function shiftDay(day: string, by: number): string {
  const [year, month, date] = day.split("-").map(Number);
  if (!year || !month || !date) return day;
  const moved = new Date(Date.UTC(year, month - 1, date + by));
  return moved.toISOString().slice(0, 10);
}

/**
 * The history (what was finished, or dismissed, on any day) grouped by the person's day: Today, Yesterday, then each
 * date, newest first as the server sends it. An entry with no day goes with the one before it.
 */
export function historyGroups<T extends Pick<InboxEntry, "day">>(
  entries: readonly T[],
  today: string,
): { label: string; day: string; entries: T[] }[] {
  const groups: { label: string; day: string; entries: T[] }[] = [];
  for (const entry of entries) {
    const on = entry.day ?? groups.at(-1)?.day ?? today;
    const last = groups.at(-1);
    if (last && last.day === on) last.entries.push(entry);
    else groups.push({ label: dayLabel(on, today), day: on, entries: [entry] });
  }
  return groups;
}

/**
 * What an old link names: an item (`tasks?itemId=`, a Now push), an approval or a question (`approvals?requestId=`),
 * or an entry by its id on the list.
 */
export type InboxTarget = {
  itemId?: string | undefined;
  requestId?: string | undefined;
  entryId?: string | undefined;
};

export function hasTarget(target: InboxTarget): boolean {
  return Boolean(target.itemId || target.requestId || target.entryId);
}

/**
 * Whether an entry is the one a link names, whatever its kind. Every row can be the one: an item, an approval, a
 * question, a task, a card or a hand-off, by its entry id or by the id of what it is.
 */
export function isTarget(
  entry: Pick<InboxEntry, "id" | "kind" | "sourceId">,
  target: InboxTarget,
): boolean {
  if (target.entryId && entry.id === target.entryId) return true;
  for (const id of [target.itemId, target.requestId]) {
    if (!id) continue;
    if (entry.sourceId === id) return true;
    if (entry.id === id || entry.id === `${entry.kind}:${id}`) return true;
  }
  return false;
}

/**
 * Where the search for a linked row stands: found; still reading pages (the list goes on); or unavailable, once the
 * whole list was read without it, or a read failed. A row missing from the first page is never "unavailable" while
 * more pages remain.
 */
export type TargetSearch =
  | { state: "none" }
  | { state: "found"; entry: InboxEntry; place: InboxPlace }
  | { state: "searching" }
  | { state: "unavailable"; reason: "gone" | "failed" };

export function searchTarget(
  entries: readonly InboxEntry[],
  target: InboxTarget,
  list: { more: boolean; failed: boolean },
): TargetSearch {
  if (!hasTarget(target)) return { state: "none" };
  const entry = entries.find((one) => isTarget(one, target));
  if (entry) return { state: "found", entry, place: placeOf(entry) };
  if (list.failed) return { state: "unavailable", reason: "failed" };
  if (list.more) return { state: "searching" };
  return { state: "unavailable", reason: "gone" };
}

/** What the Inbox says of a linked row it can't show. */
export const TARGET_GONE =
  "That's no longer in your Inbox. It may have been answered, finished or dismissed.";
export const TARGET_FAILED =
  "Couldn't look for it in your Inbox. Pull to try again.";

/** What a tab says when it has nothing. */
export const EMPTY_TAB: Record<InboxTab, string> = {
  review: "Nothing for review",
  progress: "Nothing in progress",
  done: "Nothing done today",
};

/** The toast after a dismissal, and the time it stays: 6.5 seconds, started again while the person touches it. */
export const DISMISSED = "Dismissed from review";
export const UNDO_MS = 6500;

/**
 * Whether the person can dismiss an entry from review here. A server that serves Inbox dismisses anything waiting on
 * the person (dismissTaskListEntry); one that doesn't hides only what a Bot raised (dismissCheckInItem).
 */
export function canDismiss(
  entry: Pick<InboxEntry, "state" | "kind">,
  inboxServed: boolean,
): boolean {
  const waiting = placeOf({ state: entry.state, later: null }) === "review";
  if (!waiting) return false;
  return inboxServed || entry.kind === "item";
}

/** The kinds a request (S2) stands for, so Later and Bring back find the entry's request. */
export function requestSourceKinds(kind: string): readonly string[] {
  if (kind === "approval") return ["approval"];
  if (kind === "question") return ["question"];
  if (kind === "card") return ["card", "paused_run", "interrupt"];
  return [];
}

/** The request an entry stands for, matched by its source, or undefined. */
export function requestFor<
  R extends { source: { kind: string; id: string }; state: string },
>(entry: Pick<InboxEntry, "kind" | "sourceId">, requests: readonly R[]) {
  const kinds = requestSourceKinds(String(entry.kind));
  return requests.find(
    (request) =>
      kinds.includes(String(request.source.kind)) &&
      request.source.id === entry.sourceId,
  );
}

/** A server's refusal to bring back an entry, in its own words where it gave some. */
export const NOT_RESTORABLE = "TASK_LIST_ENTRY_NOT_RESTORABLE";
export const NOT_DISMISSIBLE = "TASK_LIST_ENTRY_NOT_DISMISSIBLE";
