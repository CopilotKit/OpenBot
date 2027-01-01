import { type Range, useVirtualizer } from "@tanstack/react-virtual";
import {
  type ComponentProps,
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { MessageScrollerContent } from "@/components/ui/message-scroller";
import { useFocusBand } from "@/hooks/use-focus-band";
import { useScrollParent } from "@/hooks/use-scroll-parent";
import { keyOf } from "@/lib/hotkeys/hotkeys";
import { PAGE_ROWS } from "./transcript-pages";

/** Keep short conversations on the scroller's ordinary path. */
const WINDOW_FROM = PAGE_ROWS * 4;
const OVERSCAN = 12;

/**
 * One owner for a prepend. The scroller keeps the reader's place up to and including
 * the first windowed page. Once mounted, TanStack owns the anchor as it measures the
 * incoming rows. Letting both move the reader subtracts the same size change twice.
 */
export function useTranscriptWindow(enabled: boolean, count: number) {
  const windowed =
    enabled && count > WINDOW_FROM && typeof ResizeObserver !== "undefined";
  const previous = useRef(false);
  const preserveScrollOnPrepend = !windowed || !previous.current;
  useLayoutEffect(() => {
    previous.current = windowed;
  }, [windowed]);
  return { windowed, preserveScrollOnPrepend };
}

export type RowMeasure = {
  ref?: (node: HTMLDivElement | null) => void;
  "data-index"?: number;
};

type Pins = { focus?: string; start?: string; end?: string };

/**
 * A row with keyboard focus, and any text selected across rows, must survive scrolling.
 * Native Find and Select All need the loaded text in the DOM before the browser acts.
 */
function useReading(view: HTMLElement | null, on: boolean) {
  const [pins, setPins] = useState<Pins>({});
  const [find, setFind] = useState(false);
  useEffect(() => {
    if (!view || !on) return;
    const row = (node: Node | null | undefined) => {
      if (!node || !view.contains(node)) return undefined;
      const element = node instanceof Element ? node : node.parentElement;
      return element?.closest<HTMLElement>("[data-message-id]")?.dataset
        .messageId;
    };
    const read = () => {
      const selection = document.getSelection();
      const focus = row(document.activeElement);
      const start = selection?.isCollapsed
        ? undefined
        : row(selection?.anchorNode);
      const end = selection?.isCollapsed
        ? undefined
        : row(selection?.focusNode);
      setPins((prev) =>
        prev.focus === focus && prev.start === start && prev.end === end
          ? prev
          : { focus, start, end },
      );
    };
    const resume = () => setFind(false);
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") resume();
      const key = keyOf(event);
      if (!(event.ctrlKey || event.metaKey) || !(key === "f" || key === "a"))
        return;
      if (key === "a" && !view.contains(document.activeElement)) return;
      flushSync(() => setFind(true));
    };
    read();
    view.addEventListener("focusin", read);
    view.addEventListener("focusout", read);
    document.addEventListener("selectionchange", read);
    document.addEventListener("keydown", key, true);
    document.addEventListener("pointerdown", resume, true);
    return () => {
      view.removeEventListener("focusin", read);
      view.removeEventListener("focusout", read);
      document.removeEventListener("selectionchange", read);
      document.removeEventListener("keydown", key, true);
      document.removeEventListener("pointerdown", resume, true);
    };
  }, [view, on]);
  return { pins, find };
}

/**
 * The scroller still owns following, turn anchors and the jump button. Keep its real rows
 * in flow, with a spacer only where the virtualizer skips a run of measured rows. That way
 * a streamed answer or an opened card grows normally without covering its neighbours.
 */
export function TranscriptWindow<T extends { id: string }>({
  ref,
  rows,
  windowed,
  from = 0,
  split = rows.length,
  gap = 24,
  rowId,
  intro,
  target,
  render,
  history,
  children,
  ...content
}: Omit<
  ComponentProps<typeof MessageScrollerContent>,
  "children" | "target" | "render"
> & {
  intro?: ReactNode;
  rows: readonly T[];
  windowed: boolean;
  from?: number;
  split?: number;
  gap?: number;
  /** A folded step has no row of its own. */
  rowId?: (row: T) => string | null;
  /** A rail or Show in chat destination. Null means look for a card by its contents. */
  target?: string | null | undefined;
  render: (row: T, index: number, measure: RowMeasure) => ReactElement | null;
  history?: (rows: ReactNode) => ReactNode;
  children?: ReactNode;
}) {
  const entries = useMemo(() => {
    const result: { row: T; id: string; index: number }[] = [];
    for (let index = from; index < rows.length; index++) {
      const row = rows[index];
      if (!row) continue;
      const id = rowId ? rowId(row) : row.id;
      if (id !== null) result.push({ row, id, index });
    }
    return result;
  }, [from, rows, rowId]);
  const list = useRef<HTMLDivElement | null>(null);
  const toList = useCallback(
    (node: HTMLDivElement | null) => {
      list.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref) ref.current = node;
    },
    [ref],
  );
  const viewport = useScrollParent(list);
  const count = entries.length;
  const on = windowed && count > 0 && viewport !== null;
  const { pins, find } = useReading(viewport, on);
  const focus = useFocusBand(OVERSCAN);
  const { focusProps } = focus;
  const getItemKey = useCallback((i: number) => entries[i]?.id ?? i, [entries]);
  const rangeExtractor = (range: Range) => {
    if (find || target === null) return entries.map((_, i) => i);
    const indices = new Set(focus.rangeExtractor(range));
    // The live edge stays mounted while reading back, including the latest turn's controls.
    for (let i = Math.max(0, count - PAGE_ROWS); i < count; i++) indices.add(i);
    indices.add(0);
    const locate = (id?: string) =>
      id ? entries.findIndex((item) => item.id === id) : -1;
    // Indexes move on prepend. Keep the focused message by id as well as by index.
    const focused = locate(pins.focus);
    if (focused >= 0) indices.add(focused);
    const targetIndex = locate(target);
    if (targetIndex >= 0) {
      for (
        let i = Math.max(0, targetIndex - 8);
        i <= Math.min(count - 1, targetIndex + 8);
        i++
      )
        indices.add(i);
    }
    const start = locate(pins.start);
    const end = locate(pins.end);
    if (start >= 0 && end >= 0) {
      for (let i = Math.min(start, end); i <= Math.max(start, end); i++)
        indices.add(i);
    }
    return [...indices].sort((a, b) => a - b);
  };
  const virtual = useVirtualizer<HTMLElement, HTMLDivElement>({
    enabled: on,
    count,
    getScrollElement: () => viewport,
    initialOffset: () => viewport?.scrollTop ?? 0,
    getItemKey,
    estimateSize: () => 64,
    gap,
    overscan: OVERSCAN,
    initialRect: { width: 800, height: 900 },
    anchorTo: "end",
    // Fractional line heights add up over a page. A hand-off has a negative top margin.
    measureElement: (el, entry) =>
      (entry?.borderBoxSize[0]?.blockSize ??
        el.getBoundingClientRect().height) +
      (Number.parseFloat(getComputedStyle(el).marginTop) || 0),
    rangeExtractor,
  });
  const older: ReactNode[] = [];
  const live: ReactNode[] = [];
  const visible = on ? virtual.getVirtualItems() : undefined;
  let previous = -1;
  let bottom = 0;
  for (let i = 0; i < (visible?.length ?? count); i++) {
    const slot = visible?.[i];
    const position = slot?.index ?? i;
    const item = entries[position];
    if (!item) continue;
    const region = item.index < split ? older : live;
    if (slot && position > previous + 1) {
      // Each spacer itself has a flex gap on both sides.
      region.push(
        <div
          aria-hidden
          key={`gap-${item.id}`}
          className="shrink-0"
          style={{ height: Math.max(0, slot.start - bottom - 2 * gap) }}
        />,
      );
    }
    region.push(
      render(
        item.row,
        item.index,
        slot ? { ref: virtual.measureElement, "data-index": position } : {},
      ),
    );
    previous = position;
    bottom = slot?.end ?? 0;
  }
  return (
    <MessageScrollerContent {...content} {...focusProps} ref={toList}>
      {intro}
      {history ? history(older) : older}
      {children}
      {live}
    </MessageScrollerContent>
  );
}
