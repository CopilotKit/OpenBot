import { useEffect, useState } from "react";

/**
 * The width of Home's controls row at and under which the model and approvals leave it, as the
 * design's box does (`@container (max-width:588px)` on its composer stack, 10px in on each side with a
 * 1px edge: 566px of row). The same width as message-box.css's rule that moves them.
 */
export const NARROW_HOME_ROW = 566;

/**
 * Whether Home's box is narrow: its controls row (`composer-bar`, inside `box`) is no wider than
 * {@link NARROW_HOME_ROW}. Then the model and approvals are reached from the message options (+), as
 * in the design, whose narrow box moves "options that no longer fit" into that menu.
 */
export function useNarrowHomeBox(
  box: React.RefObject<HTMLElement | null>,
  on: boolean,
): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const area = box.current;
    if (!on || !area || typeof ResizeObserver === "undefined") {
      setNarrow(false);
      return;
    }
    // The row is looked for at each measure: the box is drawn again when a failed send comes back.
    const measure = () => {
      const row = area.querySelector<HTMLElement>("[data-slot='composer-bar']");
      setNarrow(
        row !== null && row.getBoundingClientRect().width <= NARROW_HOME_ROW,
      );
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(area);
    return () => watch.disconnect();
  }, [box, on]);
  return narrow;
}
