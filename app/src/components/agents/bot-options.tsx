import {
  useVirtualizer,
  type Range as VirtualRange,
} from "@tanstack/react-virtual";
import {
  type ComponentProps,
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useRef,
} from "react";
import { type ComboboxItem, ComboboxList } from "@/components/ui/combobox";
import { useFocusBand } from "@/hooks/use-focus-band";
import { SCROLL_ROOT, useScrollParent } from "@/hooks/use-scroll-parent";

/** Home and Search use a window for larger rosters, even while the query narrows the list. */
export const LARGE_ROSTER = 40;
export type BotHighlight = { index: number; reveal: boolean };

/** Keep aria-activedescendant in the page even when the person scrolls with
 * a wheel. Home, End and arrow wrap can jump outside the overscan in one key. */
export function BotOptions<T extends { id: string }>({
  rows,
  highlight,
  query,
  className,
  children,
}: {
  rows: readonly T[];
  highlight: BotHighlight | null;
  query: string;
  className: string;
  children: (
    bot: T,
    props: ComponentProps<typeof ComboboxItem> & { "data-index": number },
  ) => ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const scroller = useScrollParent(box);
  const active = highlight?.index ?? -1;
  const { rangeExtractor: aroundFocus, focusProps } = useFocusBand(6, rows);
  const rangeExtractor = useCallback(
    (range: VirtualRange) => {
      const shown = new Set(aroundFocus(range));
      shown.add(0);
      shown.add(range.count - 1);
      if (active >= 0 && active < range.count) shown.add(active);
      return [...shown].sort((a, b) => a - b);
    },
    [active, aroundFocus],
  );
  const getItemKey = useCallback(
    (index: number) => rows[index]?.id ?? index,
    [rows],
  );
  const list = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller,
    getItemKey,
    estimateSize: () => 39,
    overscan: 6,
    rangeExtractor,
    scrollPaddingEnd: 8,
  });
  const previousQuery = useRef(query);
  useLayoutEffect(() => {
    if (previousQuery.current === query) return;
    previousQuery.current = query;
    list.scrollToOffset(0);
  }, [list, query]);
  useLayoutEffect(() => {
    if (!scroller || !highlight?.reveal || highlight.index >= rows.length)
      return;
    // A no-op scrollToIndex still reconciles its target on the next frame,
    // pulling someone back if they wheel away from an already visible option.
    const target = list.getOffsetForIndex(highlight.index, "auto");
    if (target && target[0] !== list.scrollOffset)
      list.scrollToIndex(highlight.index, { align: "auto" });
  }, [list, scroller, highlight, rows.length]);
  return (
    // A zero-height empty list draws no rows until ResizeObserver runs. Keep it
    // measurable so Escape to clear, immediately followed by End, names a real option.
    <ComboboxList className={`${className} min-h-px`} {...SCROLL_ROOT}>
      <div
        className="relative"
        ref={box}
        style={{ height: list.getTotalSize() }}
        {...focusProps}
      >
        {list.getVirtualItems().map((item) => {
          const bot = rows[item.index];
          if (!bot) return null;
          return children(bot, {
            index: item.index,
            "aria-posinset": item.index + 1,
            "aria-setsize": rows.length,
            "data-index": item.index,
            ref: list.measureElement,
            style: { position: "absolute", top: item.start },
          });
        })}
      </div>
    </ComboboxList>
  );
}
