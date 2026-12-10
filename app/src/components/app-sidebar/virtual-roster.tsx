import {
  type UseInfiniteQueryResult,
  useQueryClient,
} from "@tanstack/react-query";
import {
  defaultRangeExtractor,
  type Range,
  useVirtualizer,
} from "@tanstack/react-virtual";
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { SidebarGroupLabel } from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { useIsMobile } from "@/hooks/use-mobile";
import { useTouchTyping } from "@/hooks/use-touch-typing";
import {
  type ChannelSummary,
  channelKeys,
  type RosterCache,
  type RosterWindow,
  rosterPageParam,
} from "@/lib/channels/queries";
import { readRosterTop } from "@/lib/channels/roster-head";
import { loadFailure } from "@/lib/load-failure";
import type { ConversationView } from "@/lib/settings/conversation-view";
import { cn } from "@/lib/utils";
import { Button } from "../ui/button";

/*
 * THE ROSTER DRAWS ONLY THE ROWS ON SCREEN, AND KEEPS THE PLACE OF EVERY ROW IT HAS SEEN.
 *
 * Every conversation loaded used to be a row in the page, and every page loaded stayed loaded: at a
 * few thousand conversations the sidebar held a few thousand rows, each with its avatar, context
 * menu and two dialogs, and scrolling, typing and every live update slowed with it. Now the rows are
 * drawn as they come into view (TanStack Virtual, the virtualizer TanStack Query and Table pair
 * with), a few above and below to keep scrolling smooth.
 *
 * The roster keeps a bounded number of pages (`CONVERSATION_MAX_PAGES`). Scrolled far down, the
 * pages at the top are let go of; their rows keep their places as quiet placeholders, so nothing on
 * screen moves when a page goes, and scrolling back up to them reads them again. The labels and the
 * pinned rows keep their places too: how many were pinned is remembered from when the top was held.
 */

/** What one line of the roster is. */
export type RosterItem =
  | { kind: "label"; key: string; label: string; spaced: boolean }
  | { kind: "row"; key: string; channel: ChannelSummary }
  | { kind: "gap"; key: string }
  | { kind: "more"; key: string };

/**
 * The roster's lines: the Pinned and Recents labels, the rows held, a placeholder for each row of a
 * page let go of, and the line that loads older conversations.
 *
 * Pinned first, as the server orders the roster and `pinnedFirst` lifts a pin made since. With the
 * top let go of, the pinned rows and labels it had are placeholders in the same places
 * (`pinnedAtTop`), and the rows held are drawn in the order they were read.
 */
export function rosterItems(
  roster: RosterWindow,
  pinnedAtTop: number,
  hasNextPage: boolean,
  pinnedFirst: (channels: ChannelSummary[]) => ChannelSummary[],
): RosterItem[] {
  const items: RosterItem[] = [];
  const rows = (channels: ChannelSummary[]) => {
    for (const channel of channels)
      items.push({ kind: "row", key: channel.id, channel });
  };
  const gaps = (count: number) => {
    for (let at = 0; at < count; at++)
      items.push({ kind: "gap", key: `gap-${items.length}` });
  };
  if (roster.top) {
    const ordered = pinnedFirst(roster.channels);
    const pinned = ordered.filter((channel) => channel.pinned);
    const recents = ordered.filter((channel) => !channel.pinned);
    if (pinned.length > 0) {
      items.push({
        kind: "label",
        key: "label-pinned",
        label: "Pinned",
        spaced: false,
      });
      rows(pinned);
    }
    if (recents.length > 0 || hasNextPage) {
      items.push({
        kind: "label",
        key: "label-recents",
        label: "Recents",
        spaced: pinned.length > 0,
      });
      rows(recents);
    }
  } else {
    const pinned = Math.min(pinnedAtTop, roster.offset);
    if (pinned > 0) {
      items.push({
        kind: "label",
        key: "label-pinned",
        label: "Pinned",
        spaced: false,
      });
      gaps(pinned);
    }
    items.push({
      kind: "label",
      key: "label-recents",
      label: "Recents",
      spaced: pinned > 0,
    });
    gaps(roster.offset - pinned);
    rows(roster.channels);
  }
  if (hasNextPage) items.push({ kind: "more", key: "more" });
  return items;
}

/** The lines the roster's first page takes: its labels and the server's fifty rows. */
const TOP_ITEMS = 52;

/** How far below the top the pages held have to start for the top to be read on its own. */
const JUMP_FROM_ROWS = 150;

/**
 * A row's height before it is measured: what `ChannelItemContent` draws in each view, and its gap.
 * On a phone or in a narrow window (`larger`) a one-line row is 44px (channel.tsx).
 */
function estimateFor(
  item: RosterItem | undefined,
  view: ConversationView,
  larger: boolean,
) {
  if (!item) return 0;
  if (item.kind === "label") return item.spaced ? 39 : 32;
  if (item.kind === "more") return larger ? 68 : 56;
  return view === "compact" ? (larger ? 44 : 32) : 53;
}

/** Where a page that was let go of will be: the rows' shapes, quiet, until it is read again. */
function GapRow({ view, index }: { view: ConversationView; index: number }) {
  const widths = ["w-3/5", "w-4/5", "w-1/2", "w-2/3", "w-3/4"];
  const width = widths[index % widths.length];
  if (view === "compact")
    return (
      <div
        aria-hidden="true"
        // As tall as the row it stands for, which is 44px on a phone or in a narrow window.
        className="flex w-full flex-row items-center gap-2 rounded-lg px-2.5 py-1.5 pointer-coarse:min-h-11 max-md:min-h-11"
        data-slot="roster-gap"
      >
        <Skeleton className="size-5 shrink-0 rounded-full pointer-coarse:size-6 max-md:size-6" />
        <div className="flex h-5 min-w-0 flex-1 items-center">
          <Skeleton className={cn("h-3.5", width)} />
        </div>
      </div>
    );
  return (
    <div
      aria-hidden="true"
      className="flex w-full flex-row items-center gap-2 rounded-lg px-2.5 py-2"
      data-slot="roster-gap"
    >
      <Skeleton className="size-8 shrink-0 rounded-full" />
      <div className="min-w-0 flex-1">
        <div className="flex h-5 items-center">
          <Skeleton className={cn("h-3.5", width)} />
        </div>
        <div className="mt-px flex h-4 items-center">
          <Skeleton className="h-3 w-2/5" />
        </div>
      </div>
    </div>
  );
}

type Paging = Pick<
  UseInfiniteQueryResult<RosterWindow>,
  | "hasPreviousPage"
  | "isFetching"
  | "isFetchPreviousPageError"
  | "error"
  | "fetchPreviousPage"
  | "refetch"
>;

/**
 * Whether a page just read in front of the first one held meets it. The server's cursor names where
 * the page after it starts, so it meets when that is where the page held was read from. A page that
 * runs on into the one held (a conversation moved up since, so the page reaches further) meets it
 * too; the conversation on both is drawn once (`rosterRows`). Anything else may have skipped
 * conversations between them (one unpinned since, say), and the pages held are read again from here.
 */
export function meetsNextPage(data: {
  pages: { channels: ChannelSummary[]; nextCursor: string | null }[];
  pageParams: unknown[];
}): boolean {
  const [first, second] = data.pages;
  if (!first || !second) return true;
  if (first.nextCursor === rosterPageParam(data.pageParams[1]).cursors.at(-1))
    return true;
  const held = new Set(second.channels.map((channel) => channel.id));
  return first.channels.some((channel) => held.has(channel.id));
}

/**
 * The roster's lines, virtualized in the sidebar's own scroller (`scrollRoot`).
 *
 * `renderRow` draws a conversation's row; `renderMore` the line that loads older ones. Keyboard focus
 * stays: the row that has it is kept drawn while it is scrolled out of sight, so focus is never
 * dropped to the page, and Tab moves on to the next row, which the browser scrolls into view.
 */
export function VirtualRoster({
  items,
  view,
  scrollRoot,
  paging,
  renderRow,
  renderMore,
}: {
  items: RosterItem[];
  view: ConversationView;
  scrollRoot: RefObject<HTMLDivElement | null>;
  paging: Paging;
  renderRow: (channel: ChannelSummary) => ReactNode;
  renderMore: () => ReactNode;
}) {
  const queryClient = useQueryClient();
  const list = useRef<HTMLDivElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const focused = useRef<number | null>(null);
  const touch = useTouchTyping();
  const narrow = useIsMobile();

  // Where the list starts in the scroller: under the search box.
  useLayoutEffect(() => {
    const root = scrollRoot.current;
    const element = list.current;
    if (!root || !element) return;
    const measure = () =>
      setScrollMargin(
        element.getBoundingClientRect().top -
          root.getBoundingClientRect().top +
          root.scrollTop,
      );
    measure();
    if (typeof ResizeObserver === "undefined") return;
    // On the next frame, for the same reason as the rows' own measuring (below).
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    observer.observe(root);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [scrollRoot]);

  const rangeExtractor = useCallback((range: Range) => {
    const indexes = defaultRangeExtractor(range);
    const kept = focused.current;
    if (kept === null || indexes.includes(kept)) return indexes;
    return [...indexes, kept].sort((a, b) => a - b);
  }, []);

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRoot.current,
    estimateSize: (index) => estimateFor(items[index], view, touch || narrow),
    getItemKey: (index) => items[index]?.key ?? index,
    overscan: 12,
    /*
     * Rows are measured on the next frame, not inside the ResizeObserver's own callback: measured
     * there, the new height moved the rows below in the same frame, and WebKit (Safari, OpenBot
     * Desktop on a Mac) raised "ResizeObserver loop completed with undelivered notifications" as a
     * page error while scrolling.
     */
    useAnimationFrameWithResizeObserver: true,
    gap: 1,
    paddingEnd: 8,
    scrollMargin,
    rangeExtractor,
  });
  const virtual = virtualizer.getVirtualItems();

  /*
   * A placeholder in sight: the page before the first one held is read again. One at a time, and
   * not after a failure, which the person retries. A page that does not meet the one held means the
   * roster moved under it, and the pages held are read again from there (`meetsNextPage`).
   */
  const gapInSight = virtual.some((one) => items[one.index]?.kind === "gap");
  /*
   * The top of the roster in sight, with the pages held far below it (dragged up the scrollbar, or
   * Home): the first page is read on its own (`readRosterTop`) rather than every page in between,
   * one after another.
   */
  const gaps = items.filter((item) => item.kind === "gap").length;
  const topInSight =
    gaps >= JUMP_FROM_ROWS &&
    virtual.some(
      (one) => one.index < TOP_ITEMS && items[one.index]?.kind === "gap",
    );
  const { hasPreviousPage, isFetching, isFetchPreviousPageError } = paging;
  const fetchPreviousPage = paging.fetchPreviousPage;
  const refetch = paging.refetch;
  useEffect(() => {
    if (
      !gapInSight ||
      !hasPreviousPage ||
      isFetching ||
      isFetchPreviousPageError
    )
      return;
    const walkBack = () =>
      fetchPreviousPage({ cancelRefetch: false }).then((result) => {
        if (result.isError) return;
        const held = queryClient.getQueryData<RosterCache>(channelKeys.list());
        if (held && !meetsNextPage(held)) void refetch();
      });
    if (topInSight)
      void readRosterTop(queryClient).then((done) => {
        // Failed: back up page by page instead. On its way already: nothing more to ask.
        if (done === false) void walkBack();
      });
    else void walkBack();
  }, [
    gapInSight,
    topInSight,
    hasPreviousPage,
    isFetching,
    isFetchPreviousPageError,
    fetchPreviousPage,
    refetch,
    queryClient,
  ]);

  const lastGap = items.findLastIndex((item) => item.kind === "gap");

  return (
    <div
      ref={list}
      // Not shrunk to the scroller: its rows are placed absolutely, so it has no height of its own.
      className="relative w-full shrink-0"
      data-slot="roster"
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          focused.current = null;
      }}
      onFocusCapture={(event) => {
        const line = (event.target as HTMLElement).closest<HTMLElement>(
          "[data-index]",
        );
        focused.current = line ? Number(line.dataset.index) : null;
      }}
      style={{ height: virtualizer.getTotalSize() }}
    >
      {virtual.map((one) => {
        const item = items[one.index];
        if (!item) return null;
        return (
          <div
            className={cn(
              "absolute top-0 left-0 w-full px-2",
              // The Pinned group's own bottom padding, less the 1px gap every line has.
              item.kind === "label" && item.spaced && "pt-[7px]",
            )}
            data-index={one.index}
            key={one.key}
            ref={virtualizer.measureElement}
            style={{ transform: `translateY(${one.start - scrollMargin}px)` }}
          >
            {item.kind === "label" ? (
              <SidebarGroupLabel className="px-2.5">
                {item.label}
              </SidebarGroupLabel>
            ) : item.kind === "row" ? (
              renderRow(item.channel)
            ) : item.kind === "more" ? (
              renderMore()
            ) : one.index === lastGap && isFetchPreviousPageError ? (
              <div className="px-2 py-3 text-center">
                <p role="alert" className="mb-2 text-xs text-muted-foreground">
                  {loadFailure(
                    paging.error,
                    "Couldn't load these conversations.",
                  )}
                </p>
                <Button
                  className="w-full text-xs"
                  disabled={paging.isFetching}
                  onClick={() =>
                    void fetchPreviousPage({ cancelRefetch: false })
                  }
                  size="sm"
                  variant="ghost"
                >
                  Try again
                </Button>
              </div>
            ) : (
              <GapRow index={one.index} view={view} />
            )}
          </div>
        );
      })}
    </div>
  );
}
