import { queryOptions } from "@tanstack/react-query";
import type {
  LostBotItems,
  MorningBrief,
  MorningBriefSettings,
  TaskListCounts,
  TaskListDay,
  TaskListEntry,
} from "@/lib/api/generated/model";
import {
  getMorningBrief,
  getMorningBriefSettings,
  listTaskListEntries,
  listTaskListHistory,
} from "@/lib/api/generated/tasks/tasks";
import { organizationId } from "@/lib/api/request";
import { HINTED_STALE_MS, hinted, hintedInterval } from "@/lib/live/hinted";
import { plainMarkdown } from "@/lib/plain-markdown";
import { AFTER_FIRST_CONTENT, afterFirstContent } from "@/lib/request-lanes";
import { taskNotFound } from "@/lib/tasks/queries";

/*
 * The person's Tasks list: one list of what Bots raised, the approvals and questions waiting on them,
 * and their tasks, each with the Bots it belongs to, ranked by the server (Needs you, Now first, then
 * Being handled, then Done today). The Chief of Staff's Tasks tab, the Needs you strip on the Bots page
 * and the morning brief's card read it here (api/openapi/tasks.yaml).
 */

export type { MorningBrief, MorningBriefSettings, TaskListEntry };

/** The person themselves, as every route under `/people/{personId}` takes them. */
const ME = "me";

export const tasksListKeys = {
  all: ["tasks-list"] as const,
  list: ["tasks-list", "list"] as const,
  /** What the person dismissed from review and is still dismissed: its newest page. */
  dismissed: ["tasks-list", "dismissed"] as const,
  briefSettings: ["tasks-list", "morning-brief"] as const,
  brief: (id: string) => ["tasks-list", "morning-brief", id] as const,
};

/**
 * The whole list, read to its end, with the server's counts of the whole of it, and the Bots whose
 * items are off it because the person can no longer use them (said on the first page; empty from a
 * server that predates it).
 */
export type TasksList = {
  entries: TaskListEntry[];
  counts: TaskListCounts;
  unavailable: LostBotItems[];
  /** The person's business day, as the first page says it; none from a server that predates it. */
  day: TaskListDay | null;
};

/**
 * A question's entry titled in one line, in the plain words of what the Bot asked (`plainMarkdown`).
 * Its title is the Bot's question as it wrote it, list and bold and all, and every row, heading and
 * screen reader's name that shows a title shows one line: read here once, it is plain in all of
 * them. The question in full is drawn where it is answered (Inbox's `QuestionBody`, the dock).
 */
function oneLineTitle(entry: TaskListEntry): TaskListEntry {
  return entry.kind === "question"
    ? { ...entry, title: plainMarkdown(entry.title) }
    : entry;
}

export const tasksListQueryOptions = () =>
  queryOptions({
    queryKey: tasksListKeys.list,
    queryFn: async ({ signal }): Promise<TasksList> => {
      const entries: TaskListEntry[] = [];
      const seen = new Set<string>();
      let counts: TaskListCounts = {
        needsYou: 0,
        beingHandled: 0,
        done: 0,
        now: 0,
      };
      let unavailable: LostBotItems[] = [];
      let day: TaskListDay | null = null;
      let cursor: string | undefined;
      // Read to the end; a cursor handed back twice ends the list too.
      do {
        const page = await listTaskListEntries(
          organizationId(),
          ME,
          { limit: 100, ...(cursor ? { cursor } : {}) },
          { signal, fallback: "Couldn't load your tasks" },
        );
        entries.push(...page.entries.map(oneLineTitle));
        counts = page.counts;
        if (!cursor) {
          unavailable = page.unavailable ?? [];
          day = page.day ?? null;
        }
        if (cursor) seen.add(cursor);
        cursor = page.nextCursor ?? undefined;
      } while (cursor && !seen.has(cursor));
      return { entries, counts, unavailable, day };
    },
    staleTime: HINTED_STALE_MS,
    // Every change to what waits on the person is announced (`needsYou`): read again on that word.
    refetchInterval: hintedInterval("needsYou"),
    // After what a screen shows: a conversation opened doesn't wait for the list (lib/request-lanes.ts).
    meta: AFTER_FIRST_CONTENT,
  });

/** How much of what was dismissed the subthread list reads: its newest page, for Restore to review. */
const DISMISSED_PAGE = 100;

/**
 * What the person dismissed from review and is still dismissed (listTaskListHistory, view
 * dismissed), newest first: the subthread list's Restore to review reads it. One page: something
 * dismissed longer ago is brought back from Inbox's history or by asking a Bot. Offered only where
 * the server serves Inbox, so it reads nothing elsewhere. Read again whenever what waits on the
 * person changes, as the list is.
 */
export const dismissedTaskListQueryOptions = (served: boolean) =>
  // After what a screen shows: Restore to review is behind a menu (lib/request-lanes.ts).
  queryOptions(
    afterFirstContent({
      queryKey: tasksListKeys.dismissed,
      enabled: served,
      queryFn: async ({ signal }): Promise<TaskListEntry[]> =>
        (
          await listTaskListHistory(
            organizationId(),
            ME,
            { view: "dismissed", limit: DISMISSED_PAGE },
            { signal, fallback: "Couldn't load what you dismissed" },
          )
        ).entries.map(oneLineTitle),
      ...hinted("needsYou"),
    }),
  );

/** When the morning brief comes, and whether it does. */
export const morningBriefSettingsQueryOptions = () =>
  queryOptions({
    queryKey: tasksListKeys.briefSettings,
    queryFn: ({ signal }): Promise<MorningBriefSettings> =>
      getMorningBriefSettings(organizationId(), ME, {
        signal,
        fallback: "Couldn't load your morning brief",
      }),
  });

/**
 * One morning brief, as its card in the Chief of Staff's conversation reads it: what it said then,
 * and each entry as it stands now, so a reload shows what was done since.
 *
 * NULL IS AN ANSWER: THIS OPENBOT HAS NO SUCH BRIEF (a conversation moved from another OpenBot
 * carries the card, not the brief). Asked once and never again, as a task's card does
 * (`taskQueryOptions`), and the card draws nothing.
 */
export const morningBriefQueryOptions = (id: string) =>
  queryOptions({
    queryKey: tasksListKeys.brief(id),
    queryFn: async ({ signal }): Promise<MorningBrief | null> => {
      try {
        return await getMorningBrief(organizationId(), ME, id, {
          signal,
          fallback: "Couldn't load this morning brief",
        });
      } catch (error) {
        if (taskNotFound(error)) return null;
        throw error;
      }
    },
    staleTime: (query) =>
      query.state.status === "success" && query.state.data === null
        ? Number.POSITIVE_INFINITY
        : HINTED_STALE_MS,
    refetchInterval: (query) =>
      query.state.data === null ? false : hintedInterval("needsYou"),
  });
