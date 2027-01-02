import { infiniteQueryOptions } from "@tanstack/react-query";
import type {
  TaskListEntry,
  TaskListHistoryPage,
} from "@/lib/api/generated/model";
import { listTaskListHistory } from "@/lib/api/generated/tasks/tasks";
import { organizationId } from "@/lib/api/request";
import { tasksListKeys } from "@/lib/tasks-list/queries";

/*
 * INBOX'S HISTORY: everything the person marked done before today, and everything they dismissed from
 * review, under Done today, a page at a time, for as long as the server keeps them
 * (listTaskListHistory, api/openapi/tasks.yaml). As the phone's Inbox has it (mobile/src/inbox): two
 * parts that fold open by their titles, read only once opened, grouped by the person's own day (the
 * server's `day` on each entry, never this device's clock), and Load more for the next page. A
 * dismissed one has Bring back to review (restoreTaskListEntry).
 *
 * Under the Tasks list's keys, so whatever reads the list again (a dismiss, a restore, a reopen)
 * reads what is open of the history again too.
 */

export type HistoryView = "done" | "dismissed";

export const HISTORY_VIEWS: readonly HistoryView[] = ["done", "dismissed"];

const ME = "me";
const PAGE = 100;

export const historyKeys = {
  view: (view: HistoryView) => [...tasksListKeys.all, "history", view] as const,
};

export function historyQueryOptions(view: HistoryView, enabled: boolean) {
  return infiniteQueryOptions({
    queryKey: historyKeys.view(view),
    enabled,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }): Promise<TaskListHistoryPage> =>
      listTaskListHistory(
        organizationId(),
        ME,
        { view, limit: PAGE, ...(pageParam ? { cursor: pageParam } : {}) },
        { signal, fallback: "Couldn't load what came before." },
      ),
    // A server that hands back a cursor it gave before has no more: stop rather than loop.
    getNextPageParam: (last, _pages, _param, params) =>
      last.nextCursor && !params.includes(last.nextCursor)
        ? last.nextCursor
        : undefined,
  });
}

/** A history part's entries, every page read so far, once each. Done leaves out today's: that is the tab. */
export function historyEntries(
  view: HistoryView,
  pages: readonly TaskListHistoryPage[] | undefined,
  today: string | undefined,
): TaskListEntry[] {
  const seen = new Set<string>();
  const out: TaskListEntry[] = [];
  for (const page of pages ?? [])
    for (const entry of page.entries) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      if (view === "done" && today && entry.day === today) continue;
      out.push(entry);
    }
  return out;
}

/** One day's part of the history, under its day's words. */
export type HistoryGroup = {
  day: string;
  entries: TaskListEntry[];
};

/** The history in the person's days, newest first as the server sends it. An entry with no day joins the one before. */
export function historyGroups(
  entries: readonly TaskListEntry[],
): HistoryGroup[] {
  const groups: HistoryGroup[] = [];
  for (const entry of entries) {
    const last = groups.at(-1);
    const day = entry.day ?? last?.day ?? "";
    if (last && last.day === day) last.entries.push(entry);
    else groups.push({ day, entries: [entry] });
  }
  return groups;
}
