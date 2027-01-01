import { type RefObject, useLayoutEffect, useState } from "react";

/*
 * WHERE A VIRTUALIZED LIST SCROLLS, FOUND FROM ITS OWN ROWS.
 *
 * A virtualizer draws the rows its scroll element shows, so it needs that element from its first
 * layout on. Read from a ref the parent holds, it is not there yet: React sets an element's ref after
 * the layout effects of the components inside it, so a list that mounted together with its scroller
 * (a phone's Subthreads opened with its rows already read) bound to nothing, measured a 0px window
 * and drew no rows, whatever was scrolled, until something else made it draw again.
 *
 * FOUND ON STAGING (the 1.5 redesign, build 293): a phone's list showed For review and an empty
 * Subthreads, while a computer beside it listed the same five subthreads from the same read. The
 * sidebar's roster read its scroller the same way.
 *
 * So the list finds its scroller from its own element (which is set before its own layout effect),
 * holds it in state, and draws again once it has it, before the browser paints. The element that
 * owns the scroll marks itself `data-scroll-root` and is found by that, whatever its styles say at
 * that moment (a stylesheet still on its way leaves every element `overflow: visible`); an unmarked
 * list takes the nearest element that scrolls. Every virtualized list takes its scroll element this
 * way (app/tests/virtual-scroll-parent.test.ts holds that).
 */

/** What an element that owns a list's scroll carries, for the rows inside it to find it by. */
export const SCROLL_ROOT = { "data-scroll-root": "" } as const;

/**
 * The element above `ref` that its rows scroll in: the nearest marked `data-scroll-root`, else the
 * nearest that scrolls up and down, or null when nothing does.
 */
export function useScrollParent(
  ref: RefObject<HTMLElement | null>,
): HTMLElement | null {
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const above = ref.current?.parentElement ?? null;
    let node = above?.closest<HTMLElement>("[data-scroll-root]") ?? null;
    if (!node) {
      node = above;
      while (node) {
        const { overflowY } = getComputedStyle(node);
        if (overflowY === "auto" || overflowY === "scroll") break;
        node = node.parentElement;
      }
    }
    setScroller(node);
  }, [ref]);
  return scroller;
}

/**
 * How far below the top of what `scroller` scrolls `ref` starts (a virtualizer's `scrollMargin`),
 * kept as what is above it changes: a section comes or goes, a row grows, the window narrows.
 */
export function useOffsetIn(
  ref: RefObject<HTMLElement | null>,
  scroller: HTMLElement | null,
): number {
  const [offset, setOffset] = useState(0);
  useLayoutEffect(() => {
    if (!scroller) return;
    const measure = () => {
      const element = ref.current;
      if (!element) return;
      setOffset(
        Math.round(
          element.getBoundingClientRect().top -
            scroller.getBoundingClientRect().top +
            scroller.scrollTop,
        ),
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    /*
     * On the next frame: measured inside the observer's own callback, the new offset moved the rows
     * in the same frame, and WebKit raised "ResizeObserver loop completed with undelivered
     * notifications" as a page error.
     */
    let frame = 0;
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    const resized = new ResizeObserver(later);
    const watch = () => {
      resized.disconnect();
      resized.observe(scroller);
      for (const child of Array.from(scroller.children)) resized.observe(child);
    };
    watch();
    // A section that comes later is above the rows too: watched as it arrives.
    const added =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver(() => {
            watch();
            later();
          });
    added?.observe(scroller, { childList: true });
    return () => {
      cancelAnimationFrame(frame);
      resized.disconnect();
      added?.disconnect();
    };
  }, [ref, scroller]);
  return offset;
}
