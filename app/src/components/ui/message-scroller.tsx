import {
  MessageScroller as MessageScrollerPrimitive,
  useMessageScroller,
  useMessageScrollerScrollable,
  useMessageScrollerVisibility,
} from "@shadcn/react/message-scroller";
import type * as React from "react";
import { useCallback, useRef } from "react";
import { IconArrowDown } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

function MessageScrollerProvider(
  props: React.ComponentProps<typeof MessageScrollerPrimitive.Provider>,
) {
  return <MessageScrollerPrimitive.Provider {...props} />;
}

function MessageScroller({
  className,
  ...props
}: React.ComponentProps<typeof MessageScrollerPrimitive.Root>) {
  return (
    <MessageScrollerPrimitive.Root
      data-slot="message-scroller"
      className={cn(
        "group/message-scroller relative flex size-full min-h-0 flex-col overflow-hidden",
        className,
      )}
      {...props}
    />
  );
}

/**
 * THE VIEW'S BOTTOM EDGE STAYS ON WHAT IT SHOWED WHEN THE VIEW CHANGES HEIGHT.
 *
 * The view's height is what the column leaves it: a card that comes in over the composer (the
 * offer to turn on notifications, the actions allowed in a conversation, a question's drawer, the
 * star prompt), the composer growing a line, a phone's keyboard. Each takes its height off the
 * bottom of the view, and the browser keeps the top where it was, so the last lines the person was
 * reading went out of view under the card that had just come in: on a phone, the end of the Bot's
 * answer sat under "Get notified". The scroller follows the end only while it is following, so a
 * person reading even a few pixels back from the end, or a turn lifted to the top of the view, was
 * left with it covered.
 *
 * So the view moves by what it lost (or gained) at the bottom, and whatever was at its bottom edge
 * stays there, as an end-anchored chat list keeps its last message in place when the space around it
 * changes. One mechanism for every card and every change of height, rather than one for each card.
 * Read in a ResizeObserver, which runs after layout and before paint, so nothing is drawn under the
 * card for a frame first.
 *
 * A VIEW THAT GREW AND STANDS AT THE END IS LEFT THERE. When the view gets taller at the end of the
 * conversation (a notice above the box goes), the browser has already moved it up to keep the end in
 * view, since it can't scroll past the end. Moved up again by what it gained, it stood that far short
 * of the end: a long conversation opened 26 px short of its newest line in Safari, after a notice
 * went as it opened (Chrome too, in the test).
 */
function keepTheBottomEdge(viewport: HTMLDivElement): () => void {
  if (typeof ResizeObserver === "undefined") return () => {};
  let height = viewport.clientHeight;
  const observer = new ResizeObserver(() => {
    const next = viewport.clientHeight;
    const lost = height - next;
    const was = height;
    height = next;
    // Not laid out before, or hidden now: there was no bottom edge to keep.
    if (lost === 0 || was === 0 || next === 0) return;
    const atEnd =
      viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 1;
    if (lost < 0 && atEnd) return;
    viewport.scrollTop += lost;
  });
  observer.observe(viewport);
  return () => observer.disconnect();
}

function MessageScrollerViewport({
  className,
  tabIndex,
  ref,
  ...props
}: React.ComponentProps<typeof MessageScrollerPrimitive.Viewport>) {
  // The primitive is always a tab stop so the keyboard can scroll it. One with nothing to scroll,
  // like a conversation that has not started, is a stop between the To: field and the composer.
  const scrollable = useMessageScrollerScrollable();
  // Released on the call with `null`, as `MessageScrollerContent`'s is: see there.
  const release = useRef<(() => void) | null>(null);
  const viewport = useCallback(
    (element: HTMLDivElement | null) => {
      release.current?.();
      release.current = element ? keepTheBottomEdge(element) : null;
      if (typeof ref === "function") ref(element);
      else if (ref) ref.current = element;
    },
    [ref],
  );
  return (
    <MessageScrollerPrimitive.Viewport
      data-slot="message-scroller-viewport"
      tabIndex={tabIndex ?? (scrollable.start || scrollable.end ? 0 : -1)}
      className={cn(
        "size-full min-h-0 min-w-0 scroll-fade-b scrollbar-thin scrollbar-gutter-stable overflow-y-auto overscroll-contain contain-content data-autoscrolling:scrollbar-thumb-transparent data-autoscrolling:scrollbar-track-transparent",
        className,
      )}
      ref={viewport}
      {...props}
    />
  );
}

/**
 * KEEP THE ROOM THE SCROLLER MADE FOR A TURN UNTIL SOMETHING FILLS IT.
 *
 * When a person sends a message, the scroller lifts it to the top of the view and puts a spacer
 * under it, so the reply streams into empty room below the question instead of pushing the
 * conversation up. The scroller gives that room back the moment anything asks it to scroll to the
 * end: it hides the spacer and then scrolls to what is left. A view standing at the end is standing
 * in that room, so the conversation got shorter under it and the browser pulled everything down by
 * the spacer's height in one frame. The reply jumped from the top of the view to sit on the
 * composer. A touch of the trackpad after a reply was enough, because a downward wheel at the end
 * asks for the end (see `follow-intent.tsx`), and so does the scroller's own following once any
 * input has moved it off the anchored turn.
 *
 * So the content keeps the height the room gave it. Whenever the spacer is shown, the content's
 * least height is set to where the room ends; when the scroller hides the spacer, that least height
 * stays. Going to the end then lands exactly where the view already is, and nothing moves. The room
 * is only ever used up by the reply growing into it, or replaced by the room for the next turn,
 * which ends further down.
 *
 * Observed rather than computed, because the spacer is the scroller's: it writes the spacer's
 * height and `hidden` itself, and this only reads them. A mutation observer runs before the next
 * frame is painted, so the least height is in place before anything can scroll to the end.
 *
 * NO ROOM WHILE THE WHOLE CONVERSATION FITS IN THE VIEW. Room is what lets the scroller lift a turn
 * above where it sits, and in a conversation that fits there is nothing to make room for: the reply
 * already has the empty view below the question to grow into. Given the room anyway, the first
 * question was lifted under a Bot's introduction, which went half under the header, and a short
 * answer left the room standing empty below it. So when a turn is lifted while everything fits, its
 * room is held at nothing, decided once for that turn, and the scroller's lift lands where the
 * conversation already is. The scroller lifts the turn again on every resize, and without room that
 * goes only as far as the reply reaches: once the reply outgrows the view, the question rises as the
 * reply needs the space, until it is where the lift would have put it, and from there the reply is
 * followed as after any lift. A conversation already taller than the view gets its room as before.
 *
 * THE ROOM IS THE TURN'S, AND MOVES WITH IT. Held as a fixed height, it outlived what it was made
 * for: when the rows above the turn got shorter or went (a join that drew the thread again from its
 * replay while the Bot was thinking, older rows drawn again in another shape), the conversation ended
 * far above where the held height did, and a view at the end stood in empty room. The whole message
 * area went blank while the Bot worked, for as long as the rows took to come back (found in
 * dogfooding, 20 Dec 2026, on a turn that thought for minutes). So the room is held as how far it
 * reaches below its turn, and follows the turn whenever a row changes size: wherever the turn is,
 * the view at the end shows it at the top, as the lift put it. A turn that leaves the screen takes
 * its room with it, and the view at the end shows the end of the conversation. This is what the
 * browser's own scroll anchoring does for a view (www.w3.org/TR/css-scroll-anchoring-1): what the
 * reader sees stays on screen when content above it changes, never the empty space it left.
 */
function holdTheRoom(content: HTMLDivElement): () => void {
  const spacer = content.querySelector<HTMLElement>(
    ":scope > [data-message-scroller-spacer]",
  );
  if (!spacer) return () => {};
  /** The turn the room was last decided for, and whether it gets any. */
  let decided: { turn: Element | null; room: boolean } | null = null;
  /** The room held: the turn it is for, and how far it reaches below the turn's top. */
  let room: { turn: Element; below: number } | null = null;
  const topOf = (row: Element) =>
    row.getBoundingClientRect().top - content.getBoundingClientRect().top;
  const holdTo = (end: number) => {
    const least = `max(100%, ${end}px)`;
    if (content.style.minHeight !== least) content.style.minHeight = least;
  };
  /** The room put where its turn is now, or let go with a turn that has left. */
  const follow = () => {
    if (room === null) return;
    if (room.turn.parentElement !== content) {
      room = null;
      content.style.minHeight = "";
      return;
    }
    holdTo(topOf(room.turn) + room.below);
  };
  const hold = () => {
    if (spacer.hidden) {
      decided = null;
      return;
    }
    const turn = lastAnchor(content);
    if (decided === null || decided.turn !== turn) {
      decided = { turn, room: !fitsInView(content, spacer) };
    }
    if (!decided.room) {
      if (spacer.style.height !== "0px") spacer.style.height = "0px";
      return;
    }
    const end =
      spacer.getBoundingClientRect().bottom -
      content.getBoundingClientRect().top +
      (Number.parseFloat(getComputedStyle(content).paddingBottom) || 0);
    room = turn ? { turn, below: end - topOf(turn) } : null;
    holdTo(end);
  };
  const observer = new MutationObserver(hold);
  observer.observe(spacer, {
    attributes: true,
    attributeFilter: ["hidden", "style"],
  });
  const stopFollowing = followRows(content, spacer, follow);
  return () => {
    observer.disconnect();
    stopFollowing();
  };
}

/**
 * Calls `changed` after layout whenever a row of the conversation changes size, comes or goes: the
 * content's own children and the rows of a `display: contents` block among them. Not the spacer,
 * which the room is made of. Read in a ResizeObserver, after layout and before paint, so a view never
 * shows a frame of empty room first.
 */
function followRows(
  content: HTMLElement,
  spacer: HTMLElement,
  changed: () => void,
): () => void {
  if (typeof ResizeObserver === "undefined") return () => {};
  const sizes = new ResizeObserver(changed);
  const watched = new Set<Element>();
  /** The rows: the content's children, and the children of a `display: contents` block. */
  const rows = () => {
    const now = new Set<Element>();
    for (const child of content.children) {
      if (child === spacer) continue;
      now.add(child);
      if (getComputedStyle(child).display === "contents")
        for (const row of child.children) now.add(row);
    }
    return now;
  };
  const lists = new MutationObserver(() => watch());
  const watch = () => {
    const now = rows();
    for (const row of watched)
      if (!now.has(row)) {
        sizes.unobserve(row);
        watched.delete(row);
      }
    for (const row of now)
      if (!watched.has(row)) {
        sizes.observe(row);
        watched.add(row);
      }
    // Rows come and go in the content and in its `display: contents` blocks.
    lists.disconnect();
    lists.observe(content, { childList: true });
    for (const child of content.children)
      if (child !== spacer && getComputedStyle(child).display === "contents")
        lists.observe(child, { childList: true });
    // A row that went changes no size of the rows still there: the room is followed for it here.
    changed();
  };
  watch();
  return () => {
    sizes.disconnect();
    lists.disconnect();
  };
}

/**
 * A ROW THAT DRAWS NOTHING TAKES NO ROOM, WHATEVER IT IS.
 *
 * The column spaces its rows with a gap (`gap-6`), and a flex gap sits between every two boxes,
 * an empty one too: a row whose card drew nothing (a finished job's link, a note with nothing to
 * say, an event nobody registered, a renderer that drew an empty fragment) left a blank gap of two
 * of the column's gaps where one belongs. A rule that recognised one shape of empty row (its one
 * wrapper, empty) missed every other shape: a row set in under a Bot's face, a card's wrapper around
 * nothing. So the column measures: a row whose box has no height is drawn nothing, and it gives back
 * the one gap it would add (a negative start margin of the column's own gap), so the rows around it
 * sit exactly as they would without it. It stays in the page, still measured, so the moment it draws
 * something it takes its place again. Read in a ResizeObserver, after layout and before paint, so no
 * frame shows the gap. As a virtual list measures its rows rather than trusting what it was given
 * (react-virtuoso, TanStack Virtual), the size decides, never the row's kind.
 */
export function collapseEmptyRows(content: HTMLElement): () => void {
  if (typeof ResizeObserver === "undefined") return () => {};
  const mark = (row: HTMLElement, height: number) => {
    const empty = height === 0 && getComputedStyle(row).display !== "none";
    if (!empty) {
      if (row.hasAttribute("data-drew-nothing")) {
        row.removeAttribute("data-drew-nothing");
        row.style.marginBlockStart = "";
      }
      return;
    }
    const gap = Number.parseFloat(getComputedStyle(content).rowGap) || 0;
    row.setAttribute("data-drew-nothing", "");
    row.style.marginBlockStart = gap > 0 ? `${-gap}px` : "";
  };
  const sizes = new ResizeObserver((entries) => {
    for (const entry of entries) {
      if (!(entry.target instanceof HTMLElement)) continue;
      const height =
        entry.borderBoxSize?.[0]?.blockSize ??
        entry.target.getBoundingClientRect().height;
      mark(entry.target, height);
    }
  });
  const watched = new Set<Element>();
  const watch = () => {
    const now = new Set<Element>();
    for (const child of content.children)
      if (
        child instanceof HTMLElement &&
        !child.hasAttribute("data-message-scroller-spacer")
      )
        now.add(child);
    for (const row of watched)
      if (!now.has(row)) {
        sizes.unobserve(row);
        watched.delete(row);
      }
    for (const row of now)
      if (!watched.has(row)) {
        sizes.observe(row);
        watched.add(row);
      }
  };
  const rows = new MutationObserver(watch);
  rows.observe(content, { childList: true });
  watch();
  return () => {
    sizes.disconnect();
    rows.disconnect();
  };
}

/** The newest row a turn can be lifted to: the scroller lifts the newest one it finds. */
function lastAnchor(content: HTMLElement): Element | null {
  const anchors = content.querySelectorAll(
    ':scope > [data-scroll-anchor="true"]',
  );
  return anchors[anchors.length - 1] ?? null;
}

/**
 * Whether the whole conversation, without the room the scroller makes for a turn, is in view: for
 * something drawn beside it that only helps once it runs past the view. False while the view has
 * no height to measure by (not laid out yet), so nothing is taken away on a guess.
 */
export function conversationFitsInView(content: HTMLElement): boolean {
  const viewport = content.parentElement;
  if (!viewport || viewport.clientHeight === 0) return false;
  const spacer = content.querySelector<HTMLElement>(
    ":scope > [data-message-scroller-spacer]",
  );
  return fitsInView(content, spacer);
}

/** Whether everything in the conversation, without any room, is within the height of the view. */
function fitsInView(content: HTMLElement, spacer: HTMLElement | null): boolean {
  const viewport = content.parentElement;
  if (!viewport) return false;
  const top = content.getBoundingClientRect().top;
  let bottom = 0;
  for (const child of content.children) {
    if (child === spacer) continue;
    // A `display: contents` block has no box of its own; its children are the rows.
    const boxes =
      getComputedStyle(child).display === "contents" ? child.children : [child];
    for (const box of boxes)
      bottom = Math.max(bottom, box.getBoundingClientRect().bottom - top);
  }
  const end =
    bottom + (Number.parseFloat(getComputedStyle(content).paddingBottom) || 0);
  return end <= viewport.clientHeight + 0.5;
}

function MessageScrollerContent({
  className,
  ref,
  ...props
}: React.ComponentProps<typeof MessageScrollerPrimitive.Content>) {
  /*
   * Released on the call with `null`, not by returning a cleanup: the primitive forwards this ref
   * through its own callback, which drops whatever a ref callback returns.
   */
  const release = useRef<(() => void) | null>(null);
  const content = useCallback(
    (element: HTMLDivElement | null) => {
      release.current?.();
      if (element) {
        const letGo = holdTheRoom(element);
        const stopCollapsing = collapseEmptyRows(element);
        release.current = () => {
          letGo();
          stopCollapsing();
        };
      } else release.current = null;
      if (typeof ref === "function") ref(element);
      else if (ref) ref.current = element;
    },
    [ref],
  );
  return (
    <MessageScrollerPrimitive.Content
      data-slot="message-scroller-content"
      className={cn("flex h-max min-h-full flex-col gap-6", className)}
      ref={content}
      {...props}
    />
  );
}

function MessageScrollerItem({
  className,
  scrollAnchor = false,
  ...props
}: React.ComponentProps<typeof MessageScrollerPrimitive.Item>) {
  return (
    <MessageScrollerPrimitive.Item
      data-slot="message-scroller-item"
      scrollAnchor={scrollAnchor}
      className={cn(
        // Do not use `content-visibility: auto`: short transcripts can reserve item height without
        // painting the message until a scroll/resize forces it.
        "min-w-0 shrink-0",
        className,
      )}
      {...props}
    />
  );
}

function MessageScrollerButton({
  direction = "end",
  className,
  children,
  render,
  variant = "secondary",
  size = "icon-sm",
  ...props
}: React.ComponentProps<typeof MessageScrollerPrimitive.Button> &
  Pick<React.ComponentProps<typeof Button>, "variant" | "size">) {
  return (
    <MessageScrollerPrimitive.Button
      data-slot="message-scroller-button"
      data-direction={direction}
      data-variant={variant}
      data-size={size}
      direction={direction}
      className={cn(
        "absolute inset-s-1/2 -translate-x-1/2 border-border bg-background text-foreground transition-[translate,scale,opacity] duration-200 hover:bg-muted hover:text-foreground data-[active=false]:pointer-events-none data-[active=false]:scale-95 data-[active=false]:opacity-0 data-[active=false]:ease-[cubic-bezier(0.23,1,0.32,1)] data-[active=true]:translate-y-0 data-[active=true]:scale-100 data-[active=true]:opacity-100 data-[active=true]:ease-[cubic-bezier(0.23,1,0.32,1)] data-[direction=end]:bottom-4 data-[direction=end]:data-[active=false]:translate-y-full data-[direction=start]:top-4 data-[direction=start]:data-[active=false]:-translate-y-full rtl:translate-x-1/2 data-[direction=start]:[&_svg]:rotate-180",
        className,
      )}
      render={render ?? <Button variant={variant} size={size} />}
      {...props}
    >
      {children ?? (
        <>
          <IconArrowDown />
          <span className="sr-only">
            {direction === "end" ? "Scroll to end" : "Scroll to start"}
          </span>
        </>
      )}
    </MessageScrollerPrimitive.Button>
  );
}

export {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller,
  useMessageScrollerScrollable,
  useMessageScrollerVisibility,
};
