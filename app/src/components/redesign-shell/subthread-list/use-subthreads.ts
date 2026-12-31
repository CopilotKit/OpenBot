import type { InfiniteData } from "@tanstack/react-query";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import {
  botConversationsInfiniteQueryOptions,
  type ChannelPage,
  channelListQueryOptions,
  SUBTHREAD_PAGE,
  subthreadsInfiniteQueryOptions,
} from "@/lib/channels/queries";
import { personalOrderQueryOptions } from "@/lib/deployment/queries";
import { useDevicePreference } from "@/lib/sidebar-layout/device";
import {
  DRIVER_FILTERS,
  type DriverFilter,
  driverParam,
  matchesDriver,
} from "@/lib/sidebar-layout/subthread-sections";
import { queryClient } from "@/query-client";
import type { ShellScope } from "../shell-state";
import { type ListRow, listRow } from "./rows";

/** Where this list's choices are remembered: "home", or the Bot's id. */
export const scopeKey = (scope: ShellScope) =>
  scope.kind === "home" ? "home" : scope.botId;

const NO_ROWS: ListRow[] = [];

/** The driver filter this list uses, remembered on this device; only a choice that isn't the default is kept. */
export function useDriverFilter(scope: ShellScope) {
  const [stored, store] = useDevicePreference<DriverFilter>(
    `driver:${scopeKey(scope)}`,
    "you",
    (value) =>
      typeof value === "string" && (DRIVER_FILTERS as string[]).includes(value)
        ? (value as DriverFilter)
        : undefined,
  );
  return [
    stored,
    (next: DriverFilter) =>
      // The default is kept as nothing (null reads back as the default).
      store((next === "you" ? null : next) as DriverFilter),
  ] as const;
}

export type Subthreads = {
  /** Whether the server keeps the person's own order: archive, pin order and the driver filter. */
  personalOrder: boolean;
  /** Not read yet. */
  pending: boolean;
  error: Error | null;
  /** Every row read so far, archived ones left out where archive is offered. */
  rows: ListRow[];
  /** Every page has been read: counts can be said. */
  complete: boolean;
  more: () => void;
  loadingMore: boolean;
  /**
   * How many subthreads each choice of the filter shows, where that is known for certain: every
   * page of it read. Null where it isn't.
   */
  counts: () => Record<DriverFilter, number | null>;
};

type Pages = InfiniteData<ChannelPage, unknown>;

const complete = (data: Pages | undefined) =>
  data !== undefined && data.pages.at(-1)?.nextCursor == null;

const live = (pages: Pages) =>
  pages.pages
    .flatMap((page) => page.channels)
    .filter((channel) => !channel.archivedAt);

/**
 * The subthreads this list shows. One Bot's, from the server, already narrowed to the filter's
 * driver and without archived ones where the server keeps personal order (and every one of the
 * Bot's otherwise). Home's are the roster's, every Bot's, with archived ones and other drivers left
 * out here: the server has no "every Bot, not archived" list.
 */
export function useSubthreads(
  scope: ShellScope,
  filter: DriverFilter,
): Subthreads {
  const order = useQuery(personalOrderQueryOptions());
  const known = order.data !== undefined || order.isError;
  const personalOrder = order.data === true;
  const botId = scope.kind === "bot" ? scope.botId : "";
  const driver = personalOrder ? driverParam(filter) : undefined;

  const ranked = useInfiniteQuery({
    ...subthreadsInfiniteQueryOptions(botId, driver),
    enabled: known && personalOrder && scope.kind === "bot",
  });
  const plain = useInfiniteQuery({
    ...botConversationsInfiniteQueryOptions(botId, SUBTHREAD_PAGE),
    enabled: known && !personalOrder && scope.kind === "bot",
  });
  const roster = useInfiniteQuery({
    ...channelListQueryOptions(),
    enabled: known && scope.kind === "home",
  });
  const query = scope.kind === "home" ? roster : personalOrder ? ranked : plain;

  const rows = useMemo(() => {
    if (!query.data) return NO_ROWS;
    return query.data
      .map(listRow)
      .filter(
        (row) =>
          !personalOrder ||
          (!row.archived &&
            (scope.kind === "bot" || matchesDriver(filter, row))),
      );
  }, [query.data, personalOrder, scope.kind, filter]);

  const done = !query.hasNextPage && query.data !== undefined;

  return {
    personalOrder,
    pending: !known || query.isPending,
    error: query.error,
    rows,
    complete: done,
    more: () => {
      if (query.hasNextPage && !query.isFetchingNextPage && !query.isError)
        void query.fetchNextPage();
    },
    loadingMore: query.isFetchingNextPage,
    counts: () => {
      const counts: Record<DriverFilter, number | null> = {
        you: null,
        bot: null,
        all: null,
      };
      if (scope.kind === "home") {
        const data = queryClient.getQueryData<Pages>(
          channelListQueryOptions().queryKey,
        );
        if (complete(data) && data) {
          const all = live(data).map(listRow);
          for (const choice of DRIVER_FILTERS)
            counts[choice] = all.filter((row) =>
              matchesDriver(choice, row),
            ).length;
        }
        return counts;
      }
      for (const choice of DRIVER_FILTERS) {
        const data = queryClient.getQueryData<Pages>(
          subthreadsInfiniteQueryOptions(botId, driverParam(choice)).queryKey,
        );
        if (complete(data) && data) counts[choice] = live(data).length;
      }
      // Every subthread read: the two drivers can be counted from it too.
      const all = queryClient.getQueryData<Pages>(
        subthreadsInfiniteQueryOptions(botId, undefined).queryKey,
      );
      if (complete(all) && all) {
        const every = live(all).map(listRow);
        counts.you ??= every.filter((row) => matchesDriver("you", row)).length;
        counts.bot ??= every.filter((row) => matchesDriver("bot", row)).length;
      }
      return counts;
    },
  };
}
