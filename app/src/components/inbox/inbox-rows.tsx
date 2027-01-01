import {
  type Range,
  useVirtualizer,
  type VirtualItem,
} from "@tanstack/react-virtual";
import {
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useFocusBand } from "@/hooks/use-focus-band";
import { useOffsetIn, useScrollParent } from "@/hooks/use-scroll-parent";
import type { TaskListEntry } from "@/lib/api/generated/model";

type Rows = {
  entries: readonly TaskListEntry[];
  expanded?: string | null;
  /** History dates, also when the heading is off screen. */
  descriptions?: ReadonlyMap<string, string>;
  children: (entry: TaskListEntry) => ReactNode;
};

const OVERSCAN = 5;

// Keep each reply box under the same keyed row across live updates. Switching
// components at the threshold would unmount an answer someone is still typing.
export function InboxRows({ entries, expanded, descriptions, children }: Rows) {
  const long = entries.length > 40;
  const box = useRef<HTMLOListElement>(null);
  const scroller = useScrollParent(box);
  // Don't measure the unstyled document as the viewport. A 300-row section could otherwise
  // render every row on the first frame, then keep the unstyled heights for rows off screen.
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    if (!long || !scroller || ready) return;
    const check = () => {
      if (getComputedStyle(scroller).overflowY !== "visible") {
        setReady(true);
        resize?.disconnect();
      }
    };
    const resize =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(check);
    resize?.observe(scroller);
    check();
    return () => resize?.disconnect();
  }, [long, ready, scroller]);
  const scrollMargin = useOffsetIn(box, long ? scroller : null);
  const {
    focused,
    rangeExtractor: aroundFocus,
    focusProps,
  } = useFocusBand(OVERSCAN, entries);
  const selected = useMemo(
    () => (expanded ? entries.findIndex((entry) => entry.id === expanded) : -1),
    [entries, expanded],
  );
  // Keep the linked answer in the page even when the link opens on the last page, and keep
  // unfinished answers mounted. Tab can enter a section from either end even after scrolling.
  const rangeExtractor = useCallback(
    (range: Range) => {
      const drawn = new Set(aroundFocus(range));
      drawn.add(0);
      drawn.add(range.count - 1);
      if (selected >= 0) drawn.add(selected);
      return [...drawn].sort((a, b) => a - b);
    },
    [aroundFocus, selected],
  );
  const getItemKey = useCallback(
    (index: number) => entries[index]?.id ?? index,
    [entries],
  );
  const list = useVirtualizer({
    enabled: long && ready,
    count: entries.length,
    getScrollElement: () => scroller,
    getItemKey,
    estimateSize: () => 72,
    overscan: OVERSCAN,
    scrollMargin,
    rangeExtractor,
    useAnimationFrameWithResizeObserver: true,
  });
  const slots = long ? list.getVirtualItems() : [];
  const row = (index: number, slot?: VirtualItem) => {
    const entry = entries[index];
    if (!entry) return null;
    return (
      <li
        aria-description={descriptions?.get(entry.id)}
        aria-posinset={index + 1}
        aria-setsize={entries.length}
        data-index={index}
        key={entry.id}
        ref={slot ? list.measureElement : undefined}
        style={
          slot
            ? { transform: `translateY(${slot.start - scrollMargin}px)` }
            : undefined
        }
      >
        {children(entry)}
      </li>
    );
  };
  // On the first measure after a short section grows, preserve both the
  // keyboard target and any open editor until the virtualizer has a viewport.
  const content = !long
    ? entries.map((_, index) => row(index))
    : slots.length
      ? slots.map((slot) => row(slot.index, slot))
      : [
          row(selected),
          focused !== null && focused !== selected ? row(focused) : null,
        ];
  return (
    <ol
      aria-busy={long && !slots.length ? true : undefined}
      className={slots.length ? "inbox-window" : undefined}
      ref={box}
      style={slots.length ? { height: list.getTotalSize() } : undefined}
      {...focusProps}
    >
      {content}
    </ol>
  );
}
