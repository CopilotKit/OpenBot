import { type RefObject, useLayoutEffect } from "react";

/*
 * THE TRANSCRIPT RUNS ON UNDER THE GLASS, and its last message still clears it.
 *
 * In a conversation the messages scroll on behind the message box, so the glass has something to
 * blur. The overlap is the stack's own layout height plus 8px (`--composer-height`, written here; the
 * rest is message-box.css): the transcript reaches that far under the box, and ends in room of the
 * same height (its content's end padding, chat-transcript.tsx, which the scroller measures), so at the
 * end the newest message sits above the glass, fully readable.
 *
 * Its LAYOUT height (`offsetHeight`), never a measured box: an animation's transform scales the box
 * and not the room it takes.
 *
 * THE READING POSITION, when the stack changes height (a line more, a file, a question): a person
 * following the end stays at the end, at the new end; anyone reading further back keeps the message
 * they were reading where it was. Read before the new height is applied, as the person left it.
 *
 * NO OVERLAP WHILE ANYTHING ELSE IS ABOVE THE BOX in its column: a notice, a card, a refused file.
 * Those sit on clear backing, as the box does without glass (`data-underlap="off"`).
 */
export function useUnderlap(
  stackRef: RefObject<HTMLElement | null>,
  enabled: boolean,
) {
  useLayoutEffect(() => {
    const stack = stackRef.current;
    if (!enabled || !stack || typeof ResizeObserver === "undefined") return;
    const conversation = stack.closest<HTMLElement>("[data-slot=conversation]");
    const column = stack.closest<HTMLElement>("[data-slot=composer-column]");
    if (!conversation || !column) return;
    const viewport = () =>
      conversation.querySelector<HTMLElement>(
        "[data-slot=message-scroller-viewport]",
      );

    const sync = () => {
      const height = `${stack.offsetHeight}px`;
      const top =
        stack.getBoundingClientRect().top -
        column.getBoundingClientRect().top -
        (Number.parseFloat(getComputedStyle(column).paddingTop) || 0);
      // Anything drawn above the box in its column (it starts lower than the column's own top).
      const mode = top > 1 ? "off" : "on";
      const changed =
        conversation.style.getPropertyValue("--composer-height") !== height ||
        conversation.dataset.underlap !== mode;
      if (!changed) return;
      const scroller = viewport();
      const following =
        scroller !== null &&
        scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 1;
      conversation.style.setProperty("--composer-height", height);
      conversation.dataset.underlap = mode;
      // On the transcript itself, never the window: WebKit can flash composited layers when the
      // window scrolls in the same task as a layout change (WebKit bug 310087).
      if (scroller && following) scroller.scrollTop = scroller.scrollHeight;
    };

    sync();
    const sizes = new ResizeObserver(sync);
    sizes.observe(stack);
    sizes.observe(column);
    return () => {
      sizes.disconnect();
      conversation.style.removeProperty("--composer-height");
      delete conversation.dataset.underlap;
    };
  }, [stackRef, enabled]);
}
