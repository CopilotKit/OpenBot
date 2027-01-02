import { useReducedMotion } from "motion/react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useMessageScroller } from "@/components/ui/message-scroller";

/**
 * Whether the transcript follows a streaming reply, decided from what the person does.
 *
 * The scroller on its own follows whenever the view is at the end, and a layout change that leaves
 * the view at the end looks the same to it as somebody scrolling there. So the decision is made
 * here, from input events only: moving up the page (wheel, keys, a touch drag, a scrollbar drag)
 * stops following at once, selecting text in the transcript pauses it, and it picks up again when
 * the person comes back down near the end, presses the button, clears their selection or sends.
 * A scroll with no input behind it (content growing, shrinking, the scroller's own moves) is never
 * the person, and changes nothing.
 */

/** How close to the end, in pixels, scrolling back down picks following up again. */
export const RESUME_PX = 80;

export type FollowState = {
  following: boolean;
  pausedBy: "scroll" | "selection" | null;
};

export const FOLLOWING: FollowState = { following: true, pausedBy: null };

export type FollowEvent =
  | { type: "wheel"; deltaY: number }
  | { type: "key"; key: string; shiftKey: boolean }
  /* Positive: the finger moved down the screen, which scrolls the page up. */
  | { type: "touch"; fingerDeltaY: number }
  | {
      type: "scroll";
      top: number;
      previousTop: number;
      fromEnd: number;
      pointerDown: boolean;
      /*
       * The scroller held the view at the end before this scroll and let go of it in it (see
       * `holdsEnd`). Absent where nobody looked, which reads as holding on.
       */
      letGoOfEnd?: boolean;
      /*
       * Something brought a part of the conversation into view: nothing in it was drawn again, and
       * nothing in it was pressed, just before this scroll (see `QUIET_MS`), so the browser had no
       * layout to correct and no pressed control to show. Absent where nobody looked, which reads
       * as a correction.
       */
      shown?: boolean;
    }
  | { type: "selection"; active: boolean }
  | { type: "button" }
  /*
   * A wheel, key or touch moving down the page. The scroller stops following the bottom on any
   * input; at the end, where nothing scrolls, only a scroll to the end puts it back.
   */
  | { type: "down"; atEnd: boolean }
  /* A mark on the rail: they went to a turn of their choosing, so stay with what they chose. */
  | { type: "jump" }
  | { type: "send" }
  /* A message parked under the conversation: they are looking at the end, so go there. */
  | { type: "queued" }
  /*
   * The conversation opened on a row off the end (`opening-place.ts`) and, with nobody having moved,
   * opens at the end after all: the answer it was for turned out not to need it.
   */
  | { type: "opened-at-end" };

export type FollowStep = {
  state: FollowState;
  scrollToEnd: ScrollBehavior | null;
};

const PAUSED_BY_SCROLL: FollowState = { following: false, pausedBy: "scroll" };
const PAUSED_BY_SELECTION: FollowState = {
  following: false,
  pausedBy: "selection",
};

const UP_KEYS = new Set(["ArrowUp", "PageUp", "Home"]);
const DOWN_KEYS = new Set(["ArrowDown", "PageDown", "End"]);

/** Within this many pixels of the end, a downward input has nothing left to scroll. */
const END_PX = 8;

/**
 * How long the conversation must have been still for a scroll with no input behind it to be
 * something showing a part of it, rather than the browser fitting the view to it. The browser pulls
 * the view up in the frame that lays shorter rows out, and brings a pressed control into view as
 * it is pressed, so the change or the press comes a frame or so before the scroll; a second allows
 * for a page under load. A screen reader, find in page or a tool moves the view while nothing
 * changes and before anything is pressed.
 */
export const QUIET_MS = 1_000;

function movesUp(event: FollowEvent): boolean {
  switch (event.type) {
    case "wheel":
      return event.deltaY < 0;
    case "key":
      return UP_KEYS.has(event.key) || (event.key === " " && event.shiftKey);
    case "touch":
      return event.fingerDeltaY > 0;
    case "jump":
      return true;
    case "scroll":
      // Only a scroll the person is dragging: the scrollbar, with a pointer held down on it.
      return event.pointerDown && event.top < event.previousTop;
    default:
      return false;
  }
}

export function nextFollow(state: FollowState, event: FollowEvent): FollowStep {
  const same = { state, scrollToEnd: null };

  if (movesUp(event)) {
    return state.pausedBy === "scroll"
      ? same
      : { state: PAUSED_BY_SCROLL, scrollToEnd: null };
  }

  switch (event.type) {
    case "scroll":
      /*
       * A layout correction the scroller took for the person. When the conversation is laid out
       * shorter for a moment (its rows drawn again as a replay lands) the browser pulls the view up
       * to fit, with no input at all, and the scroller reads a view that went up as somebody
       * scrolling up, stops holding the end and stays where it is as the rows come back below. The
       * conversation then rests partway up its history with the scroll-to-end button showing. Only
       * input stops following here, so the end is asked for again.
       */
      if (
        state.following &&
        event.letGoOfEnd === true &&
        event.top < event.previousTop
      ) {
        /*
         * BUT NOT A MOVE WITH NOTHING TO CORRECT. With the conversation unchanged, the browser had
         * no layout to fit: something brought a part of it into view on purpose (a screen reader
         * moving to it, find in page, a tool clicking an element, which scrolls it into view
         * first). Sent back to the end, it moved out from under the click aimed at it. Found in the
         * parity runs on staging (PX-08, PX-28): a click on "Allow once" landed one row lower, on
         * "Allow for this conversation", because the view went back down by that row between the
         * aim and the click. Such a move is taken as the person's, as a wheel up is.
         */
        if (event.shown === true)
          return { state: PAUSED_BY_SCROLL, scrollToEnd: null };
        return { state, scrollToEnd: "auto" };
      }
      return state.pausedBy === "scroll" &&
        event.top > event.previousTop &&
        event.fromEnd <= RESUME_PX
        ? { state: FOLLOWING, scrollToEnd: "auto" }
        : same;
    case "selection":
      if (event.active && state.following) {
        return { state: PAUSED_BY_SELECTION, scrollToEnd: null };
      }
      if (!event.active && state.pausedBy === "selection") {
        return { state: FOLLOWING, scrollToEnd: "auto" };
      }
      return same;
    case "down":
      return state.following && event.atEnd
        ? { state, scrollToEnd: "auto" }
        : same;
    case "button":
      return { state: FOLLOWING, scrollToEnd: "smooth" };
    case "send":
      return { state: FOLLOWING, scrollToEnd: null };
    case "queued":
    case "opened-at-end":
      return { state: FOLLOWING, scrollToEnd: "auto" };
    default:
      return same;
  }
}

function isEditable(target: EventTarget): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.tagName === "SELECT")
  );
}

export type FollowRequest = { behavior: ScrollBehavior; tick: number };

type ViewportHandlers = Pick<
  React.ComponentProps<"div">,
  | "onWheel"
  | "onKeyDown"
  | "onTouchStart"
  | "onTouchMove"
  | "onPointerDown"
  | "onScroll"
>;

/**
 * The follow state for one transcript, fed from the viewport's input events and from a selection
 * anywhere inside it. Back to following whenever a conversation is being restored, so a channel
 * opened next never inherits where the last one was left.
 *
 * `following` goes to the scroller as `autoScroll`; `request` is a scroll to the end that a resume
 * asked for, carried out by `FollowScroll` inside the scroller once `autoScroll` is already true.
 */
export function useFollowIntent(
  viewportRef: React.RefObject<HTMLDivElement | null>,
  restoring: boolean,
  redesign: boolean,
): {
  following: boolean;
  dispatch: (event: FollowEvent) => void;
  request: FollowRequest | null;
  viewportHandlers: ViewportHandlers;
} {
  const reducedMotion = useReducedMotion() ?? false;
  const [state, setState] = useState(FOLLOWING);
  const [request, setRequest] = useState<FollowRequest | null>(null);
  const stateRef = useRef(state);

  if (restoring && (state !== FOLLOWING || request !== null)) {
    stateRef.current = FOLLOWING;
    setState(FOLLOWING);
    setRequest(null);
  }

  const previousTopRef = useRef(0);
  const dispatch = useCallback(
    (event: FollowEvent) => {
      /*
       * A JUMP'S OWN MOVE IS NOT THE PERSON SCROLLING. The view has already been moved when a jump
       * is said, and its scroll is handled after: read as one more scroll, a move down that ended
       * near the end was taken for the person coming back to it, and following picked up again at
       * once. A conversation that opened on an answer only just taller than the view was carried
       * straight back down past its start (`opening-place.ts`). So the jump's place is where the
       * next scroll is measured from.
       */
      if (event.type === "jump" && viewportRef.current)
        previousTopRef.current = viewportRef.current.scrollTop;
      const step = nextFollow(stateRef.current, event);
      if (step.state !== stateRef.current) {
        stateRef.current = step.state;
        setState(step.state);
      }
      const behavior = step.scrollToEnd;
      if (behavior !== null) {
        setRequest((previous) => ({
          behavior: reducedMotion ? "auto" : behavior,
          tick: (previous?.tick ?? 0) + 1,
        }));
      }
    },
    [reducedMotion, viewportRef],
  );

  const pointerDownRef = useRef(false);
  const heldEndRef = useRef(true);
  const touchYRef = useRef<number | null>(null);
  /** When the conversation was last drawn again, or pressed: see `shown` on the scroll event. */
  const changedAtRef = useRef(Number.NEGATIVE_INFINITY);

  /*
   * What is drawn in the conversation, watched for changes. Its rows, their words and how they are
   * laid out (a row hidden, an animation's height); not the viewport's own marks, which the
   * scroller writes as it reads each scroll. Only a time is kept, so a reply streaming costs a
   * store per batch of changes.
   *
   * Watched from whenever the viewport is there: the scroller draws it after the transcript's
   * first commit, so it is looked for after every render, and on its scrolls.
   */
  const watched = useRef<{
    viewport: HTMLElement;
    observer: MutationObserver;
  } | null>(null);
  const watch = useCallback((viewport: HTMLElement | null) => {
    if (watched.current?.viewport === viewport) return;
    watched.current?.observer.disconnect();
    watched.current = null;
    if (!viewport || typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver((records) => {
      if (records.some((record) => record.target !== viewport))
        changedAtRef.current = performance.now();
    });
    observer.observe(viewport, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["style", "class", "hidden"],
    });
    watched.current = { viewport, observer };
  }, []);
  useEffect(() => {
    watch(viewportRef.current);
  });
  useEffect(() => () => watch(null), [watch]);

  useEffect(() => {
    const release = () => {
      pointerDownRef.current = false;
    };
    // Only a selection inside the transcript: text selected in the composer is not reading.
    const selectionChanged = () => {
      const selection = document.getSelection();
      const viewport = viewportRef.current;
      dispatch({
        type: "selection",
        active:
          selection !== null &&
          !selection.isCollapsed &&
          (viewport?.contains(selection.anchorNode) ?? false),
      });
    };
    // A scrollbar drag can end with the pointer anywhere on the page.
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    window.addEventListener("blur", release);
    document.addEventListener("selectionchange", selectionChanged);
    return () => {
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
      window.removeEventListener("blur", release);
      document.removeEventListener("selectionchange", selectionChanged);
    };
  }, [dispatch, viewportRef]);

  const down = (element: HTMLElement) =>
    dispatch({
      type: "down",
      atEnd:
        element.scrollHeight - element.scrollTop - element.clientHeight <=
        END_PX,
    });

  const viewportHandlers: ViewportHandlers = {
    onWheel: (event) => {
      dispatch({ type: "wheel", deltaY: event.deltaY });
      if (event.deltaY > 0) down(event.currentTarget);
    },
    onKeyDown: (event) => {
      // A key typed into a field inside the transcript moves a caret, not the page.
      if (event.defaultPrevented || isEditable(event.target)) return;
      dispatch({ type: "key", key: event.key, shiftKey: event.shiftKey });
      if (DOWN_KEYS.has(event.key) || (event.key === " " && !event.shiftKey)) {
        down(event.currentTarget);
      }
    },
    onTouchStart: (event) => {
      touchYRef.current = event.touches[0]?.clientY ?? null;
    },
    onTouchMove: (event) => {
      const y = event.touches[0]?.clientY;
      if (y === undefined) return;
      const last = touchYRef.current;
      touchYRef.current = y;
      if (last === null) return;
      dispatch({ type: "touch", fingerDeltaY: y - last });
      // The finger moving up the screen scrolls the page down.
      if (y < last) down(event.currentTarget);
    },
    onPointerDown: (event) => {
      /*
       * A press on the viewport itself, not on anything in it: its scrollbar, or the bare margin
       * beside the conversation. Not a gutter check: an overlay scrollbar (macOS with a trackpad)
       * takes no width and a right-to-left one sits on the left, so a thumb is pressed inside the
       * content box. A press on a message is never a drag, so a layout clamp under a finger
       * resting on one is still not the person's.
       */
      pointerDownRef.current = event.target === event.currentTarget;
      // Pressed: the browser may bring what was pressed into view, which is no one showing a part.
      changedAtRef.current = performance.now();
    },
    onScroll: (event) => {
      const element = event.currentTarget;
      watch(element);
      const top = element.scrollTop;
      const previousTop = previousTopRef.current;
      previousTopRef.current = top;
      const heldEnd = holdsEnd(element);
      const heldBefore = heldEndRef.current;
      heldEndRef.current = heldEnd;
      const fromEnd = element.scrollHeight - top - element.clientHeight;
      // The last layout of an older page can return to the end after Show in chat
      // landed. Keep the marked row in control until the reader moves. A wheel,
      // touch, key or press releases the mark before its scroll (landOn).
      if (
        redesign &&
        stateRef.current.pausedBy === "scroll" &&
        fromEnd <= RESUME_PX &&
        element.querySelector('[data-shown-in-chat=""]')
      )
        return;
      dispatch({
        type: "scroll",
        top,
        previousTop,
        fromEnd,
        pointerDown: pointerDownRef.current,
        letGoOfEnd: heldBefore && !heldEnd,
        shown: performance.now() - changedAtRef.current > QUIET_MS,
      });
    },
  };

  return { following: state.following, dispatch, request, viewportHandlers };
}

/**
 * Whether the scroller is holding the view at the end: it marks the viewport `data-scrollable` with
 * `end` only once it offers a way down to the end, which it does not while it follows the bottom.
 * It writes the mark as it reads each scroll, before the viewport's own `onScroll` here runs, so a
 * scroll's handler sees whether that scroll made it let go.
 */
function holdsEnd(viewport: HTMLElement): boolean {
  return !(viewport.getAttribute("data-scrollable") ?? "")
    .split(" ")
    .includes("end");
}

/**
 * Carries out a resume's scroll to the end. Renders nothing; it lives inside the scroller to reach
 * it, and runs in the commit after the resume, when the scroller has already been told to follow, so
 * the scroll leaves it following rather than free.
 */
export function FollowScroll({ request }: { request: FollowRequest | null }) {
  const { scrollToEnd } = useMessageScroller();
  useLayoutEffect(() => {
    if (request !== null) scrollToEnd({ behavior: request.behavior });
  }, [request, scrollToEnd]);
  return null;
}
