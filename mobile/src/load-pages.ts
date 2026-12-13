/**
 * A list read a page at a time (./use-load-pages.ts, ./newest-pages.ts): how many items a page asks for, which page
 * comes next, and how pages read at different times are put together. It imports nothing the phone has to run, so it
 * can be tested without one.
 */
import type { QueryKey } from "@tanstack/react-query";

/** How many items a page asks for. */
export const PAGE_SIZE = 50;

export type Page<T> = { items: readonly T[]; nextCursor?: string | null };

export type LoadPages<T> = {
  queryKey: QueryKey;
  /** One page: from the start with no cursor. */
  readPage: (page: { limit: number; cursor?: string }) => Promise<Page<T>>;
  /** How many items a page asks for, when not {@link PAGE_SIZE}. */
  pageSize?: number;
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
        limit: load.pageSize ?? PAGE_SIZE,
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

/**
 * The newest page read again, in front of the older pages read before it: an item in both (a chat that moved to the
 * top, a memory changed) shows once, where the newest page has it.
 */
export function inFront<T>(
  newest: readonly T[],
  older: readonly T[],
  idOf: (item: T) => string,
): T[] {
  const shown = new Set(newest.map(idOf));
  return [...newest, ...older.filter((item) => !shown.has(idOf(item)))];
}

/**
 * What the newest page held before and doesn't now: pushed down by newer items, onto a page already read, so it is
 * kept where it was rather than lost between the newest page and the older ones.
 */
export function pushedDown<T>(
  before: readonly T[],
  now: readonly T[],
  idOf: (item: T) => string,
): T[] {
  const kept = new Set(now.map(idOf));
  return before.filter((item) => !kept.has(idOf(item)));
}

/** Whether a newest page held in the phone has the item `id` on it. Anything that isn't one has nothing. */
export function pageHolds(data: unknown, id: string): boolean {
  if (!data || typeof data !== "object" || !("items" in data)) return false;
  const items = (data as { items: unknown }).items;
  return (
    Array.isArray(items) &&
    items.some(
      (item) =>
        Boolean(item) &&
        typeof item === "object" &&
        (item as { id?: unknown }).id === id,
    )
  );
}
