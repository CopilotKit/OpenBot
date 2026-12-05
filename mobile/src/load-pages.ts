/**
 * A list read a page at a time (./use-load-pages.ts): how many items a page asks for, which page comes next, and the
 * infinite query that reads them. It imports nothing the phone has to run, so it can be tested without one.
 */
import type { QueryKey } from "@tanstack/react-query";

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
  const next =
    typeof last.nextCursor === "string" ? last.nextCursor : undefined;
  return next && !read.includes(next) ? next : undefined;
}

/** The infinite query a list read a page at a time is: the first page with no cursor, each next one only when asked. */
export function pagesOptions<T>(load: LoadPages<T>) {
  return {
    queryKey: load.queryKey,
    queryFn: ({ pageParam }: { pageParam: string | undefined }) =>
      load.readPage({
        limit: PAGE_SIZE,
        ...(pageParam ? { cursor: pageParam } : {}),
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (
      last: Page<T>,
      _all: Page<T>[],
      _lastParam: string | undefined,
      params: (string | undefined)[],
    ) => nextCursorOf(last, params),
  };
}
