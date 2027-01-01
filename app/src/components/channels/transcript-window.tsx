import {
  defaultRangeExtractor,
  elementScroll,
  type Range,
  useVirtualizer,
} from "@tanstack/react-virtual";
import {
  type ComponentProps,
  type ReactElement,
  type ReactNode,
  type RefObject,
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
  return {
    windowProps: { windowed, watchCards: enabled },
    preserveScrollOnPrepend,
  };
}

export type RowMeasure = {
  ref?: (node: HTMLDivElement | null) => void;
  "data-index"?: number;
};

// The parent rebuilds rows as a reply streams. Keep the same keys and index until
// a row actually moves, so scrolling never has to search through the history.
export function useTranscriptIndex(rows: readonly { id: string }[]) {
  const previous = useRef<{
    ids: string[];
    positions: Map<string, number>;
  } | null>(null);
  const index = useMemo(() => {
    const last = previous.current;
    if (
      last &&
      last.ids.length === rows.length &&
      rows.every((row, i) => row.id === last.ids[i])
    )
      return last;
    const positions = new Map<string, number>();
    const ids = rows.map(({ id }, i) => {
      positions.set(id, i);
      return id;
    });
    return { ids, positions };
  }, [rows]);
  useLayoutEffect(() => {
    previous.current = index;
  }, [index]);
  const getItemKey = useCallback((i: number) => index.ids[i] ?? i, [index]);
  return { getItemKey, positions: index.positions };
}
const NO_ROWS: never[] = [];
type Pins = {
  focus?: string;
  viewport?: boolean;
  start?: string;
  end?: string;
};

/**
 * A row with keyboard focus, and any text selected across rows, must survive scrolling.
 * Native Find and Select All need the loaded text in the DOM before the browser acts.
 */
function useReading(
  view: HTMLElement | null,
  on: boolean,
  drawTo?: (index: number) => void,
) {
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
    let last: Pins = {};
    const read = () => {
      const selection = document.getSelection();
      const focus = row(document.activeElement);
      const viewport = document.activeElement === view;
      const start = selection?.isCollapsed
        ? undefined
        : row(selection?.anchorNode);
      const end = selection?.isCollapsed
        ? undefined
        : row(selection?.focusNode);
      if (
        last.focus === focus &&
        last.viewport === viewport &&
        last.start === start &&
        last.end === end
      )
        return;
      last = { focus, viewport, start, end };
      setPins(last);
    };
    const selectionChanged = () => {
      // The editor also fires selectionchange on every keystroke.
      const selection = document.getSelection();
      if (
        !last.start &&
        !last.end &&
        (selection?.isCollapsed ||
          (!view.contains(selection?.anchorNode ?? null) &&
            !view.contains(selection?.focusNode ?? null)))
      )
        return;
      read();
    };
    // A Tab can cross the window before a tall neighbour is measured. Native
    // focus scrolling runs first, then the measurement can hide the control.
    // Keep just that keyboard destination visible until the reader moves on.
    let tab = false;
    let reveal: IntersectionObserver | undefined;
    const release = () => {
      tab = false;
      reveal?.disconnect();
      reveal = undefined;
    };
    const focused = (event: FocusEvent) => {
      read();
      const target = event.target;
      if (
        !tab ||
        !(target instanceof HTMLElement) ||
        !target.closest("[data-message-id][data-index]") ||
        typeof IntersectionObserver === "undefined"
      )
        return;
      tab = false;
      reveal = new IntersectionObserver(
        ([entry], observer) => {
          if (entry?.isIntersecting) return;
          // Apply this after the virtualizer's size correction for this frame.
          requestAnimationFrame(() => {
            if (observer !== reveal || target !== document.activeElement)
              return;
            const outer = view.getBoundingClientRect();
            const box = target.getBoundingClientRect();
            if (box.bottom <= outer.top || box.top >= outer.bottom)
              target.scrollIntoView({
                block: "center",
                inline: "nearest",
                behavior: "instant",
              });
          });
        },
        { root: view },
      );
      reveal.observe(target);
    };
    const blurred = () => {
      if (reveal) release();
      read();
    };
    const resume = () => {
      release();
      setFind(false);
    };
    const key = (event: KeyboardEvent) => {
      release();
      tab = event.key === "Tab";
      if (event.key === "Escape") resume();
      const key = keyOf(event);
      if (!(event.ctrlKey || event.metaKey) || !(key === "f" || key === "a"))
        return;
      const active = document.activeElement;
      if (
        key === "a" &&
        active !== document.body &&
        (!view.contains(active) ||
          active?.closest("input,textarea,[contenteditable=true]"))
      )
        return;
      flushSync(() => {
        // Include the pages already held but not yet reached by scrolling.
        drawTo?.(0);
        setFind(true);
      });
    };
    read();
    view.addEventListener("wheel", release, { passive: true });
    view.addEventListener("focusin", focused);
    view.addEventListener("focusout", blurred);
    document.addEventListener("selectionchange", selectionChanged);
    document.addEventListener("keydown", key, true);
    document.addEventListener("pointerdown", resume, true);
    return () => {
      release();
      view.removeEventListener("wheel", release);
      view.removeEventListener("focusin", focused);
      view.removeEventListener("focusout", blurred);
      document.removeEventListener("selectionchange", selectionChanged);
      document.removeEventListener("keydown", key, true);
      document.removeEventListener("pointerdown", resume, true);
    };
  }, [view, on, drawTo]);
  return { pins, find };
}

/*
 * An approval choice, a half-written form and a disclosure can all outlive focus.
 * Keep their React state while the card is open, then release the row when it closes
 * or the controls become a receipt. Watch only the changed rows, including before
 * crossing the window threshold. A stream of text changes no controls.
 */
const OPEN_CONTROL =
  'form, [data-approval-id], [data-slot="decision-card"] fieldset, [contenteditable=true], details[open], [aria-expanded=true]:not([aria-haspopup])';
function useOpenCards(
  list: RefObject<HTMLDivElement | null>,
  enabled: boolean,
) {
  const [held, setHeld] = useState<readonly string[]>([]);
  useLayoutEffect(() => {
    const root = list.current;
    if (!enabled || !root || typeof MutationObserver === "undefined") return;
    const active = new Set<string>();
    function update(rows: Iterable<Element>) {
      let changed = false;
      for (const row of rows) {
        const id = row.getAttribute("data-message-id");
        if (!id) continue;
        const keep = row.isConnected && !!row.querySelector(OPEN_CONTROL);
        if (active.has(id) === keep) continue;
        if (keep) active.add(id);
        else active.delete(id);
        changed = true;
      }
      if (changed) setHeld([...active]);
    }
    const observer = new MutationObserver((records) => {
      const rows = new Set<Element>();
      for (const record of records) {
        if (record.target === root) {
          for (const element of record.addedNodes)
            if (element instanceof Element) rows.add(element);
          for (const element of record.removedNodes)
            if (element instanceof Element) rows.add(element);
        } else if (record.target instanceof Element) {
          if (
            record.type === "childList" &&
            ![...record.addedNodes, ...record.removedNodes].some(
              (node) => node instanceof Element,
            )
          )
            continue;
          const row = record.target.closest("[data-message-id]");
          if (row) rows.add(row);
        }
      }
      update(rows);
    });
    observer.observe(root, {
      subtree: true,
      childList: true,
      attributeFilter: ["open", "aria-expanded"],
    });
    update(root.children);
    return () => observer.disconnect();
  }, [list, enabled]);
  return held;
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
  watchCards,
  drawTo,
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
  watchCards: boolean;
  drawTo?: (index: number) => void;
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
      if (id === null) continue;
      result.push({ row, id, index });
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
  const { pins, find } = useReading(
    viewport,
    watchCards && rows.length > PAGE_ROWS,
    drawTo,
  );
  const openCards = useOpenCards(list, watchCards);
  const { rangeExtractor: focusRange, focusProps } = useFocusBand(OVERSCAN);
  const { getItemKey, positions } = useTranscriptIndex(
    windowed ? entries : NO_ROWS,
  );
  const rangeExtractor = useCallback(
    (range: Range) => {
      if (find || target === null)
        return Array.from({ length: count }, (_, i) => i);
      // A card can remove the focused submit button before the browser sends blur.
      // Once focus is on the scroller, its old focus band no longer belongs to a row.
      const indices = new Set(
        pins.viewport ? defaultRangeExtractor(range) : focusRange(range),
      );
      // The live edge stays mounted while reading back, including the latest turn's controls.
      for (let i = Math.max(0, count - PAGE_ROWS); i < count; i++)
        indices.add(i);
      indices.add(0);
      const locate = (id?: string) => (id ? (positions.get(id) ?? -1) : -1);
      for (const id of openCards) {
        const index = locate(id);
        if (index >= 0) indices.add(index);
      }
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
    },
    [count, positions, find, target, focusRange, openCards, pins],
  );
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
    // Rows at the live edge are in flow. The scroller has already accounted for
    // their real heights at the end. Applying estimate corrections again can
    // pull the last line back below the viewport after a jump or a short reply.
    scrollToFn: (offset, options, instance) => {
      const view = instance.scrollElement;
      if (
        view &&
        options.adjustments &&
        view.dataset.following === "true" &&
        view.scrollHeight - view.clientHeight - view.scrollTop <= 1
      )
        return;
      elementScroll(offset, options, instance);
    },
    // Show in chat holds the focused message in place each frame. Waiting a
    // frame to measure a neighbour can scroll it out before it is measured,
    // then back in when its estimate replaces it, over and over.
    // For ordinary prepends, defer so WebKit needn't measure a spacer twice.
    useAnimationFrameWithResizeObserver: !pins.focus,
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
    <MessageScrollerContent
      {...content}
      {...focusProps}
      ref={toList}
      // A browser anchor on the focused control can add and remove the
      // same tall row every frame as the window changes. Let the virtualizer
      // keep this place while the keyboard has a row.
      style={
        on && pins.focus
          ? { ...content.style, overflowAnchor: "none" }
          : content.style
      }
    >
      {intro}
      {history ? history(older) : older}
      {children}
      {live}
    </MessageScrollerContent>
  );
}
