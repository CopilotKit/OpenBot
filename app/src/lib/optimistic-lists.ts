import type { QueryClient, QueryKey } from "@tanstack/react-query";
import {
  type Drawn,
  drawPress,
  pressTaken,
  takeBackPress,
} from "@/lib/optimistic";
import { expectRefresh, refreshWhenSettled } from "@/lib/refresh-after-writes";

/**
 * `optimistically` (lib/optimistic.ts) for a value drawn from several reads at once: a list read
 * once per search, a page at a time, under one key, and the read the write names (an organization's
 * members, by the organization the write is about).
 *
 * Spread into a write's `mutationOptions`. Before the request leaves, every read under `queryKey`
 * that is in flight is cancelled, and `apply` draws the pressed value into each one that holds data.
 * A refusal takes back that press in each, and only it (`takeBackPress`), so another press made
 * meanwhile keeps its value. Once the write is settled, either
 * way, `refresh` (everything under `queryKey` when not given) is read again behind the screen, after
 * the last write of `among` in flight, with writes that follow within a moment gathered into one read
 * after the last (lib/refresh-after-writes.ts), and the write does not wait for it.
 *
 * `apply` returning `undefined` leaves that read alone: the pressed value isn't drawn there, or this
 * press isn't one to draw before the server answers.
 */
export function optimisticallyAcross<Variables>(
  queryClient: QueryClient,
  {
    mutationKey,
    queryKey,
    apply,
    refresh = (variables) => [queryKey(variables)],
    among = mutationKey,
  }: {
    /** The write's own key. */
    mutationKey: QueryKey;
    /** The key every write that changes the same reads starts with. The write's own when not given. */
    among?: QueryKey;
    /** The key every read the control is drawn from starts with, for this write. */
    queryKey: (variables: Variables) => QueryKey;
    /** One read's answer with the pressed value in it, or `undefined` to leave it as it is. */
    apply: (data: unknown, variables: Variables) => unknown;
    /** What to read again once the write is settled. */
    refresh?: (variables: Variables) => QueryKey[];
  },
) {
  return {
    mutationKey,
    onMutate: async (variables: Variables) => {
      expectRefresh(queryClient, among, refresh(variables));
      const filters = { queryKey: queryKey(variables) };
      await queryClient.cancelQueries(filters);
      const before = queryClient.getQueriesData(filters);
      const drawn = before.flatMap(
        ([key]) =>
          drawPress(
            queryClient,
            key,
            (data) => apply(data, variables),
            among,
          ) ?? [],
      );
      return { before, drawn };
    },
    onError: (
      _error: Error,
      _variables: Variables,
      kept: { before: [QueryKey, unknown][]; drawn?: Drawn[] } | undefined,
    ) => {
      for (const drawn of kept?.drawn ?? []) takeBackPress(queryClient, drawn);
    },
    onSettled: (
      _data: unknown,
      error: Error | null,
      variables: Variables,
      kept?: { drawn?: Drawn[] },
    ) => {
      if (!error) for (const drawn of kept?.drawn ?? []) pressTaken(drawn);
      refreshWhenSettled(
        queryClient,
        among,
        refresh(variables),
        Boolean(error),
      );
    },
  };
}

/**
 * Each read under `queryKey` with `change` made to every item a list holds: a list read whole (an
 * array) or a page at a time (an infinite query's `pages`, each holding its items under `field`).
 */
export function inEveryList<Item>(
  queryClient: QueryClient,
  queryKey: QueryKey,
  field: string,
  change: (items: Item[]) => Item[],
) {
  queryClient.setQueriesData({ queryKey }, (data: unknown) =>
    changedList(data, field, change),
  );
}

/** One read's data with `change` made to the items it holds, or `undefined` when it holds none. */
export function changedList<Item>(
  data: unknown,
  field: string,
  change: (items: Item[]) => Item[],
): unknown {
  if (Array.isArray(data)) return change(data as Item[]);
  if (
    data &&
    typeof data === "object" &&
    "pages" in data &&
    Array.isArray((data as { pages: unknown }).pages)
  ) {
    const pages = (data as { pages: Record<string, unknown>[] }).pages;
    return {
      ...data,
      pages: pages.map((page) =>
        Array.isArray(page[field])
          ? { ...page, [field]: change(page[field] as Item[]) }
          : page,
      ),
    };
  }
  return undefined;
}
