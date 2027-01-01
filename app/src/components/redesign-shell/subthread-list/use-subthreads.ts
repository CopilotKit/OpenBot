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
import { useListedBot } from "@/lib/chief-of-staff/coordinator";
import {
  personalOrderQueryOptions,
  useMainChats,
} from "@/lib/deployment/queries";
import { useDevicePreference } from "@/lib/sidebar-layout/device";
import {
  DRIVER_FILTERS,
  type DriverFilter,
  driverParam,
  matchesDriver,
} from "@/lib/sidebar-layout/subthread-sections";
import { queryClient } from "@/query-client";
import type { ShellScope } from "../shell-state";
import { type ListRow, listRow, oldestUnpinned, withSharedRows } from "./rows";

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
 * Bot's otherwise), with the shared conversations it takes part in added (`withSharedRows`). Home's
 * are the roster's, every Bot's, shared ones included, with archived ones and other drivers left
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
  // The Bot's subthreads and the work it handed out, on its list, where the server keeps main chats.
  const withSubthreads = useMainChats();

  const ranked = useInfiniteQuery({
    ...subthreadsInfiniteQueryOptions(botId, driver, withSubthreads),
    enabled: known && personalOrder && scope.kind === "bot",
  });
  // The Bot's plain list: its subthreads where the server keeps no personal order, and where it
  // does, where its shared conversations come from (`withSharedRows`).
  const plain = useInfiniteQuery({
    ...botConversationsInfiniteQueryOptions(botId, SUBTHREAD_PAGE),
    enabled: known && scope.kind === "bot",
  });
  const roster = useInfiniteQuery({
    ...channelListQueryOptions(),
    enabled: known && scope.kind === "home",
  });
  const query = scope.kind === "home" ? roster : personalOrder ? ranked : plain;
  const addsShared = scope.kind === "bot" && personalOrder;
  // The one rule of which conversations a list shows: never the coordinator's, in the new design
  // (lib/chief-of-staff/coordinator.ts, shared/coordinator.ts).
  const shown = useListedBot();

  const rows = useMemo(() => {
    if (!query.data || !shown.ready) return NO_ROWS;
    const listed = query.data.filter(shown.showsConversation).map(listRow);
    return (
      addsShared
        ? withSharedRows(
            listed,
            plain.data?.filter(shown.showsConversation),
            ranked.hasNextPage,
          )
        : listed
    ).filter(
      (row) => !personalOrder || (!row.archived && matchesDriver(filter, row)),
    );
  }, [
    query.data,
    shown,
    personalOrder,
    addsShared,
    plain.data,
    ranked.hasNextPage,
    filter,
  ]);

  const done =
    !query.hasNextPage &&
    query.data !== undefined &&
    (!addsShared || (!plain.hasNextPage && plain.data !== undefined));

  return {
    personalOrder,
    pending:
      !known ||
      !shown.ready ||
      query.isPending ||
      (addsShared && plain.isPending),
    error: query.error ?? (addsShared ? plain.error : null),
    rows,
    complete: done,
    more: () => {
      if (query.hasNextPage && !query.isFetchingNextPage && !query.isError)
        void query.fetchNextPage();
      // Shared rows are read as far back as the ranked rows reach, and on once those end.
      if (
        addsShared &&
        plain.hasNextPage &&
        !plain.isFetchingNextPage &&
        !plain.isError &&
        filter !== "bot" &&
        (!ranked.hasNextPage ||
          oldestUnpinned((plain.data ?? []).map(listRow)) >=
            oldestUnpinned((ranked.data ?? []).map(listRow)))
      )
        void plain.fetchNextPage();
    },
    loadingMore:
      query.isFetchingNextPage || (addsShared && plain.isFetchingNextPage),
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
          const all = live(data).filter(shown.showsConversation).map(listRow);
          for (const choice of DRIVER_FILTERS)
            counts[choice] = all.filter((row) =>
              matchesDriver(choice, row),
            ).length;
        }
        return counts;
      }
      // The shared conversations the Bot takes part in, once its whole plain list is read: under
      // "You're driving" and "All subthreads", never "Bots are driving".
      const botList = queryClient.getQueryData<Pages>(
        botConversationsInfiniteQueryOptions(botId, SUBTHREAD_PAGE).queryKey,
      );
      const shared =
        complete(botList) && botList
          ? live(botList).filter((channel) => channel.shared === true).length
          : null;
      const unshared = (data: Pages) =>
        live(data).filter((channel) => channel.shared !== true);
      for (const choice of DRIVER_FILTERS) {
        const data = queryClient.getQueryData<Pages>(
          subthreadsInfiniteQueryOptions(
            botId,
            driverParam(choice),
            withSubthreads,
          ).queryKey,
        );
        if (complete(data) && data) counts[choice] = unshared(data).length;
      }
      // Every subthread read: the two drivers can be counted from it too.
      const all = queryClient.getQueryData<Pages>(
        subthreadsInfiniteQueryOptions(botId, undefined, withSubthreads)
          .queryKey,
      );
      if (complete(all) && all) {
        const every = unshared(all).map(listRow);
        counts.you ??= every.filter((row) => matchesDriver("you", row)).length;
        counts.bot ??= every.filter((row) => matchesDriver("bot", row)).length;
      }
      counts.you =
        counts.you === null || shared === null ? null : counts.you + shared;
      counts.all =
        counts.all === null || shared === null ? null : counts.all + shared;
      return counts;
    },
  };
}
