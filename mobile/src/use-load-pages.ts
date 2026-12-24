/**
 * A list a screen shows a page at a time: the first page as it opens, and the next only when the person asks for
 * more ("Load more"). For lists that only grow (a routine's runs, memory, the skills), where reading to the end on
 * every change would read more each week. Read again as ./use-load.ts reads are: when something says it changed,
 * then the pages already shown are read again, and no more.
 */
import { useInfiniteQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { type LoadPages, pagesOptions } from "./load-pages";

export {
  type LoadPages,
  nextCursorOf,
  PAGE_SIZE,
  type Page,
  pagesOptions,
} from "./load-pages";

export function useLoadPages<T>(load: LoadPages<T>, enabled = true) {
  const query = useInfiniteQuery({ ...pagesOptions(load), enabled });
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
