import { type Range, useVirtualizer } from "@tanstack/react-virtual";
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

// Don't add a scroll listener for an ordinary Inbox. A long section shares the Inbox's
// scroller with the headings, sticky tabs and the sections before and after it.
export function InboxRows(props: Rows) {
  if (props.entries.length <= 40) return props.entries.map(props.children);
  return <LongRows {...props} />;
}

const OVERSCAN = 5;

function LongRows({ entries, expanded, descriptions, children }: Rows) {
  const box = useRef<HTMLOListElement>(null);
  const scroller = useScrollParent(box);
  // Don't measure the unstyled document as the viewport. A 300-row section could otherwise
  // render every row on the first frame, then keep the unstyled heights for rows off screen.
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    if (!scroller) return;
    const check = () => {
      if (getComputedStyle(scroller).overflowY !== "visible") {
        setReady(true);
        resize?.disconnect();
      }
    };
    const resize = new ResizeObserver(check);
    resize.observe(scroller);
    check();
    return () => resize.disconnect();
  }, [scroller]);
  const scrollMargin = useOffsetIn(box, scroller);
  const { rangeExtractor: aroundFocus, focusProps } = useFocusBand(OVERSCAN);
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
    enabled: ready,
    count: entries.length,
    getScrollElement: () => scroller,
    getItemKey,
    estimateSize: () => 72,
    overscan: OVERSCAN,
    scrollMargin,
    rangeExtractor,
    useAnimationFrameWithResizeObserver: true,
  });
  return (
    <ol
      className="inbox-window"
      ref={box}
      style={{ height: list.getTotalSize() }}
      {...focusProps}
    >
      {list.getVirtualItems().map((item) => {
        const entry = entries[item.index];
        if (!entry) return null;
        return (
          <li
            aria-description={descriptions?.get(entry.id)}
            aria-posinset={item.index + 1}
            aria-setsize={entries.length}
            data-index={item.index}
            key={item.key}
            ref={list.measureElement}
            style={{ transform: `translateY(${item.start - scrollMargin}px)` }}
          >
            {children(entry)}
          </li>
        );
      })}
    </ol>
  );
}
