import { defaultRangeExtractor, type Range } from "@tanstack/react-virtual";
import { type FocusEvent, useCallback, useRef, useState } from "react";

/*
 * A LONG LIST DRAWS WHERE THE KEYBOARD IS, NOT ONLY WHERE THE SCROLL IS.
 *
 * A virtualized list draws the rows in sight, worked out from the scroll position. The browser moves
 * focus at once on Tab, but tells the page it scrolled only on its next frame. Pressed faster than
 * frames came (a held key, a busy machine), Tab reached the last row drawn and the next press left
 * the list for whatever came after it, or focus stayed on a row the scroll then took away.
 *
 * So the rows around the one with focus are drawn as soon as it has focus, whatever has scrolled:
 * the row itself and `band` rows each side, as React Native's VirtualizedList keeps the last
 * focused cell and a viewport above and below it, and as the WAI-ARIA feed pattern has the page load
 * its articles by which one has focus. Tab and Shift+Tab always find the next row in the page.
 *
 * Every virtualized list with anything focusable in its rows uses this (tests/virtual-focus-band
 * .test.ts holds that). Each drawn line carries its index as `data-index`, as TanStack Virtual's
 * `measureElement` asks, and is a child of the element given `focusProps`.
 */
export function useFocusBand(band: number) {
  const [focused, setFocused] = useState<number | null>(null);
  // The row last focused, for focus that goes into something it opened in a portal (a dialog, a menu).
  const last = useRef<number | null>(null);

  const rangeExtractor = useCallback(
    (range: Range) => {
      const indexes = defaultRangeExtractor(range);
      if (focused === null || focused >= range.count) return indexes;
      const drawn = new Set(indexes);
      const from = Math.max(0, focused - band);
      const to = Math.min(range.count - 1, focused + band);
      for (let index = from; index <= to; index++) drawn.add(index);
      return [...drawn].sort((a, b) => a - b);
    },
    [focused, band],
  );

  const onFocusCapture = useCallback((event: FocusEvent<HTMLElement>) => {
    const list = event.currentTarget;
    let line = event.target as Node | null;
    while (line && line.parentNode !== list) line = line.parentNode;
    if (line instanceof HTMLElement && line.dataset.index !== undefined) {
      last.current = Number(line.dataset.index);
      setFocused(last.current);
      return;
    }
    // Focus in something a row opened outside the list's own elements: that row stays drawn.
    if (!list.contains(event.target as Node)) setFocused(last.current);
  }, []);

  const onBlurCapture = useCallback((event: FocusEvent<HTMLElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null))
      setFocused(null);
  }, []);

  return { rangeExtractor, focusProps: { onFocusCapture, onBlurCapture } };
}
