import { PHONE } from "@openbot/tokens/redesign";
import {
  type FocusEvent,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { typesWithKeyboard } from "@/lib/visible-screen";

/**
 * ON A PHONE, THE CONVERSATION'S HEADER STEPS ASIDE WHILE THE PERSON READS.
 *
 * Scrolling down through a conversation slides the header up out of the way; scrolling back up brings
 * it back. Only the person's own scrolling counts: a reply arriving, the list growing or the app
 * scrolling to the end never hides it. It always shows near the top (under 48px) and near the end
 * (within 15px), while typing, when anything in the header has the focus, when the message box takes
 * the focus, when a message is sent, and when the window changes size. It never hides while one of
 * its buttons shows keyboard focus.
 *
 * The prototype's rules (reading.scroll, reading.engage): a wheel or a touch move opens a 720ms
 * window in which scrolling counts as the person's; 12px of travel in one direction decides.
 *
 * The conversation spreads `layerProps` on the element that holds the header and the transcript, and
 * `headerProps` on the header; phone-states.css draws the rest. The scroller (the ref passed in) also
 * carries `data-phone-transcript`, so it runs on under the header, and the first element in it
 * `data-phone-transcript-content`, so the first message starts below the header.
 */

/** Scrolled less than this from the top, the header shows (px). */
export const READING_TOP = 48;
/** Closer than this to the end, the header shows (px). */
export const READING_END = 15;
/** Travel in one direction that hides or shows the header (px). */
export const READING_TRAVEL = 12;
/** After a wheel or touch move, scrolling counts as the person's for this long (ms). */
export const READING_WINDOW_MS = 720;

export type ReadingHeaderOptions = {
  /** False where the header must stay: Home, a call, a panel over the conversation. */
  enabled?: boolean;
};

export type ReadingHeader = {
  /** Whether the header is out of the way now. */
  reading: boolean;
  /** Show the header now. */
  show: () => void;
  /** For the element that holds the header and the transcript. */
  layerProps: {
    "data-phone-reading-layer": "";
    "data-reading"?: "";
    /** React's focus bubbles: any text field in the layer taking the focus shows the header. */
    onFocus: (event: FocusEvent<HTMLElement>) => void;
    onSubmitCapture: () => void;
  };
  /** For the header itself. */
  headerProps: {
    "data-phone-header": "";
    onFocus: () => void;
    /** The header element, to know whether one of its buttons shows keyboard focus. */
    ref: (element: HTMLElement | null) => void;
  };
};

/**
 * Whether a scroll step hides (true), shows (false) or leaves (null) the header, given the scroller's
 * position and the travel so far in the current direction. Pure: the rules, held by a test.
 */
export function readingStep(input: {
  top: number;
  scrollHeight: number;
  clientHeight: number;
  /** Travel so far in this direction, including this step (px). */
  travel: number;
  /** +1 scrolling down, -1 up. */
  direction: number;
  /** A header button shows keyboard focus. */
  headerFocused: boolean;
}): boolean | null {
  const { top, scrollHeight, clientHeight, travel, direction } = input;
  if (top < READING_TOP || scrollHeight - top - clientHeight < READING_END)
    return false;
  if (travel < READING_TRAVEL) return null;
  return direction > 0 && !input.headerFocused;
}

export function useReadingHeader(
  scrollerRef: RefObject<HTMLElement | null>,
  options: ReadingHeaderOptions = {},
): ReadingHeader {
  const enabled = options.enabled ?? true;
  const [reading, setReading] = useState(false);
  const header = useRef<HTMLElement | null>(null);
  const state = useRef({ last: 0, direction: 0, travel: 0, until: 0 });

  const show = useCallback(() => {
    const scroller = scrollerRef.current;
    state.current = {
      last: scroller?.scrollTop ?? 0,
      direction: 0,
      travel: 0,
      until: 0,
    };
    setReading(false);
  }, [scrollerRef]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const win = scroller.ownerDocument.defaultView ?? window;
    const phone = win.matchMedia(PHONE);
    const typing = () =>
      win.document.documentElement.hasAttribute("data-typing");
    const engage = () => {
      const now = win.performance.now();
      if (now > state.current.until) state.current.last = scroller.scrollTop;
      state.current.until = now + READING_WINDOW_MS;
    };
    const onScroll = () => {
      const s = state.current;
      const top = scroller.scrollTop;
      const delta = top - s.last;
      s.last = top;
      if (!enabled || !phone.matches || typing()) {
        show();
        return;
      }
      if (
        top < READING_TOP ||
        scroller.scrollHeight - top - scroller.clientHeight < READING_END
      ) {
        show();
        return;
      }
      if (win.performance.now() > s.until || !delta) return;
      const direction = Math.sign(delta);
      if (direction !== s.direction) {
        s.travel = 0;
        s.direction = direction;
      }
      s.travel += Math.abs(delta);
      const next = readingStep({
        top,
        scrollHeight: scroller.scrollHeight,
        clientHeight: scroller.clientHeight,
        travel: s.travel,
        direction,
        headerFocused: !!header.current?.querySelector("button:focus-visible"),
      });
      if (next === null) return;
      s.travel = 0;
      setReading(next);
    };
    scroller.addEventListener("wheel", engage, { passive: true });
    scroller.addEventListener("touchmove", engage, { passive: true });
    scroller.addEventListener("scroll", onScroll, { passive: true });
    win.addEventListener("resize", show, { passive: true });
    return () => {
      scroller.removeEventListener("wheel", engage);
      scroller.removeEventListener("touchmove", engage);
      scroller.removeEventListener("scroll", onScroll);
      win.removeEventListener("resize", show);
    };
  }, [scrollerRef, enabled, show]);

  useEffect(() => {
    if (!enabled) setReading(false);
  }, [enabled]);

  const onHeaderFocus = useCallback(() => show(), [show]);
  const headerRef = useCallback((element: HTMLElement | null) => {
    header.current = element;
  }, []);
  // Anywhere in the layer (the message box sits outside the transcript's own parent on some
  // screens), a text field taking the focus, or a message sent, brings the header back.
  const onLayerFocus = useCallback(
    (event: FocusEvent<HTMLElement>) => {
      if (typesWithKeyboard(event.target)) show();
    },
    [show],
  );
  const onLayerSubmit = useCallback(() => show(), [show]);
  const layer = {
    "data-phone-reading-layer": "",
    onFocus: onLayerFocus,
    onSubmitCapture: onLayerSubmit,
  } as const;
  return {
    reading,
    show,
    layerProps: reading ? { ...layer, "data-reading": "" } : layer,
    headerProps: {
      "data-phone-header": "",
      onFocus: onHeaderFocus,
      ref: headerRef,
    },
  };
}
