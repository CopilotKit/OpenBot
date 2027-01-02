/**
 * Where the Inbox reads from and writes to: the one seam between the screen and the server.
 *
 * - The list: the server's own Tasks list (listTaskListEntries), a page at a time with its cursor, in its rank. Only a
 *   server with no list at all (it answers the address with 404 or 405 and no code of its own) gets the phone's own
 *   projection of today's records (../task-list.ts); any other failure is said as a failure and never swaps lists.
 * - History, what was finished or dismissed on any day: the server's (listTaskListHistory) where it serves Inbox
 *   (`inbox` on getDeployment), a page at a time, forever. Elsewhere, today's lists: the tasks it still keeps (the
 *   last 7 days) and the items the person hid, said to be partial.
 * - Writes: dismiss (dismissTaskListEntry, or dismissCheckInItem for an item where Inbox isn't served), restore
 *   (restoreTaskListEntry), and Later and Bring back on the request an entry stands for (deferRequest,
 *   bringBackRequest).
 *
 * Every key is under `needsYou`, so the socket's word that what waits on the person changed reads them all again.
 */
import type { QueryFunctionContext } from "@tanstack/react-query";
import { ApiError, ME, ORGANIZATION_ID } from "../api";
import { dismissCheckInItem } from "../api/generated/check-ins/check-ins";
import type {
  BotRequest,
  CheckInItem,
  LostBotItems,
  Task,
  TaskListCounts,
  TaskListDay,
} from "../api/generated/model";
import {
  bringBackRequest,
  deferRequest,
} from "../api/generated/requests/requests";
import {
  dismissTaskListEntry,
  listTaskListEntries,
  listTaskListHistory,
  restoreTaskListEntry,
} from "../api/generated/tasks/tasks";
import {
  KINDS,
  notOffered,
  type OpenRequestList,
  readOpenRequestsFor,
} from "../queries";
import type { InboxEntry } from "./inbox-model";
import { hiddenItemEntry, oldEntries, resolvedTaskEntry } from "./old-list";

/** How many entries one page asks for: the API's most. */
export const INBOX_PAGE = 100;

/** One page of the list, as the screen holds it. */
export type ListPage = {
  entries: InboxEntry[];
  nextCursor: string | null;
  counts?: Partial<TaskListCounts>;
  day?: TaskListDay;
  /** Bots the person can no longer use, whose items the server left out (first page only). */
  unavailable?: LostBotItems[];
  /** Read from today's records, not the server's list: the server has none. */
  projected?: boolean;
};

export const inboxKeys = {
  list: () => [...KINDS.needsYou, "inbox", "list"] as const,
  history: (view: HistoryView, served: boolean) =>
    [...KINDS.needsYou, "inbox", "history", view, served] as const,
  requests: () => [...KINDS.needsYou, "inbox", "requests"] as const,
};

/**
 * One page of the list. A server with no list answers the first page with the phone's own projection, said to be one.
 * `records` reads today's records, only then.
 */
export async function readListPage(
  cursor: string | undefined,
  records: () => Promise<Parameters<typeof oldEntries>[0]>,
): Promise<ListPage> {
  try {
    const page = await listTaskListEntries(ORGANIZATION_ID, ME, {
      limit: INBOX_PAGE,
      ...(cursor ? { cursor } : {}),
    });
    return {
      entries: page.entries,
      nextCursor: page.nextCursor ?? null,
      counts: page.counts,
      ...(page.day ? { day: page.day } : {}),
      ...(page.unavailable?.length ? { unavailable: page.unavailable } : {}),
    };
  } catch (error) {
    // Only a server without the list gets the old one; never a failure, never a later page.
    if (!cursor && notOffered(error, ["ORGANIZATION_NOT_FOUND"]))
      return {
        entries: oldEntries(await records()),
        nextCursor: null,
        projected: true,
      };
    throw error;
  }
}

export type HistoryView = "done" | "dismissed";

export type HistoryPage = {
  entries: InboxEntry[];
  nextCursor: string | null;
  day?: TaskListDay;
  /** Today's lists, where the server doesn't keep the history: only what it still holds. */
  partial?: boolean;
};

/**
 * One page of what was done or dismissed. Where the server serves Inbox, its history, newest first, every page there
 * is. Elsewhere, today's lists in one page: resolved tasks (the server keeps 7 days) or the items the person hid.
 */
export async function readHistoryPage(
  view: HistoryView,
  served: boolean,
  cursor: string | undefined,
  records: () => Promise<{
    items: readonly CheckInItem[];
    tasks: readonly Task[];
  }>,
): Promise<HistoryPage> {
  if (served) {
    const page = await listTaskListHistory(ORGANIZATION_ID, ME, {
      view,
      limit: INBOX_PAGE,
      ...(cursor ? { cursor } : {}),
    });
    return {
      entries: page.entries,
      nextCursor: page.nextCursor ?? null,
      day: page.day,
    };
  }
  const { items, tasks } = await records();
  const entries =
    view === "done"
      ? tasks
          .filter((task) => task.status === "resolved")
          .map(resolvedTaskEntry)
          .sort(
            (a, b) => Date.parse(b.doneAt ?? "") - Date.parse(a.doneAt ?? ""),
          )
      : items
          .filter((item) => item.status === "dismissed")
          .map(hiddenItemEntry)
          .sort(
            (a, b) =>
              Date.parse(b.dismissedAt ?? "") - Date.parse(a.dismissedAt ?? ""),
          );
  return { entries, nextCursor: null, partial: true };
}

/**
 * Every open request the person's Bots wait on them for, to find the one an entry stands for (Later, Bring back). A
 * later page that fails keeps what was read (`readOpenRequestsFor`).
 */
export function readOpenRequests(
  context: QueryFunctionContext,
): Promise<OpenRequestList> {
  return readOpenRequestsFor({}, context);
}

/** Dismiss an entry from review: the server's Inbox dismissal, or, where it has none, hiding the item it is. */
export async function dismissEntry(
  entry: Pick<InboxEntry, "id" | "kind" | "sourceId">,
  served: boolean,
): Promise<void> {
  if (served) {
    await dismissTaskListEntry(ORGANIZATION_ID, ME, entry.id);
    return;
  }
  if (entry.kind === "item") {
    await dismissCheckInItem(ORGANIZATION_ID, entry.sourceId);
    return;
  }
  throw new Error("This OpenBot can't dismiss that.");
}

/** Bring a dismissed or finished entry back. A refusal keeps the server's own sentence (../api/request.ts). */
export async function restoreEntry(entryId: string): Promise<void> {
  await restoreTaskListEntry(ORGANIZATION_ID, ME, entryId);
}

export async function saveForLater(
  request: Pick<BotRequest, "id" | "version">,
) {
  await deferRequest(ORGANIZATION_ID, ME, request.id, {
    version: request.version,
  });
}

export async function bringBack(request: Pick<BotRequest, "id">) {
  await bringBackRequest(ORGANIZATION_ID, ME, request.id);
}

/** A failure in the server's words where it gave some. */
export function failureText(error: unknown, fallback: string): string {
  if (error instanceof ApiError && error.message) return error.message;
  return error instanceof Error && error.message ? error.message : fallback;
}
