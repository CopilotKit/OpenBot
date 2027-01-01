import {
  createContext,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { IconChevronDown, IconChevronUp } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * A CARD A BOT DRAWS FITS THE CHAT IT IS DRAWN IN.
 *
 * Reported on 2026-12-11: "components are too large and most of the time out of the viewport". The
 * Chief of Staff's morning brief stood taller than its Chat tab, so the conversation opened on the
 * card's last rows with its top, and the line the Bot said it with, out of view. Nothing held a card
 * to the room it is shown in: every card grew with what it was given (a table of 100 rows, a
 * checklist of 30, a brief of a dozen things), whether the conversation had the whole window or a
 * tab under a page's header, a narrow window or the column beside an open panel.
 *
 * Done as the leaders do it (cited in the pull request that added this): an inline card in ChatGPT
 * grows only "up to the height of the mobile display area", never scrolls inside itself, and
 * discloses more with "Show more" (OpenAI's Apps SDK UI guidelines); Microsoft's guidance for
 * Copilot's cards leads with what matters and lets people "uncover more as needed", with "truncated
 * text with Show more/Show less options or collapsible sections"; Claude moves what is long into a
 * window beside the chat, and Claude Code folds a long result to its first lines.
 *
 * So the part of a card that grows is cut to a share of the conversation's visible height (`SHARE`
 * of it, never less than `FLOOR_PX`), faded at its foot, with Show all under it to read the rest in
 * place and Show less to fold it again. The card's head (its title and badge) and its foot (the
 * button that sends an answer, Open Tasks) stay outside the fold, so what the card is and what it
 * asks are always in view. Not a scrolling box: a second scrollbar inside the conversation's own is
 * what every leader says not to draw, and it is what OpenBot's own long step results stopped doing
 * (`StepOutput`).
 *
 * The visible height is the conversation's, read from the nearest ancestor that scrolls (the
 * transcript's viewport, wherever it sits: a whole page, the Chief of Staff's Chat tab, beside an
 * open panel), and followed as it changes size. Where nothing scrolls, the window's.
 *
 * Keyboard and screen readers lose nothing: what is folded is still in the page, a control focused
 * below the fold opens it, and the button says whether it is open (`aria-expanded`).
 */

/** The share of the conversation's visible height a card's folded part may take. */
export const SHARE = 0.6;
/**
 * Never folded shorter than this, so a short window still shows a card's first rows. Low on
 * purpose: a long question at a phone's width stands five lines tall over its answers, and a higher
 * floor held a choice card past what the chat shows (419px in 410px, found by the size guard).
 */
export const FLOOR_PX = 96;
/**
 * How far a fold that gives way (`gives`, a decision card's body) folds when the card's other parts
 * need the room: about two lines. A decision card's answers are always shown, so in a short chat
 * the body is what makes room for them; held at `FLOOR_PX`, an approval with a five-line title stood
 * 460px tall in a 410px chat (found by cards-fit-the-chat).
 */
export const GIVES_FLOOR_PX = 40;

/** The nearest ancestor that scrolls up and down: the conversation's viewport. */
function scrollerOf(element: HTMLElement): HTMLElement | null {
  for (let at = element.parentElement; at; at = at.parentElement) {
    const { overflowY } = getComputedStyle(at);
    if (overflowY === "auto" || overflowY === "scroll") return at;
  }
  return null;
}

/**
 * A ResizeObserver whose callback runs in the next frame, once per frame however many sizes changed.
 *
 * What it does resizes what it watches (a fold that opens or shuts, a card that grows), and doing
 * that inside the observer's own callback is what the browser reports as "ResizeObserver loop
 * completed with undelivered notifications", a page error (as `shareOnPhone` in the model picker
 * says). The first measure runs in the commit, before the first paint, so nothing is drawn unfolded.
 */
function nextFrameObserver(run: () => void): {
  observer: ResizeObserver | null;
  stop: () => void;
} {
  if (typeof ResizeObserver === "undefined")
    return { observer: null, stop: () => {} };
  let frame: number | null = null;
  const observer = new ResizeObserver(() => {
    if (frame !== null) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      run();
    });
  });
  return {
    observer,
    stop: () => {
      observer.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
    },
  };
}

/**
 * How tall the conversation around `ref` shows, in pixels: its viewport's height, or the window's
 * where nothing scrolls. Null until it has been read, which is before the first paint.
 */
export function useVisibleChatHeight(
  ref: RefObject<HTMLElement | null>,
): number | null {
  const [height, setHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    /*
     * The scroller is found again at every read, not once: a card drawn before the page's styles
     * arrive (a stylesheet still loading) finds no scroller yet, and one moved into another column
     * finds another. Read when the window or the scroller resizes, and when the card itself does,
     * which is what a stylesheet landing does to it.
     */
    let watched: HTMLElement | null = null;
    const { observer, stop } = nextFrameObserver(() => read());
    const read = () => {
      const scroller = scrollerOf(element);
      if (scroller !== watched) {
        if (watched) observer?.unobserve(watched);
        if (scroller) observer?.observe(scroller);
        watched = scroller;
      }
      setHeight(scroller ? scroller.clientHeight : window.innerHeight);
    };
    observer?.observe(element);
    read();
    window.addEventListener("resize", read);
    return () => {
      window.removeEventListener("resize", read);
      stop();
    };
  }, [ref]);
  return height;
}

/** How much shorter than its fold a folded card must get before it unfolds by itself. */
const STAY_FOLDED_PX = 48;

/** Room kept around a card: its own margins, and a line of the conversation above or below it. */
const AROUND_PX = 24;

/**
 * How tall a card's folded part may be, for a conversation showing `visible` pixels, in a card
 * whose other parts (its title, the button that sends) stand `rest` pixels: `SHARE` of what shows,
 * and never so much that the card as a whole stands taller than the chat.
 */
export function foldLimit(
  visible: number,
  rest = 0,
  share = SHARE,
  floor = FLOOR_PX,
): number {
  return Math.max(
    floor,
    Math.min(Math.round(visible * share), visible - rest - AROUND_PX),
  );
}

/**
 * Opens the fold a control sits in: a control that discloses more in place (Review 26 changes)
 * shows all of it with one press, not a second Show all under what it opened. Does nothing outside
 * a fold.
 */
const UnfoldContext = createContext<() => void>(() => {});

/** The function that opens the fold around the caller (see `UnfoldContext`). */
export function useUnfold(): () => void {
  return useContext(UnfoldContext);
}

/**
 * How tall the card's other parts stand, for the fold `element`: the card less this fold, and less
 * what a fold that gives way (`gives`) could still shed down to its floor (`GIVES_FLOOR_PX`). So
 * the choices of a decision card are measured against a body already folded as far as it goes, and
 * are never folded to make room for a body that could be folded instead.
 */
function restOf(card: HTMLElement, element: HTMLElement, gives: boolean) {
  let rest = card.offsetHeight - element.offsetHeight;
  if (!gives)
    for (const other of card.querySelectorAll<HTMLElement>(
      "[data-chat-fold-gives]",
    ))
      if (other !== element && other.closest("[data-chat-card]") === card)
        rest -= Math.max(0, other.offsetHeight - GIVES_FLOOR_PX);
  return Math.max(0, rest);
}

/** Marks the card a fold is part of, so the fold leaves room for the card's other parts. */
export const CHAT_CARD = { "data-chat-card": "" } as const;

/**
 * The part of a card that grows, folded to fit the conversation it is drawn in (see above).
 *
 * `className` is the folded box's own; `controlsClassName` places the Show all row, which is drawn
 * only when there is more than fits. `fade` is the colour the foot fades into: the card's surface.
 *
 * A card with two folds says which one gives way: `gives` on the part that folds first (a decision
 * card's body), whose height the card's other folds don't count past its floor, and `share` on a
 * part that may take all the room the card leaves it (a decision card's choices, folded only when
 * they are too many to fit the chat on their own).
 */
export function ChatFold({
  children,
  className,
  controlsClassName,
  fade = "from-card",
  gives = false,
  share = SHARE,
}: {
  children: ReactNode;
  className?: string;
  controlsClassName?: string;
  fade?: string;
  gives?: boolean;
  share?: number;
}) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const visible = useVisibleChatHeight(box);
  // The card's other parts, beside this fold: its title, the button that sends.
  const [rest, setRest] = useState(0);
  const limit =
    visible === null
      ? null
      : foldLimit(visible, rest, share, gives ? GIVES_FLOOR_PX : FLOOR_PX);
  const [open, setOpen] = useState(false);
  const unfold = useCallback(() => setOpen(true), []);
  const [long, setLong] = useState(false);
  // Show less moves the card's top into view when folding it would leave the reader below it.
  const [refold, setRefold] = useState(false);

  const measure = useCallback(() => {
    const inner = content.current;
    const element = box.current;
    if (!inner || !element || limit === null) return;
    /*
     * Folded once, a card unfolds only when it is clearly short enough again. A conversation whose
     * scrollbar comes and goes with the card's height (one with no `scrollbar-gutter`) changes the
     * card's width as it folds, its words wrap again, and a card on the edge would fold and unfold
     * every frame.
     */
    const height = inner.offsetHeight;
    setLong((was) =>
      was ? height > limit - STAY_FOLDED_PX : height > limit + 1,
    );
    const card = element.closest("[data-chat-card]");
    if (card instanceof HTMLElement) setRest(restOf(card, element, gives));
  }, [limit, gives]);
  // After every render (what the card was given decides it), and whenever its content or its card
  // resizes: a card still being written grows, and pictures and fonts arrive late.
  useLayoutEffect(measure);
  useLayoutEffect(() => {
    const inner = content.current;
    const { observer, stop } = nextFrameObserver(measure);
    if (!inner || !observer) return stop;
    observer.observe(inner);
    const card = box.current?.closest("[data-chat-card]");
    if (card) observer.observe(card);
    return stop;
  }, [measure]);

  useEffect(() => {
    if (!refold) return;
    setRefold(false);
    const element = box.current;
    if (!element) return;
    const scroller = scrollerOf(element);
    const top = scroller ? scroller.getBoundingClientRect().top : 0;
    if (element.getBoundingClientRect().top < top)
      element.scrollIntoView({ block: "start" });
  }, [refold]);

  const folded = long && !open && limit !== null;
  return (
    <>
      <div
        className={cn("relative", folded && "overflow-hidden", className)}
        data-chat-fold-gives={gives ? "" : undefined}
        data-folded={folded ? "" : undefined}
        data-slot="chat-fold"
        // Named only for the button that opens it, so a card that fits draws the same every time.
        id={long ? id : undefined}
        // A control reached by Tab below the fold opens it, so the keyboard never lands out of sight.
        onFocusCapture={(event) => {
          const element = box.current;
          if (!folded || !element) return;
          const bottom = element.getBoundingClientRect().bottom;
          if (event.target.getBoundingClientRect().bottom > bottom)
            setOpen(true);
        }}
        ref={box}
        style={folded ? { maxHeight: limit } : undefined}
      >
        <div ref={content}>
          <UnfoldContext.Provider value={unfold}>
            {children}
          </UnfoldContext.Provider>
        </div>
        {folded ? (
          <div
            aria-hidden
            className={cn(
              "pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t to-transparent",
              fade,
            )}
          />
        ) : null}
      </div>
      {long ? (
        <div className={controlsClassName}>
          <Button
            aria-controls={id}
            aria-expanded={open}
            className="-ml-2.5 text-muted-foreground aria-expanded:bg-transparent aria-expanded:text-muted-foreground aria-expanded:hover:bg-muted aria-expanded:hover:text-foreground"
            data-slot="chat-fold-toggle"
            onClick={() => {
              if (open) setRefold(true);
              setOpen(!open);
            }}
            size="sm"
            variant="ghost"
          >
            {open ? "Show less" : "Show all"}
            {open ? (
              <IconChevronUp aria-hidden data-icon="inline-end" />
            ) : (
              <IconChevronDown aria-hidden data-icon="inline-end" />
            )}
          </Button>
        </div>
      ) : null}
    </>
  );
}
