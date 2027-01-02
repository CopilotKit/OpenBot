import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { dismissQuestion } from "@/lib/api/generated/approvals/approvals";
import { dismissCheckInItem } from "@/lib/api/generated/check-ins/check-ins";
import type { BotRequest, TaskListEntry } from "@/lib/api/generated/model";
import {
  bringBackRequest,
  deferRequest,
} from "@/lib/api/generated/requests/requests";
import {
  dismissTaskListEntry,
  listTaskListHistory,
  restoreTaskListEntry,
} from "@/lib/api/generated/tasks/tasks";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { botLifecycleKeys } from "@/lib/bot-lifecycle/queries";
import { checkInItemKeys } from "@/lib/check-in-items/queries";
import { inBackground } from "@/lib/in-background";
import { proactiveKeys } from "@/lib/proactive";
import { type OpenRequestList, withRequestNow } from "@/lib/requests/queries";
import { type TasksList, tasksListKeys } from "@/lib/tasks-list/queries";
import { inboxKeys } from "./queries";

/*
 * WHAT INBOX CHANGES. Each one is the server's, never a copy kept in the browser, so a second tab, the
 * phone and the person's Bots (manage_tasks_list) all see the same list:
 *
 * - Dismiss takes something off For review (dismissTaskListEntry where the server serves Inbox: it
 *   answers nothing, and ends when the entry changes). On an older server only a finding
 *   (dismissCheckInItem, hidden for 30 days) or a question (dismissQuestion).
 * - Restore puts a dismissed entry back where it was (restoreTaskListEntry), the Undo on the bar.
 * - Later saves a request for later (deferRequest, at the version the person saw); Bring back undoes it.
 */

const ME = "me";
const once = () => ({ "Idempotency-Key": idempotencyKey() });

/** Every list that shows what waits on the person reads again, behind the screen. */
function settle(queryClient: QueryClient) {
  inBackground(
    queryClient.invalidateQueries({ queryKey: tasksListKeys.all }),
    queryClient.invalidateQueries({ queryKey: ["requests"] }),
    queryClient.invalidateQueries({ queryKey: proactiveKeys.suggestions }),
    queryClient.invalidateQueries({ queryKey: checkInItemKeys.all }),
    queryClient.invalidateQueries({ queryKey: botLifecycleKeys.attention }),
  );
}

/** The list without one entry, at once, so the row leaves as the person presses. */
function without(queryClient: QueryClient, entryId: string) {
  queryClient.setQueryData<TasksList>(tasksListKeys.list, (list) =>
    list
      ? { ...list, entries: list.entries.filter((one) => one.id !== entryId) }
      : list,
  );
}

/**
 * Take an entry off For review. Where the server serves Inbox, anything waiting (dismissTaskListEntry,
 * which for a finding is the finding's own dismissal); on an older one only a finding or a question.
 */
export function dismissEntry(
  entry: TaskListEntry,
  inboxServed = false,
): Promise<unknown> {
  const fallback = { fallback: "Couldn't dismiss this. Try again." };
  if (inboxServed)
    return dismissTaskListEntry(
      organizationId(),
      ME,
      entry.id,
      once(),
      fallback,
    );
  if (entry.kind === "item")
    return dismissCheckInItem(
      organizationId(),
      entry.sourceId,
      once(),
      fallback,
    );
  if (entry.kind === "question")
    return dismissQuestion(
      organizationId(),
      ME,
      entry.sourceId,
      once(),
      fallback,
    );
  return Promise.reject(new Error("This can't be dismissed."));
}

export const dismissEntryMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationKey: ["inbox", "dismiss"],
    mutationFn: ({
      entry,
      inboxServed,
    }: {
      entry: TaskListEntry;
      inboxServed: boolean;
    }) => dismissEntry(entry, inboxServed),
    onMutate: async ({ entry }) => {
      await queryClient.cancelQueries({ queryKey: tasksListKeys.list });
      const before = queryClient.getQueryData<TasksList>(tasksListKeys.list);
      without(queryClient, entry.id);
      return { before };
    },
    onError: (_error, _entry, context) => {
      if (context?.before)
        queryClient.setQueryData(tasksListKeys.list, context.before);
    },
    onSettled: () => settle(queryClient),
  });

/** Put a dismissed entry back where it was: the Undo on the Dismissed bar. */
export const restoreEntryMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationKey: ["inbox", "restore"],
    mutationFn: (entry: TaskListEntry) =>
      restoreTaskListEntry(organizationId(), ME, entry.id, once(), {
        fallback: "Couldn't bring this back. Try again.",
      }),
    onSuccess: (restored) => {
      queryClient.setQueryData<TasksList>(tasksListKeys.list, (list) =>
        list && !list.entries.some((one) => one.id === restored.id)
          ? { ...list, entries: [restored, ...list.entries] }
          : list,
      );
    },
    onSettled: () => settle(queryClient),
  });

/**
 * DISMISS FROM REVIEW, FOR A WHOLE SUBTHREAD: every entry its row stands for (dismissTaskListEntry,
 * the same per-person dismiss Inbox sends, so it leaves both at once). The row leaves For review as
 * the person presses, and is held as dismissed at once so its menu offers Restore to review.
 * Offered only where the server serves Inbox.
 */
export const dismissEntriesMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationKey: ["inbox", "dismiss-entries"],
    mutationFn: (entries: TaskListEntry[]) =>
      Promise.all(entries.map((entry) => dismissEntry(entry, true))),
    onMutate: async (entries) => {
      await queryClient.cancelQueries({ queryKey: tasksListKeys.all });
      const before = queryClient.getQueryData<TasksList>(tasksListKeys.list);
      const dismissedBefore = queryClient.getQueryData<TaskListEntry[]>(
        tasksListKeys.dismissed,
      );
      for (const entry of entries) without(queryClient, entry.id);
      const gone = new Set(entries.map((entry) => entry.id));
      queryClient.setQueryData<TaskListEntry[]>(
        tasksListKeys.dismissed,
        (dismissed) => [
          ...entries.map((entry) => ({ ...entry, state: "dismissed" })),
          ...(dismissed ?? []).filter((one) => !gone.has(one.id)),
        ],
      );
      return { before, dismissedBefore };
    },
    onError: (_error, _entries, context) => {
      if (context?.before)
        queryClient.setQueryData(tasksListKeys.list, context.before);
      queryClient.setQueryData(
        tasksListKeys.dismissed,
        context?.dismissedBefore,
      );
    },
    onSettled: () => settle(queryClient),
  });

/**
 * Restore to review, for a whole subthread: every entry of it the person dismissed
 * (restoreTaskListEntry), the row's Undo and its menu's Restore to review. It is back in For review
 * as the server answers.
 */
export const restoreEntriesMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationKey: ["inbox", "restore-entries"],
    mutationFn: (entries: TaskListEntry[]) =>
      Promise.all(
        entries.map((entry) =>
          restoreTaskListEntry(organizationId(), ME, entry.id, once(), {
            fallback: "Couldn't bring this back. Try again.",
          }),
        ),
      ),
    onSuccess: (restored) => {
      const back = new Set(restored.map((entry) => entry.id));
      queryClient.setQueryData<TasksList>(tasksListKeys.list, (list) =>
        list
          ? {
              ...list,
              entries: [
                ...restored,
                ...list.entries.filter((one) => !back.has(one.id)),
              ],
            }
          : list,
      );
      queryClient.setQueryData<TaskListEntry[]>(
        tasksListKeys.dismissed,
        (dismissed) => dismissed?.filter((one) => !back.has(one.id)),
      );
    },
    onSettled: () => settle(queryClient),
  });

/**
 * Restore finding, on a dismissed finding's own page: its entry is off the list, so it is found in
 * what is still dismissed (listTaskListHistory, view dismissed), then put back (restoreTaskListEntry).
 */
export const restoreFindingMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationKey: ["inbox", "restore-finding"],
    mutationFn: async (itemId: string) => {
      const fallback = { fallback: "Couldn't bring this back. Try again." };
      const seen = new Set<string>();
      let cursor: string | undefined;
      do {
        const page = await listTaskListHistory(
          organizationId(),
          ME,
          { view: "dismissed", limit: 100, ...(cursor ? { cursor } : {}) },
          fallback,
        );
        const entry = page.entries.find(
          (one) => one.kind === "item" && one.sourceId === itemId,
        );
        if (entry)
          return restoreTaskListEntry(
            organizationId(),
            ME,
            entry.id,
            once(),
            fallback,
          );
        if (cursor) seen.add(cursor);
        cursor = page.nextCursor ?? undefined;
      } while (cursor && !seen.has(cursor));
      throw new Error("This finding can't be brought back any more.");
    },
    onSettled: () => settle(queryClient),
  });

/** Save a request for later, at the version the person saw. */
export const laterMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationKey: ["inbox", "later"],
    mutationFn: (request: BotRequest) =>
      deferRequest(
        organizationId(),
        ME,
        request.id,
        { version: request.version },
        once(),
        { fallback: "Couldn't save this for later. Try again." },
      ),
    onSuccess: (saved) => {
      queryClient.setQueryData<OpenRequestList>(inboxKeys.open, (open) =>
        withRequestNow(open, saved),
      );
    },
    onSettled: () => settle(queryClient),
  });

/** Bring a request saved for Later back into For review. */
export const bringBackMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationKey: ["inbox", "bring-back"],
    mutationFn: (request: BotRequest) =>
      bringBackRequest(organizationId(), ME, request.id, once(), {
        fallback: "Couldn't bring this back. Try again.",
      }),
    onSuccess: (back) => {
      queryClient.setQueryData<OpenRequestList>(inboxKeys.open, (open) =>
        withRequestNow(open, back),
      );
    },
    onSettled: () => settle(queryClient),
  });
