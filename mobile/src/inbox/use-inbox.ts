/**
 * The Inbox screen's state: the server's list a page at a time, its history on demand, the requests Later works on,
 * the records the answer cards draw from, a linked row looked for page after page, and dismissal with Undo.
 */
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { BotRequest } from "../api/generated/model";
import { queries } from "../queries";
import { queryClient } from "../query-client";
import { HISTORY_WORDS } from "../shared-copy/inbox-words";
import { useListedConversation } from "../use-listed-bots";
import { useLoad } from "../use-load";
import {
  fromChecks,
  type InboxEntry,
  type InboxTarget,
  requestFor,
  searchTarget,
} from "./inbox-model";
import {
  bringBack,
  dismissEntry,
  failureText,
  type HistoryPage,
  type HistoryView,
  inboxKeys,
  type ListPage,
  readHistoryPage,
  readListPage,
  readOpenRequests,
  restoreEntry,
  saveForLater,
} from "./inbox-source";

/** The dismissal the toast offers to undo. */
export type Dismissal = {
  entry: InboxEntry;
  /** Sent to the server already (it can bring it back), or waiting for the toast to go (a hidden item, final). */
  sent: boolean;
};

export function useInbox({
  signedIn,
  served,
  requestsOn,
  target,
  redesign,
}: {
  signedIn: boolean;
  /** The new design is on: what the coordinator's Bot found is from the checks across Bots. */
  redesign: boolean;
  /** The server serves Inbox (`inbox` on getDeployment): its dismissal, restore and history. */
  served: boolean;
  /** The server serves requests (`requests`): Later and Bring back. */
  requestsOn: boolean;
  target: InboxTarget;
}) {
  // The records the cards are drawn from, and what an older server's list is projected from.
  const approvals = useLoad(queries.approvalInbox(), signedIn);
  const items = useLoad(queries.checkIns(), signedIn);
  const tasks = useLoad(queries.tasks(), signedIn);
  const bots = useLoad(queries.bots(), signedIn);

  const oldRecords = useCallback(async () => {
    const [inbox, checkIns, taskList, botList] = await Promise.all([
      queryClient.fetchQuery(queries.approvalInbox()),
      queryClient.fetchQuery(queries.checkIns()),
      queryClient.fetchQuery(queries.tasks()),
      queryClient.fetchQuery(queries.bots()),
    ]);
    return {
      approvals: inbox.requests ?? [],
      questions: inbox.questions ?? [],
      items: checkIns,
      tasks: taskList,
      bots: botList,
    };
  }, []);

  const list = useInfiniteQuery({
    queryKey: inboxKeys.list(),
    queryFn: ({ pageParam }: { pageParam: string | undefined }) =>
      readListPage(pageParam, oldRecords),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (
      last: ListPage,
      _all: ListPage[],
      _param: string | undefined,
      params: (string | undefined)[],
    ) =>
      last.nextCursor && !params.includes(last.nextCursor)
        ? last.nextCursor
        : undefined,
    enabled: signedIn,
  });
  const pages = list.data?.pages;
  const first = pages?.[0];
  const entries = useMemo(() => {
    // One entry per id: a page read after the list moved can repeat one already shown.
    const seen = new Set<string>();
    return (pages ?? [])
      .flatMap((page) => page.entries)
      .filter((entry) => !seen.has(entry.id) && Boolean(seen.add(entry.id)));
  }, [pages]);
  const more = Boolean(list.hasNextPage);
  const listError = list.error
    ? failureText(list.error, "Couldn't load your Inbox.")
    : "";

  const requests = useQuery({
    queryKey: inboxKeys.requests(),
    queryFn: readOpenRequests,
    enabled: signedIn && requestsOn,
  });

  // A dismissal on its way, and what was dismissed, kept off the list until the server's list stops listing it.
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const [dismissal, setDismissal] = useState<Dismissal | null>(null);
  const [error, setError] = useState("");
  // Who each entry is from, by the one rule every list reads: the checks across Bots, never the coordinator's Bot.
  const { from } = useListedConversation(redesign, signedIn);
  const shown = useMemo(
    () =>
      entries
        .filter((entry) => !gone.has(entry.id))
        .map((entry) => fromChecks(entry, from)),
    [entries, gone, from],
  );

  // A linked row: read page after page until it is found or the list ends, never giving up on page one.
  const search = searchTarget(entries, target, {
    more,
    failed: Boolean(list.error),
  });
  const { fetchNextPage, isFetchingNextPage } = list;
  useEffect(() => {
    if (search.state === "searching" && !isFetchingNextPage)
      void fetchNextPage();
  }, [search.state, isFetchingNextPage, fetchNextPage]);

  const settle = useCallback(async () => {
    const now = dismissal;
    setDismissal(null);
    if (!now || now.sent) return;
    // A hidden item is final: sent only once Undo has gone, as Tasks did.
    try {
      await dismissEntry(now.entry, false);
      await list.refetch();
    } catch (failure) {
      setGone((was) => without(was, now.entry.id));
      setError(failureText(failure, "Couldn't dismiss that. Try again."));
    }
  }, [dismissal, list]);

  const dismiss = useCallback(
    async (entry: InboxEntry) => {
      setError("");
      // One toast at a time: the one before settles as this one opens.
      if (dismissal && !dismissal.sent) void settle();
      setGone((was) => new Set(was).add(entry.id));
      if (!served) {
        setDismissal({ entry, sent: false });
        return;
      }
      setDismissal({ entry, sent: true });
      try {
        await dismissEntry(entry, true);
        await list.refetch();
      } catch (failure) {
        setGone((was) => without(was, entry.id));
        setDismissal(null);
        setError(failureText(failure, "Couldn't dismiss that. Try again."));
      }
    },
    [dismissal, served, settle, list],
  );

  const undo = useCallback(async () => {
    const now = dismissal;
    setDismissal(null);
    if (!now) return;
    if (!now.sent) {
      setGone((was) => without(was, now.entry.id));
      return;
    }
    try {
      await restoreEntry(now.entry.id);
      setGone((was) => without(was, now.entry.id));
      await list.refetch();
    } catch (failure) {
      // TASK_LIST_ENTRY_NOT_RESTORABLE and any other refusal: the server's own sentence.
      setError(failureText(failure, "Couldn't bring that back."));
    }
  }, [dismissal, list]);

  /** Bring back from the Dismissed history: the server's restore. */
  const restore = useCallback(
    async (entry: InboxEntry) => {
      setError("");
      try {
        await restoreEntry(entry.id);
        setGone((was) => without(was, entry.id));
        await list.refetch();
        return true;
      } catch (failure) {
        setError(failureText(failure, "Couldn't bring that back."));
        return false;
      }
    },
    [list],
  );

  const requestOf = useCallback(
    (entry: InboxEntry): BotRequest | undefined =>
      requestFor(entry, requests.data?.requests ?? []),
    [requests.data],
  );

  const later = useCallback(
    async (entry: InboxEntry, back: boolean) => {
      const request = requestOf(entry);
      if (!request) return;
      setError("");
      try {
        if (back) await bringBack(request);
        else await saveForLater(request);
        await Promise.all([list.refetch(), requests.refetch()]);
      } catch (failure) {
        setError(failureText(failure, "Couldn't save that for later."));
      }
    },
    [requestOf, list, requests],
  );

  const refresh = useCallback(async () => {
    await Promise.all([
      list.refetch(),
      approvals.refresh(),
      items.refresh(),
      tasks.refresh(),
      requestsOn ? requests.refetch() : null,
    ]);
  }, [list, approvals, items, tasks, requests, requestsOn]);

  return {
    entries: shown,
    counts: first?.counts,
    /** Bots the person can no longer use, whose items left the list: from the first page, kept while more load. */
    unavailable: first?.unavailable ?? [],
    day: pages?.find((page) => page.day)?.day,
    projected: Boolean(first?.projected),
    loaded: Boolean(first),
    pending: list.isFetching,
    more,
    loadingMore: isFetchingNextPage,
    loadMore: () => {
      if (more && !isFetchingNextPage) void fetchNextPage();
    },
    listError,
    search,
    records: { approvals, items, tasks, bots },
    requestOf,
    later,
    dismiss,
    dismissal,
    undo,
    settle,
    restore,
    error,
    setError,
    refresh,
  };
}

function without(set: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(set);
  next.delete(id);
  return next;
}

/** One history view (Done or Dismissed), read only once it is opened, a page at a time, forever. */
export function useHistory(view: HistoryView, served: boolean, open: boolean) {
  const query = useInfiniteQuery({
    queryKey: inboxKeys.history(view, served),
    queryFn: ({ pageParam }: { pageParam: string | undefined }) =>
      readHistoryPage(view, served, pageParam, async () => {
        const [items, tasks] = await Promise.all([
          queryClient.fetchQuery(queries.checkIns()),
          queryClient.fetchQuery(queries.tasks()),
        ]);
        return { items, tasks };
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (
      last: HistoryPage,
      _all: HistoryPage[],
      _param: string | undefined,
      params: (string | undefined)[],
    ) =>
      last.nextCursor && !params.includes(last.nextCursor)
        ? last.nextCursor
        : undefined,
    enabled: open,
  });
  const pages = query.data?.pages;
  return {
    entries: useMemo(
      () => (pages ?? []).flatMap((page) => page.entries),
      [pages],
    ),
    day: pages?.[0]?.day,
    partial: Boolean(pages?.[0]?.partial),
    loaded: Boolean(pages),
    more: Boolean(query.hasNextPage),
    loadingMore: query.isFetchingNextPage,
    loadMore: () => {
      if (query.hasNextPage && !query.isFetchingNextPage)
        void query.fetchNextPage();
    },
    error: query.error ? failureText(query.error, HISTORY_WORDS.failed) : "",
    refresh: () => query.refetch(),
  };
}
