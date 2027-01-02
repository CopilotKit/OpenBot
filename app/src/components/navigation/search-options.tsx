import { type Range, useVirtualizer } from "@tanstack/react-virtual";
import {
  type ComponentProps,
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useRef,
} from "react";
import {
  SMALL_SCREEN,
  useMedia,
} from "@/components/redesign-shell/shell-state";
import { useFocusBand } from "@/hooks/use-focus-band";
import { useOffsetIn, useScrollParent } from "@/hooks/use-scroll-parent";

export type SearchResult = {
  id: string;
  label: string;
  detail?: string;
  media: ReactNode;
  /** A number at the row's end (Inbox's For review). */
  count?: number;
  run: (id: string) => void;
};

type Options = {
  id: string;
  results: SearchResult[];
  active?: SearchResult;
  onHover: (id: string) => void;
};

/** The first pages, actions and files stay in normal flow. Each group keeps its own heading. */
export function SearchOptions(props: Options) {
  const { results } = props;
  const render = (index: number, propsForRow?: ComponentProps<"div">) => {
    const result = results[index];
    if (!result) return null;
    const isActive = result === props.active;
    return (
      // biome-ignore lint/a11y/useFocusableInteractive: focus stays in the box; the box names the active option.
      // biome-ignore lint/a11y/useKeyWithClickEvents: the box's arrows and Enter are the keyboard path.
      <div
        aria-selected={isActive}
        className="search-menu-row"
        data-row=""
        id={`${props.id}-${result.id}`}
        key={result.id}
        onClick={() => result.run(result.id)}
        onMouseMove={() => {
          if (!isActive) props.onHover(result.id);
        }}
        role="option"
        {...propsForRow}
      >
        {result.media}
        <span className="search-menu-words">
          <b>{result.label}</b>
          {result.detail ? <em>{result.detail}</em> : null}
        </span>
        {result.count ? (
          <em className="search-menu-count">{result.count}</em>
        ) : null}
      </div>
    );
  };
  if (results.length <= 40) return results.map((_, index) => render(index));
  return (
    <LongOptions
      results={results}
      selected={props.active ? results.indexOf(props.active) : -1}
    >
      {render}
    </LongOptions>
  );
}

const OVERSCAN = 6;

/** The input holds focus, so its active descendant has to stay mounted even when the list is
 * scrolled away from it, and from the very first render after End, arrow wrap or Back. */
function LongOptions({
  results,
  selected,
  children,
}: {
  results: SearchResult[];
  selected: number;
  children: (
    index: number,
    props: ComponentProps<"div"> & { "data-index": number },
  ) => ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const scroller = useScrollParent(box);
  const scrollMargin = useOffsetIn(box, scroller);
  const { rangeExtractor: aroundFocus, focusProps } = useFocusBand(
    OVERSCAN,
    results,
  );
  const rangeExtractor = useCallback(
    (range: Range) => {
      const indexes = aroundFocus(range);
      if (selected >= 0 && !indexes.includes(selected)) indexes.push(selected);
      return indexes.sort((a, b) => a - b);
    },
    [aroundFocus, selected],
  );
  const phone = useMedia(SMALL_SCREEN);
  const list = useVirtualizer({
    count: results.length,
    getScrollElement: () => scroller,
    initialOffset: () => scroller?.scrollTop ?? 0,
    // Back can open on the final page before the scroller is attached.
    initialRect: { width: 1, height: 1 },
    getItemKey: (index) => results[index]?.id ?? index,
    estimateSize: (index) =>
      results[index]?.detail ? (phone ? 61 : 58) : phone ? 48 : 38,
    // The text's fractional line heights add up to whole rows over a long list.
    measureElement: (element, entry) =>
      entry?.borderBoxSize[0]?.blockSize ??
      element.getBoundingClientRect().height,
    overscan: OVERSCAN,
    scrollMargin,
    rangeExtractor,
    useAnimationFrameWithResizeObserver: true,
  });
  const ownsSelection = selected >= 0;
  useLayoutEffect(() => {
    // The groups share one scroller. Another group's size corrections can
    // displace the highlighted row after keyboard navigation, especially on
    // iOS where TanStack defers them until scrolling stops.
    list.shouldAdjustScrollPositionOnItemSizeChange = ownsSelection
      ? undefined
      : () => false;
  }, [list, ownsSelection]);
  const previous = useRef(phone);
  useLayoutEffect(() => {
    if (previous.current === phone) return;
    previous.current = phone;
    list.measure();
    // A new width moves the selected row by whole screens. Let the virtualizer follow the
    // target as new measurements arrive, including when other groups follow this one.
    if (selected >= 0) list.scrollToIndex(selected, { align: "center" });
  }, [phone, list, selected]);
  return (
    <div
      className="relative"
      ref={box}
      style={{ height: list.getTotalSize() }}
      {...focusProps}
    >
      {list.getVirtualItems().map((item) =>
        children(item.index, {
          "aria-posinset": item.index + 1,
          "aria-setsize": results.length,
          "data-index": item.index,
          ref: list.measureElement,
          style: {
            position: "absolute",
            insetInline: 0,
            top: item.start - scrollMargin,
          },
        }),
      )}
    </div>
  );
}
