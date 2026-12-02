/**
 * A list a screen shows a page at a time: the first page as it opens, and the next only when the person asks for
 * more ("Load more"). For lists that only grow (a routine's runs, memory, the skills), where reading to the end on
 * every change would read more each week. Read again as ./use-load.ts reads are: when something says it changed,
 * then the pages already shown are read again, and no more.
 */
import { type QueryKey, useInfiniteQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";

/** How many items a page asks for. */
export const PAGE_SIZE = 50;

export type Page<T> = { items: readonly T[]; nextCursor?: string | null };

export type LoadPages<T> = {
  queryKey: QueryKey;
  /** One page: from the start with no cursor. */
  readPage: (page: { limit: number; cursor?: string }) => Promise<Page<T>>;
};

/** The cursor of the page after `last`, or none: at the end, or handed back a cursor already read. */
export function nextCursorOf<T>(
  last: Page<T>,
  read: readonly (string | undefined)[],
): string | undefined {
  const next = typeof last.nextCursor === "string" ? last.nextCursor : undefined;
  return next && !read.includes(next) ? next : undefined;
}

export function useLoadPages<T>(load: LoadPages<T>, enabled = true) {
  const query = useInfiniteQuery({
    queryKey: load.queryKey,
    queryFn: ({ pageParam }) =>
      load.readPage({
        limit: PAGE_SIZE,
        ...(pageParam ? { cursor: pageParam } : {}),
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last, _all, _lastParam, params) =>
      nextCursorOf(last, params),
    enabled,
  });
  const { refetch, fetchNextPage, hasNextPage, isFetchingNextPage } = query;
  const items = useMemo(
    () => query.data?.pages.flatMap((page) => page.items),
    [query.data],
  );
  const refresh = useCallback(async () => {
    await refetch();
  }, [refetch]);
  const loadMore = useCallback(async () => {
    if (hasNextPage && !isFetchingNextPage) await fetchNextPage();
  }, [fetchNextPage, hasNextPage, isFetchingNextPage]);
  return {
    data: enabled ? items : undefined,
    error:
      enabled && query.error
        ? query.error instanceof Error
          ? query.error.message
          : "Could not load this screen."
        : undefined,
    pending: query.isFetching,
    more: enabled && Boolean(hasNextPage),
    loadingMore: isFetchingNextPage,
    loadMore,
    refresh,
  };
}
