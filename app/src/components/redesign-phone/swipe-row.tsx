import { animate } from "motion";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { IconPin02, IconX } from "@/components/icons";
import { suppressRelease } from "@/lib/phone/suppress-release";
import {
  dragOffset,
  fullSwipeLimit,
  LONG_PRESS_MS,
  LONG_PRESS_SLOP,
  midDragAborts,
  PIN_ACTION_WIDTH,
  REVIEW_ACTION_WIDTH,
  recognise,
  releaseResult,
  releaseVelocity,
  rubberBand,
  SWIPE_SPRING,
  springVelocity,
  ZOOM_TOLERANCE,
} from "@/lib/phone/swipe-rules";

/**
 * A PHONE LIST ROW THAT SWIPES TO SHOW AN ACTION. Swipes only show an action or dismiss: anything
 * that does work needs a tap (the design's rule: "Only preview routes can be reached by swiping.
 * Work, answers, approvals and control of a computer always require an explicit tap.").
 *
 * - `kind="pin"`, a subthread's row: a left swipe shows Pin or Unpin (84px). The row goes no further
 *   than the action, and letting go never pins: the person taps the action.
 * - `kind="review"`, an Inbox row: a left swipe shows Dismiss, a right swipe the safe review action
 *   when there is one (98px each). Swiped all the way (40% of the row, 116 to 156px), the action runs
 *   when the finger lifts.
 *
 * The actions are real buttons beside the row, `inert` until shown, and every one of them is also in
 * the row's menu: a long press (455ms), the ContextMenu key or Shift+F10 opens it (`onPreview`).
 * Only one row shows its action at a time; a touch elsewhere, the list scrolling, the window losing
 * focus or changing size, the page hiding, or Escape (focus back on the row) puts it back. The list
 * may render again at any time: a row keeps its action showing, and a finger on it keeps its swipe,
 * as long as the row keeps its `rowKey`.
 *
 * The recognition and release rules are lib/phone/swipe-rules.ts; the look is swipe-row.css.
 */

/** One action a swipe shows. */
export type SwipeAction = {
  /** The short word drawn on it ("Pin", "Dismiss"). */
  label: string;
  /** Its accessible name, which says what it acts on ("Pin Weekly report"). */
  description: string;
  icon: ReactNode;
  onActivate: () => void;
};

type SwipeRowCommon = {
  /** The row's lasting identity (a subthread's or an item's id), across renders of the list. */
  rowKey: string;
  /** Whether the row swipes: the frame's phone test (`useShell().small`). Off, it adds nothing. */
  enabled: boolean;
  /** Open the row's menu, with its preview, at this element: long press, ContextMenu, Shift+F10. */
  onPreview?: (anchor: HTMLElement) => void;
  /** The row itself. Marks an element inside it that must never start a swipe `data-swipe-ignore`. */
  children: ReactNode;
};

export type SwipeRowProps = SwipeRowCommon &
  (
    | {
        /** A subthread's row: a left swipe shows `end`, Pin or Unpin. */
        kind: "pin";
        end: SwipeAction;
        start?: never;
      }
    | {
        /** An Inbox row: a left swipe shows `end`, Dismiss; a right swipe `start`, a safe review. */
        kind: "review";
        end: SwipeAction;
        start?: SwipeAction;
      }
  );

type Side = "start" | "end";

/* ---------- One row showing its action, across every list. ---------- */

type Shown = {
  key: string;
  side: Side;
  description: string;
  /** Puts the row back; null while its row is between two renders. */
  close: ((returnFocus?: boolean) => void) | null;
  row: HTMLElement | null;
  /** The list that scrolls the row, and where it was when the action showed. */
  scroller: Element | null;
  top: number;
};

let shown: Shown | null = null;
let unlisten: (() => void) | null = null;

function closeShown(returnFocus = false) {
  const current = shown;
  if (!current) return;
  if (current.close) current.close(returnFocus);
  else forget(current.key);
}

function forget(key: string) {
  if (shown?.key !== key) return;
  shown = null;
  unlisten?.();
  unlisten = null;
}

/** While a row shows its action, anything that moves the person's attention elsewhere puts it back. */
function listen(win: Window) {
  if (unlisten) return;
  const abort = new AbortController();
  const capture = { capture: true, signal: abort.signal };
  win.addEventListener(
    "pointerdown",
    (event) => {
      if (!event.isPrimary || !shown?.row?.contains(event.target as Node))
        closeShown();
    },
    capture,
  );
  win.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Escape" || !shown) return;
      event.stopImmediatePropagation();
      event.preventDefault();
      closeShown(true);
    },
    capture,
  );
  win.addEventListener(
    "scroll",
    (event) => {
      if (!shown?.scroller) return;
      const target =
        event.target === win.document
          ? win.document.scrollingElement
          : event.target;
      if (
        target === shown.scroller &&
        Math.abs(shown.scroller.scrollTop - shown.top) > 0.5
      )
        closeShown();
    },
    capture,
  );
  const cancel = () => closeShown();
  for (const type of ["blur", "resize", "pagehide"] as const)
    win.addEventListener(type, cancel, { signal: abort.signal });
  win.document.addEventListener("visibilitychange", cancel, {
    signal: abort.signal,
  });
  unlisten = () => abort.abort();
}

/* ---------- Small reads of the page. ---------- */

/** The nearest element that scrolls the row up and down, or the page's own scroller. */
function scrollerOf(row: HTMLElement): Element | null {
  const win = row.ownerDocument.defaultView;
  for (let el = row.parentElement; el; el = el.parentElement) {
    const overflow = win?.getComputedStyle(el).overflowY;
    if (overflow === "auto" || overflow === "scroll") return el;
  }
  return row.ownerDocument.scrollingElement;
}

function dialogOpen(doc: Document): boolean {
  return !!doc.querySelector(
    'dialog[open], [role="dialog"]:not([hidden]), [role="alertdialog"]:not([hidden])',
  );
}

function zoomed(win: Window): boolean {
  return Math.abs((win.visualViewport?.scale ?? 1) - 1) > ZOOM_TOLERANCE;
}

function reducedMotion(win: Window): boolean {
  return win.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Where the row's own focus sits: the control a person would land on (its link or button). */
function rowTarget(content: HTMLElement, from?: Element | null): HTMLElement {
  const near = from?.closest<HTMLElement>(FOCUSABLE);
  if (near && content.contains(near)) return near;
  return content.querySelector<HTMLElement>(FOCUSABLE) ?? content;
}

/* ---------- The row. ---------- */

type Drag = {
  id: number;
  /** The row was showing its action when the finger went down. */
  was: boolean;
  /** Where the row was when the finger went down (it may have been springing). */
  initial: number;
  x: number;
  y: number;
  active: boolean;
  /** Time and place of the last move, and the speed across it (px/s). */
  last: number;
  xLast: number;
  v: number;
  width: number;
  limit: number;
  hold?: ReturnType<typeof setTimeout>;
  scroller: Element | null;
  top: number;
  abort: AbortController;
};

export function SwipeRow(props: SwipeRowProps) {
  const { rowKey, kind, enabled, children } = props;
  const start = props.kind === "review" ? props.start : undefined;
  const end = props.end;

  const row = useRef<HTMLDivElement | null>(null);
  const content = useRef<HTMLDivElement | null>(null);
  const endButton = useRef<HTMLButtonElement | null>(null);
  const offset = useRef(0);
  const settling = useRef<{ stop: () => void } | null>(null);
  const drag = useRef<Drag | null>(null);
  // The newest props, for listeners that outlive a render.
  const latest = useRef(props);
  latest.current = props;
  const [open, setOpen] = useState<Side | null>(null);

  /** Draws the row at `x` (px; right is positive). */
  const track = useCallback((x: number) => {
    offset.current = x;
    const el = row.current;
    const body = content.current;
    if (body) body.style.transform = x ? `translate3d(${x}px,0,0)` : "";
    if (!el) return;
    const side = x > 0 ? "start" : x < 0 ? "end" : null;
    if (side) {
      if (el.dataset.side !== side) el.dataset.side = side;
    } else el.removeAttribute("data-side");
  }, []);

  const stop = useCallback(() => {
    settling.current?.stop();
    settling.current = null;
  }, []);

  const actionWidth = useCallback(
    () =>
      endButton.current?.offsetWidth ||
      (latest.current.kind === "pin" ? PIN_ACTION_WIDTH : REVIEW_ACTION_WIDTH),
    [],
  );

  // Set once below; settle and close call each other through it.
  const closeRef = useRef<(returnFocus?: boolean) => void>(() => {});

  /** Lets the row come to rest at `to`: 0 closed, or an action's width to one side. */
  const settle = useCallback(
    (to = 0, velocity = 0) => {
      stop();
      const el = row.current;
      el?.removeAttribute("data-dragging");
      el?.removeAttribute("data-ready");
      const side: Side | null = to > 0 ? "start" : to < 0 ? "end" : null;
      setOpen(side);
      const { rowKey: key } = latest.current;
      if (side && el) {
        const action =
          side === "start" ? latest.current.start : latest.current.end;
        if (shown && shown.key !== key) closeShown();
        const scroller = scrollerOf(el);
        shown = {
          key,
          side,
          description: action?.description ?? "",
          close: closeRef.current,
          row: el,
          scroller,
          top: scroller?.scrollTop ?? 0,
        };
        listen(el.ownerDocument.defaultView ?? window);
      } else forget(key);
      const from = offset.current;
      const win = el?.ownerDocument.defaultView ?? window;
      if (!el?.isConnected || reducedMotion(win) || Math.abs(from - to) < 0.5) {
        track(to);
        return;
      }
      let run: { stop: () => void } | null = null;
      run = animate(from, to, {
        type: "spring",
        ...SWIPE_SPRING,
        velocity: springVelocity(velocity),
        onUpdate: (value) => {
          // Closing, the row stops at rest: it never swings through to the other side.
          if ((!to && value * from <= 0) || !el.isConnected) {
            track(to);
            run?.stop();
            return;
          }
          track(value);
        },
        onComplete: () => {
          if (settling.current === run) settling.current = null;
          track(to);
        },
      });
      settling.current = run;
    },
    [stop, track],
  );

  /** Puts the row back; with `returnFocus`, focus leaves the action for the row. */
  const close = useCallback(
    (returnFocus = false) => {
      const body = content.current;
      const focused = row.current?.ownerDocument.activeElement;
      const onAction =
        focused instanceof Element &&
        !!focused.closest("[data-swipe-action]") &&
        !!row.current?.contains(focused);
      settle(0);
      if (returnFocus && onAction && body)
        rowTarget(body).focus({ preventScroll: true });
    },
    [settle],
  );
  closeRef.current = close;

  /** Ends the finger's hold on the row, keeping where the row is. */
  const release = useCallback(() => {
    const d = drag.current;
    if (!d) return;
    clearTimeout(d.hold);
    d.abort.abort();
    drag.current = null;
  }, []);

  /** Gives the row back to the list: the swipe is not one, or something else took over. */
  const cancel = useCallback(() => {
    const d = drag.current;
    if (d && (d.active || d.initial)) settle(0);
    release();
    if (shown && shown.key !== latest.current.rowKey) closeShown();
  }, [release, settle]);

  const onPointerMove = useCallback(
    (event: PointerEvent) => {
      const d = drag.current;
      const el = row.current;
      if (!d || !el || event.pointerId !== d.id) return;
      const dx = event.clientX - d.x;
      const dy = Math.abs(event.clientY - d.y);
      if (Math.hypot(dx, dy) > LONG_PRESS_SLOP) clearTimeout(d.hold);
      if (!d.active) {
        const win = el.ownerDocument.defaultView ?? window;
        const seen = recognise({
          dx,
          dy,
          startX: d.x,
          viewportWidth: win.innerWidth,
        });
        if (seen === "abort") return cancel();
        if (seen === "wait") return;
        d.active = true;
        el.setAttribute("data-dragging", "");
        setOpen(null);
        forget(latest.current.rowKey);
      }
      if (midDragAborts(dx, dy)) return cancel();
      const dt = event.timeStamp - d.last;
      if (dt > 0) {
        d.v = ((event.clientX - d.xLast) * 1000) / dt;
        d.last = event.timeStamp;
        d.xLast = event.clientX;
      }
      const { kind: rowKind } = latest.current;
      const at = dragOffset({
        initial: d.initial,
        dx,
        hasStart: rowKind === "review" && !!latest.current.start,
      });
      const max = rowKind === "pin" ? d.width : d.limit;
      const travel = Math.abs(at);
      track(Math.sign(at) * rubberBand(travel, max));
      const ready = rowKind === "review" && travel >= d.limit;
      if (el.hasAttribute("data-ready") !== ready)
        el.toggleAttribute("data-ready", ready);
    },
    [cancel, track],
  );

  const onPointerEnd = useCallback(
    (event: PointerEvent) => {
      const d = drag.current;
      const el = row.current;
      if (!d || event.pointerId !== d.id) return;
      release();
      if (event.type !== "pointerup" || !el?.isConnected) {
        settle(0);
        return;
      }
      if (!d.active && !d.was) {
        if (d.initial) settle(0);
        return;
      }
      // A tap on a row showing its action puts it back, and presses nothing under the finger.
      if (!d.active) {
        settle(0);
        suppressRelease(true);
        return;
      }
      const velocity = releaseVelocity(d.v, event.timeStamp - d.last);
      const result = releaseResult({
        offset: offset.current,
        velocity,
        ready: el.hasAttribute("data-ready"),
      });
      if (result.kind === "perform") {
        const { start: left, end: right } = latest.current;
        const action = result.side === "start" ? left : right;
        settle(0);
        action?.onActivate();
        suppressRelease(true);
        return;
      }
      settle(
        result.kind === "reveal"
          ? (result.side === "start" ? 1 : -1) * d.width
          : 0,
        velocity,
      );
      suppressRelease(true);
    },
    [release, settle],
  );

  const onPointerDown = useCallback(
    (reactEvent: ReactPointerEvent<HTMLDivElement>) => {
      const event = reactEvent.nativeEvent;
      const el = row.current;
      const body = content.current;
      if (!latest.current.enabled || !el || !body) return;
      if (!event.isPrimary) {
        cancel();
        closeShown();
        return;
      }
      const target = event.target as Element;
      if (
        event.pointerType !== "touch" ||
        target.closest("[data-swipe-action], [data-swipe-ignore]")
      )
        return;
      const doc = el.ownerDocument;
      const win = doc.defaultView ?? window;
      if (dialogOpen(doc) || zoomed(win)) return;
      if (drag.current) cancel();
      const key = latest.current.rowKey;
      const was = shown?.key === key;
      if (shown && !was) closeShown();
      const initial = offset.current;
      stop();
      const abort = new AbortController();
      const scroller = scrollerOf(el);
      const d: Drag = {
        id: event.pointerId,
        was,
        initial,
        x: event.clientX,
        y: event.clientY,
        active: false,
        last: event.timeStamp,
        xLast: event.clientX,
        v: 0,
        width: actionWidth(),
        limit: fullSwipeLimit(el.clientWidth),
        scroller,
        top: scroller?.scrollTop ?? 0,
        abort,
      };
      drag.current = d;
      const { onPreview } = latest.current;
      if (onPreview && !was) {
        d.hold = setTimeout(() => {
          if (drag.current !== d || !body.isConnected || dialogOpen(doc))
            return;
          cancel();
          suppressRelease(false, win);
          latest.current.onPreview?.(rowTarget(body, target));
        }, LONG_PRESS_MS);
      }
      const passive = { capture: true, passive: true, signal: abort.signal };
      win.addEventListener("pointermove", onPointerMove, passive);
      win.addEventListener("pointerup", onPointerEnd, passive);
      win.addEventListener("pointercancel", onPointerEnd, passive);
      // The list scrolling under the finger gives the row back.
      win.addEventListener(
        "scroll",
        () => {
          if (d.scroller && Math.abs(d.scroller.scrollTop - d.top) > 0.5) {
            cancel();
            closeShown();
          }
        },
        passive,
      );
      const away = () => {
        cancel();
        closeShown();
      };
      // A second finger anywhere gives the row back too.
      win.addEventListener(
        "pointerdown",
        (next) => {
          if (next.pointerId !== d.id) away();
        },
        passive,
      );
      for (const type of ["blur", "resize", "pagehide"] as const)
        win.addEventListener(type, away, { signal: abort.signal });
      doc.addEventListener("visibilitychange", away, { signal: abort.signal });
    },
    [actionWidth, cancel, onPointerEnd, onPointerMove, stop],
  );

  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      const { enabled: on, onPreview } = latest.current;
      const body = content.current;
      if (!on || !onPreview || !body) return;
      if (
        !(
          event.key === "ContextMenu" ||
          (event.key === "F10" && event.shiftKey)
        )
      )
        return;
      const target = event.target as Element;
      if (!body.contains(target)) return;
      // Heard on the way down: on a phone the preview is the row's menu, so the row's own control
      // never opens its other one as well.
      event.preventDefault();
      event.stopPropagation();
      cancel();
      closeShown();
      onPreview(rowTarget(body, target));
    },
    [cancel],
  );

  // A phone's long press would open the browser's own menu, or the row's other one, over the
  // preview: heard on the way down and stopped there.
  const onContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const body = content.current;
      if (
        latest.current.enabled &&
        latest.current.onPreview &&
        body?.contains(event.target as Node)
      ) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    [],
  );

  const activate = useCallback(
    (side: Side) => {
      const action =
        side === "start" ? latest.current.start : latest.current.end;
      close(true);
      action?.onActivate();
    },
    [close],
  );

  // A row drawn again (the list re-rendered it under a new parent) shows the action it showed, if
  // that action is still the same one; a row whose action changed (Pin became Unpin) closes.
  useLayoutEffect(() => {
    const el = row.current;
    if (!el || !shown || shown.key !== rowKey) return;
    const action = shown.side === "start" ? start : end;
    if (!enabled || !action || action.description !== shown.description) {
      if (shown.close === closeRef.current || !shown.close) {
        shown.close = closeRef.current;
        shown.row = el;
        close();
      }
      return;
    }
    if (shown.row !== el) {
      shown.row = el;
      shown.close = closeRef.current;
      setOpen(shown.side);
      track((shown.side === "start" ? 1 : -1) * actionWidth());
    }
  });

  // Leaving the page mid-swipe lets go of the finger; a row showing its action hands its place to
  // the same row drawn again, or is forgotten.
  useEffect(
    () => () => {
      release();
      stop();
      if (shown?.key === rowKey && shown.close === closeRef.current) {
        shown.close = null;
        shown.row = null;
        const key = rowKey;
        requestAnimationFrame(() => {
          if (shown?.key === key && !shown.row) forget(key);
        });
      }
    },
    [rowKey, release, stop],
  );

  // Off a phone, nothing shows.
  useEffect(() => {
    if (enabled) return;
    release();
    stop();
    track(0);
    setOpen(null);
    forget(rowKey);
  }, [enabled, rowKey, release, stop, track]);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hears the touches and keys of the row's own controls inside it; every action is a real button, and the row's menu opens from its control's key
    <div
      ref={row}
      data-swipe-row=""
      data-kind={kind}
      data-enabled={enabled ? "" : undefined}
      onPointerDown={enabled ? onPointerDown : undefined}
      onKeyDownCapture={enabled ? onKeyDown : undefined}
      onContextMenuCapture={enabled ? onContextMenu : undefined}
    >
      {enabled && start ? (
        <button
          type="button"
          data-swipe-action="start"
          aria-label={start.description}
          inert={open !== "start"}
          onClick={() => activate("start")}
        >
          {start.icon}
          <span>{start.label}</span>
        </button>
      ) : null}
      {enabled ? (
        <button
          ref={endButton}
          type="button"
          data-swipe-action="end"
          aria-label={end.description}
          inert={open !== "end"}
          onClick={() => activate("end")}
        >
          {end.icon}
          <span>{end.label}</span>
        </button>
      ) : null}
      <div ref={content} data-swipe-content="">
        {children}
      </div>
    </div>
  );
}

/* ---------- The two actions the design has. ---------- */

/** The design's Pin mark (Pin02, as the prototype draws it), from the one icon module. */
export const IconPinSwipe = IconPin02;

/**
 * A subthread row's left swipe: Pin, or Unpin when it is pinned. The list keeps its own menu and its
 * own pin change; this only names the action. A2's `wrapRow` maps onto it:
 *
 *   wrapRow={(row, actions) => (
 *     <SwipeRow rowKey={id} kind="pin" enabled={small} onPreview={actions.openMenu}
 *       end={pinSwipeAction({ title, pinned, onToggle: actions.togglePin })}>
 *       {row}
 *     </SwipeRow>
 *   )}
 */
export function pinSwipeAction(input: {
  title: string;
  pinned: boolean;
  onToggle: () => void;
}): SwipeAction {
  const verb = input.pinned ? "Unpin" : "Pin";
  return {
    label: verb,
    description: `${verb} ${input.title}`,
    icon: <IconPinSwipe aria-hidden />,
    onActivate: input.onToggle,
  };
}

/** An Inbox row's left swipe: Dismiss from review, which can be undone. */
export function dismissSwipeAction(input: {
  title: string;
  onDismiss: () => void;
}): SwipeAction {
  return {
    label: "Dismiss",
    description: `Dismiss from review · ${input.title}`,
    icon: <IconX aria-hidden />,
    onActivate: input.onDismiss,
  };
}
