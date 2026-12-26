import {
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** How many lines of a long message show while it is folded. */
export const FOLD_LINES = 8;

/**
 * How many lines more than `FOLD_LINES` a message needs before it folds. A message one line too long
 * would fold to hide that one line, and "Show more" would cost more room than it saves.
 */
export const FOLD_SLACK_LINES = 2;

/** Used when the browser gives no line height to measure with, as in a test's DOM. */
const FALLBACK_LINE_HEIGHT = 24;

/**
 * A person's message, folded to its first lines when it is long, with Show more and Show less.
 *
 * A pasted prompt of forty lines pushed the Bot's answer below the screen, and the person scrolled
 * past their own words to read it every time. Claude and ChatGPT fold a long message the same way.
 *
 * WHAT IS LONG is measured, not counted: lines are what the screen draws, so a message is long by its
 * height at the width it has, and is measured again when that width changes. The text is all there
 * while folded, only clipped (`max-h-[8lh]`, eight of its own lines), so a screen reader reads it
 * all, Copy copies it all, and the browser's find reaches it: find scrolls the clipped box to show a
 * match, and a scroll of a folded box unfolds it. The button is a real button and says, with
 * `aria-expanded`, which way it went.
 */
export function FoldedMessage({ children }: { children: ReactNode }) {
  const id = useId();
  const body = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);

  // Before paint, so a long message never shows whole for a frame and then jumps.
  useLayoutEffect(() => {
    const element = body.current;
    if (!element) return;
    const measure = () => {
      const line = Number.parseFloat(getComputedStyle(element).lineHeight);
      const lineHeight = line > 0 ? line : FALLBACK_LINE_HEIGHT;
      // The whole text's height, folded or not: clipping leaves `scrollHeight` alone.
      setLong(
        element.scrollHeight > lineHeight * (FOLD_LINES + FOLD_SLACK_LINES),
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const folded = long && !open;

  return (
    <>
      <div
        className={cn(folded && "max-h-[8lh] overflow-hidden mask-b-from-75%")}
        data-folded={folded ? "" : undefined}
        data-slot="folded-message"
        id={id}
        onScroll={(event) => {
          // The browser's find scrolled the clipped text to a match: show the whole message.
          if (!folded) return;
          event.currentTarget.scrollTop = 0;
          setOpen(true);
        }}
        ref={body}
      >
        {children}
      </div>
      {long ? (
        <Button
          aria-controls={id}
          aria-expanded={open}
          className="-ml-2"
          data-slot="folded-message-toggle"
          onClick={() => {
            setOpen(!open);
            // Folding a long message moves its button up: bring it back into view.
            if (open)
              requestAnimationFrame(() =>
                toggle.current?.scrollIntoView?.({ block: "nearest" }),
              );
          }}
          ref={toggle}
          size="xs"
          type="button"
          variant="link"
        >
          {open ? "Show less" : "Show more"}
        </Button>
      ) : null}
    </>
  );
}
