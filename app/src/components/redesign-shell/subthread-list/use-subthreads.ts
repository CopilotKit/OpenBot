import type { InfiniteData } from "@tanstack/react-query";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import {
  botConversationsInfiniteQueryOptions,
  type ChannelPage,
  channelListQueryOptions,
  SUBTHREAD_PAGE,
  type SubthreadPage,
  subthreadListInfiniteQueryOptions,
  subthreadsInfiniteQueryOptions,
} from "@/lib/channels/queries";
import { useListedBot } from "@/lib/chief-of-staff/coordinator";
import {
  personalOrderQueryOptions,
  subthreadListQueryOptions,
  useMainChats,
} from "@/lib/deployment/queries";
import { readSettled } from "@/lib/settled-read";
import { useDevicePreference } from "@/lib/sidebar-layout/device";
import {
  DRIVER_FILTERS,
  type DriverFilter,
  driverParam,
  matchesDriver,
  shownByFilter,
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
  /** Another page can extend this list. */
  hasMore: boolean;
  /** The filter's counts can be said: the server said them, or every page has been read. */
  countsKnown: boolean;
  more: () => void;
  loadingMore: boolean;
  /**
   * How many subthreads each choice of the filter shows, where that is known for certain: as the
   * server counted them on the list's first page, or every page of it read. Null where it isn't.
   */
  counts: () => Record<DriverFilter, number | null>;
};

type Pages = InfiniteData<ChannelPage, unknown>;

/** A cursor is opaque. A server returning one we already followed has ended this list. */
function nextCursor(page: ChannelPage, pages: ChannelPage[]) {
  const cursor = page.nextCursor;
  return cursor &&
    pages.findIndex((p) => p.nextCursor === cursor) === pages.length - 1
    ? cursor
    : undefined;
}

const complete = (data: Pages | undefined) =>
  data !== undefined && data.pages.at(-1)?.nextCursor == null;

const live = (pages: Pages) =>
  pages.pages
    .flatMap((page) => page.channels)
    .filter((channel) => !channel.archivedAt);

/** The filter's choices as the server counted them, on the first page of the list. */
function countsOf(
  data: InfiniteData<SubthreadPage, unknown> | undefined,
): Record<DriverFilter, number | null> | null {
  const said = data?.pages[0]?.driverCounts;
  return said ? { you: said.person, bot: said.bot, all: said.all } : null;
}

/**
 * The subthreads this list shows.
 *
 * Where the server lists them itself (getDeployment `subthreadList`), Home's and each Bot's come from
 * its list of subthreads: every main chat's subthreads and the work Bots handed out, the shared
 * conversations the person is in, never a main chat or an archived one, already narrowed to the
 * filter's driver (keeping what waits on the person, whoever drives it), with the counts of each
 * choice on its first page.
 *
 * On a server from before it: one Bot's, from the server, narrowed to the filter's driver and without
 * archived ones where the server keeps personal order (and every one of the Bot's otherwise), with the
 * shared conversations it takes part in added (`withSharedRows`); Home's are the roster's, with
 * archived ones and other drivers left out here.
 */
export function useSubthreads(
  scope: ShellScope,
  filter: DriverFilter,
): Subthreads {
  const order = useQuery(personalOrderQueryOptions());
  const listed = useQuery(subthreadListQueryOptions());
  const known =
    (order.data !== undefined || order.isError) &&
    (listed.data !== undefined || listed.isError);
  const personalOrder = order.data === true;
  // The server's own list of subthreads, where it keeps personal order (the filter is its).
  const served = personalOrder && listed.data === true;
  const botId = scope.kind === "bot" ? scope.botId : "";
  const driver = personalOrder ? driverParam(filter) : undefined;
  // The Bot's subthreads and the work it handed out, on its list, where the server keeps main chats.
  const withSubthreads = useMainChats();

  const listOfSubthreads = useInfiniteQuery({
    ...subthreadListInfiniteQueryOptions(
      scope.kind === "bot" ? scope.botId : null,
      driver,
    ),
    getNextPageParam: nextCursor,
    enabled: known && served,
  });
  const ranked = useInfiniteQuery({
    ...subthreadsInfiniteQueryOptions(botId, driver, withSubthreads),
    getNextPageParam: nextCursor,
    enabled: known && !served && personalOrder && scope.kind === "bot",
  });
  // The Bot's plain list: its subthreads where the server keeps no personal order, and where it
  // does, where its shared conversations come from (`withSharedRows`).
  const plain = useInfiniteQuery({
    ...botConversationsInfiniteQueryOptions(botId, SUBTHREAD_PAGE),
    getNextPageParam: nextCursor,
    enabled: known && !served && scope.kind === "bot",
  });
  const rosterOptions = channelListQueryOptions();
  const roster = useInfiniteQuery({
    ...rosterOptions,
    getNextPageParam: (...args) =>
      nextCursor(args[0], args[1])
        ? rosterOptions.getNextPageParam(...args)
        : undefined,
    enabled: known && !served && scope.kind === "home",
  });
  const query = served
    ? listOfSubthreads
    : scope.kind === "home"
      ? roster
      : personalOrder
        ? ranked
        : plain;
  const addsShared = !served && scope.kind === "bot" && personalOrder;
  // The one rule of which conversations a list shows: never the coordinator's, in the new design
  // (lib/chief-of-staff/coordinator.ts, shared/coordinator.ts).
  const shown = useListedBot();

  const rows = useMemo(() => {
    if (!query.data || !shown.ready) return NO_ROWS;
    // Never a main chat: a Bot's list opens it from its own row, and Home leaves it out. The server
    // leaves it out of every list of subthreads; a server from before that may still send it.
    const listed = query.data
      .filter(
        (channel) => channel.main !== true && shown.showsConversation(channel),
      )
      .map(listRow);
    return (
      addsShared
        ? withSharedRows(
            listed,
            plain.data?.filter(shown.showsConversation),
            ranked.hasNextPage,
          )
        : listed
    ).filter(
      // What waits on the person stays, whoever drives it (`shownByFilter`).
      (row) => !personalOrder || (!row.archived && shownByFilter(filter, row)),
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

  // The pages as the cache holds them (the list's `select` flattens them): the first says the counts.
  // Read on every render, which each new page of the list brings.
  const servedCounts = () =>
    served
      ? countsOf(
          queryClient.getQueryData<InfiniteData<SubthreadPage, unknown>>(
            subthreadListInfiniteQueryOptions(
              scope.kind === "bot" ? scope.botId : null,
              driver,
            ).queryKey,
          ),
        )
      : null;

  const done =
    !query.hasNextPage &&
    query.data !== undefined &&
    (!addsShared || (!plain.hasNextPage && plain.data !== undefined));

  // Shared rows are read as far back as the ranked rows reach, and on once those end.
  const moreShared = addsShared && plain.hasNextPage && filter !== "bot";

  return {
    personalOrder,
    pending:
      !known ||
      !shown.ready ||
      !readSettled(query) ||
      (addsShared && !readSettled(plain)),
    error: query.error ?? (addsShared ? plain.error : null),
    rows,
    hasMore: query.hasNextPage || moreShared,
    countsKnown: served ? servedCounts() !== null : done,
    more: () => {
      if (query.hasNextPage && !query.isError)
        void query.fetchNextPage({ cancelRefetch: false });
      if (
        moreShared &&
        !plain.isError &&
        (!ranked.hasNextPage ||
          oldestUnpinned((plain.data ?? []).map(listRow)) >=
            oldestUnpinned((ranked.data ?? []).map(listRow)))
      )
        void plain.fetchNextPage({ cancelRefetch: false });
    },
    loadingMore:
      query.isFetchingNextPage || (addsShared && plain.isFetchingNextPage),
    counts: () => {
      const counts: Record<DriverFilter, number | null> = {
        you: null,
        bot: null,
        all: null,
      };
      // As the server counted them on the list's first page: the whole list, read to its end or not.
      if (served) return servedCounts() ?? counts;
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
