import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import type { TaskListEntry } from "@/lib/api/generated/model";
import { useInbox } from "@/lib/inbox/queries";
import {
  dismissedByConversation,
  type RowWait,
  waitsByConversation,
} from "@/lib/sidebar-layout/review-waits";
import { dismissedTaskListQueryOptions } from "@/lib/tasks-list/queries";

export type Review = {
  /** What each conversation waits on the person for. */
  waits: ReadonlyMap<string, RowWait>;
  /** What of each the person dismissed from review, still dismissed. */
  dismissed: ReadonlyMap<string, TaskListEntry[]>;
  /** Whether Dismiss from review and Restore to review are offered: the server serves Inbox. */
  dismissOffered: boolean;
};

const NO_DISMISSED: TaskListEntry[] = [];

/**
 * FOR REVIEW'S DATA, for the subthread list: Inbox's own reads (the Tasks list and which entries
 * were saved for Later), so a row, Inbox and the rail's count change together, live, on the server's
 * word that what waits on the person changed. Plus what was dismissed, for Restore to review.
 */
export function useReview(): Review {
  const inbox = useInbox();
  const served = inbox.offers.inbox;
  const dismissedList =
    useQuery(dismissedTaskListQueryOptions(served)).data ?? NO_DISMISSED;
  const entries = inbox.list.data?.entries;
  const later = inbox.lists.later;
  const waits = useMemo(
    () =>
      waitsByConversation(
        entries ?? [],
        new Set(later.map((entry) => entry.id)),
      ),
    [entries, later],
  );
  const dismissed = useMemo(
    () => dismissedByConversation(dismissedList),
    [dismissedList],
  );
  return { waits, dismissed, dismissOffered: served };
}
