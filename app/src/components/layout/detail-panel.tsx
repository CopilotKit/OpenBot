import { motion, useReducedMotion } from "motion/react";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { IconX } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { EASE_OUT } from "@/lib/motion";

/**
 * A main pane with details beside it when there is room, or in a sheet on narrow windows.
 *
 * The open/closed state belongs to the caller, in practice a search parameter, so opening a detail
 * is a real navigation: it survives a reload, it can be linked to, and Back closes it.
 *
 * The pane is animated by width and the content inside it is given that width outright, so the
 * content is laid out once and the pane reveals it.
 *
 * A SHEET COVERS THE MAIN PANE, so whatever there is waiting on the person (`waiting`, an approval
 * card) is drawn at the top of the sheet as well. On a narrow window, a person watching a Bot's
 * screen there could not see the approval the Bot then stopped for, until they thought to close it. Beside the main pane it is already in view, and is not repeated.
 *
 * A caller that opens a detail by itself can tell whether it would be a sheet over the main pane
 * (`detailFitsBeside`, `onRoomChange`), so it can give way to what the main pane asks of the person.
 */

const ANIMATION_DURATION_SECONDS = 0.3;
/** The design's side panel: 432px. */
const DEFAULT_DETAIL_WIDTH = 432;
const MIN_MAIN_WIDTH = 400;

/**
 * The narrowest the pane can be dragged: the Computer's screen and its wheel still read whole, and an artifact's
 * heading still has its controls beside it.
 */
export const MIN_DETAIL_WIDTH = 320;

/** How far one press of an arrow key moves the pane's edge, as a window splitter's arrows do. */
const KEY_STEP = 16;

/**
 * Where a width the person dragged a pane to is kept: one per kind of pane, told apart by the width it opens at
 * (the Computer's, an artifact's or a canvas's, a profile's), so widening the Computer to watch a page does not also
 * widen every artifact.
 */
export function detailWidthKey(detailWidth: number): string {
  return `openbot-detail-width:${detailWidth}`;
}

/**
 * The pane's width: the one dragged to, else the one it opens at, held between the floor and what leaves the main
 * pane its own floor. Never under the width it opens at for want of room: it opens beside the main pane only where that
 * fits (`detailFitsBeside`).
 */
export function detailWidthIn(
  room: number,
  detailWidth: number,
  dragged: number | null,
): number {
  const widest = Math.max(detailWidth, room - MIN_MAIN_WIDTH);
  return Math.round(
    Math.min(widest, Math.max(MIN_DETAIL_WIDTH, dragged ?? detailWidth)),
  );
}

/** A remembered width, or none for anything that is not a width. */
function storedWidth(key: string): number | null {
  try {
    const pixels = Number(window.localStorage.getItem(key));
    return Number.isFinite(pixels) && pixels >= MIN_DETAIL_WIDTH
      ? pixels
      : null;
  } catch {
    return null;
  }
}

/**
 * Whether a detail this wide opens beside the main pane in this much room, or as a sheet over it.
 */
export function detailFitsBeside(
  room: number,
  detailWidth: number = DEFAULT_DETAIL_WIDTH,
): boolean {
  return room >= detailWidth + MIN_MAIN_WIDTH;
}

/**
 * The content overlaps the tail of the pane rather than following it.
 *
 * Delaying content slightly but ending with the pane keeps the reveal as one motion.
 */
const CONTENT_ENTRANCE_SECONDS = 0.18;
const CONTENT_ENTRANCE_DELAY_SECONDS = 0.12;
const CONTENT_ENTRANCE_OFFSET = "translateY(8px)";

export function DetailPanel({
  open,
  onClose,
  title,
  detail,
  detailWidth = DEFAULT_DETAIL_WIDTH,
  waiting,
  onRoomChange,
  children,
}: {
  open: boolean;
  onClose: () => void;
  /** Rendered at the left of the detail pane's header row, beside the close button. */
  title?: ReactNode;
  detail?: ReactNode;
  /** Open width of the detail pane, in pixels. */
  detailWidth?: number;
  /** What in the main pane waits on the person: drawn atop the sheet, which would cover it. */
  waiting?: ReactNode;
  /** The width the main pane and the detail share, as it is measured and whenever it changes. */
  onRoomChange?: (width: number) => void;
  children: ReactNode;
}) {
  // Reduced motion keeps the fade, which explains the change, and drops the movement.
  const shouldReduceMotion = useReducedMotion();
  /*
   * A pane named in words (Task details, Computer) or not named at all (the conversation's Bot) has
   * the design's side panel heading: 20px in from the edge, a 20px title, 24px above what it shows.
   * An artifact or the canvas brings a heading of its own, with its controls, on the row as it was.
   */
  const heading = title === undefined || typeof title === "string";
  const container = useRef<HTMLDivElement>(null);
  const [overlay, setOverlay] = useState(true);
  /** The width the main pane and the detail share. */
  const [room, setRoom] = useState(0);
  /**
   * The width the person dragged this kind of pane to, remembered across reloads (`detailWidthKey`). Dragged on the
   * pane's edge, as the sidebar is on its own (`SidebarRail`): a pane that opened too narrow for an artifact or for the
   * Bot's screen had no way to be made wider (reported from OpenBot Desktop 8 Dec 2026).
   */
  const [dragged, setDragged] = useState<number | null>(() =>
    storedWidth(detailWidthKey(detailWidth)),
  );
  useEffect(() => {
    setDragged(storedWidth(detailWidthKey(detailWidth)));
  }, [detailWidth]);
  // While the edge is dragged, the pane follows the pointer instead of easing after it.
  const [resizing, setResizing] = useState(false);
  const width = detailWidthIn(room, detailWidth, dragged);
  const reportRoom = useRef(onRoomChange);
  reportRoom.current = onRoomChange;
  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    const measure = (width: number) => {
      setOverlay(!detailFitsBeside(width, detailWidth));
      setRoom(width);
      reportRoom.current?.(width);
    };
    measure(element.getBoundingClientRect().width);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) measure(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [detailWidth]);

  return (
    <div ref={container} className="flex h-full min-h-0">
      <div className="flex flex-1 min-w-0 flex-col">{children}</div>
      {overlay ? (
        <Sheet
          open={open}
          onOpenChange={(next) => {
            if (!next) onClose();
          }}
        >
          <SheetContent
            className="gap-0"
            style={{ width: `min(${detailWidth}px, 100vw)`, maxWidth: "100vw" }}
          >
            <SheetTitle
              className={
                heading
                  ? "shrink-0 px-5 pt-5 pr-12 pb-1 font-semibold text-xl"
                  : "h-12 shrink-0 px-4 pr-12 flex items-center"
              }
            >
              {title ?? "Details"}
            </SheetTitle>
            <div className="flex-1 min-h-0 overflow-y-auto">
              {open && waiting ? (
                <div className="px-4 pt-4 empty:hidden">{waiting}</div>
              ) : null}
              {open ? detail : null}
            </div>
          </SheetContent>
        </Sheet>
      ) : (
        <motion.div
          animate={{ width: open ? width : 0 }}
          className="relative shrink-0 overflow-hidden"
          // No entry animation on first paint: URL-opened panels should appear as initial state.
          initial={false}
          transition={{
            duration:
              shouldReduceMotion || resizing ? 0 : ANIMATION_DURATION_SECONDS,
            ease: EASE_OUT,
          }}
        >
          {open ? (
            <DetailPaneEdge
              detailWidth={detailWidth}
              room={room}
              width={width}
              onResizing={setResizing}
              onWidth={setDragged}
            />
          ) : null}
          <div
            className="flex h-full flex-col bg-card border-l border-border"
            data-slot="detail-pane"
            style={{ width }}
          >
            {/* Rendered for the whole animation, so the way out is available immediately. */}
            <div
              className={
                heading
                  ? "shrink-0 sticky top-0 flex flex-row items-start justify-between gap-3 px-5 pt-5 pb-1"
                  : "h-12 shrink-0 sticky top-0 flex flex-row items-center justify-between px-2 gap-2"
              }
              data-slot="detail-pane-header"
            >
              <div
                className="flex min-w-0 w-full items-center gap-1.5"
                data-slot="detail-pane-title"
              >
                {heading && title ? (
                  <h2 className="truncate font-semibold text-xl">{title}</h2>
                ) : (
                  title
                )}
              </div>
              <div className="flex flex-row gap-1.5">
                <Button
                  aria-label="Close details"
                  onClick={onClose}
                  variant="ghost"
                  size={heading ? "icon-sm" : "icon"}
                >
                  <IconX className={heading ? "size-5" : "size-4.5"} />
                </Button>
              </div>
            </div>
            {/*
             * Unmount while closed so dismissed form state and detail queries do not remain active.
             */}
            {open ? (
              <motion.div
                animate={{ opacity: 1, transform: "translateY(0px)" }}
                className="flex-1 min-h-0 overflow-y-auto"
                initial={{
                  opacity: 0,
                  transform: shouldReduceMotion
                    ? "none"
                    : CONTENT_ENTRANCE_OFFSET,
                }}
                transition={{
                  delay: shouldReduceMotion
                    ? 0
                    : CONTENT_ENTRANCE_DELAY_SECONDS,
                  duration: CONTENT_ENTRANCE_SECONDS,
                  ease: EASE_OUT,
                }}
              >
                {detail}
              </motion.div>
            ) : null}
          </div>
        </motion.div>
      )}
    </div>
  );
}

/**
 * The pane's left edge, dragged to make it wider or narrower, as the sidebar's is (`SidebarRail`): drawn only as the
 * line it already has, which darkens under the pointer, so the pane looks as it always did. A window splitter to the
 * keyboard (WAI-ARIA's pattern): Tab to it, and the arrows move it; focused, the line is drawn solid in `ring`, 4px,
 * which the pane's clipped edge leaves no room to draw outside it. The pointer is captured, so a drag that passes
 * over an artifact's frame is not lost to it. Let go, the width is kept for this kind of pane (`detailWidthKey`).
 */
function DetailPaneEdge({
  detailWidth,
  room,
  width,
  onResizing,
  onWidth,
}: {
  detailWidth: number;
  room: number;
  width: number;
  onResizing: (resizing: boolean) => void;
  onWidth: (width: number) => void;
}) {
  const drag = useRef<{ startX: number; startWidth: number; moved: boolean }>(
    null,
  );
  const widthAt = (pixels: number) => detailWidthIn(room, detailWidth, pixels);
  const keep = (pixels: number) => {
    try {
      window.localStorage.setItem(detailWidthKey(detailWidth), String(pixels));
    } catch {
      // Storage refused (a private window's quota): the width holds until the page is reloaded.
    }
  };
  const narrowest = widthAt(MIN_DETAIL_WIDTH);
  const widest = widthAt(Number.POSITIVE_INFINITY);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a window splitter is a focusable separator (WAI-ARIA APG), and <hr> takes no focus or keys.
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the panel"
      aria-valuemin={narrowest}
      aria-valuemax={widest}
      aria-valuenow={width}
      tabIndex={0}
      data-slot="detail-pane-edge"
      title="Drag to resize"
      className="absolute inset-y-0 left-0 z-20 w-2 cursor-col-resize outline-none after:absolute after:inset-y-0 after:left-0 after:w-[2px] hover:after:bg-sidebar-border focus-visible:after:w-1 focus-visible:after:bg-ring"
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {
          startX: event.clientX,
          startWidth: width,
          moved: false,
        };
      }}
      onPointerMove={(event) => {
        const current = drag.current;
        if (!current) return;
        // The pane is on the right: moving the edge left widens it.
        const moved = current.startX - event.clientX;
        if (!current.moved && Math.abs(moved) < 3) return;
        if (!current.moved) onResizing(true);
        current.moved = true;
        onWidth(widthAt(current.startWidth + moved));
      }}
      onPointerUp={(event) => {
        const current = drag.current;
        drag.current = null;
        if (!current?.moved) return;
        const next = widthAt(
          current.startWidth + current.startX - event.clientX,
        );
        // At the released width before the easing comes back, so nothing eases after the pointer.
        flushSync(() => onWidth(next));
        onResizing(false);
        keep(next);
      }}
      onPointerCancel={() => {
        if (drag.current?.moved) onResizing(false);
        drag.current = null;
      }}
      onKeyDown={(event) => {
        const next =
          event.key === "ArrowLeft"
            ? width + KEY_STEP
            : event.key === "ArrowRight"
              ? width - KEY_STEP
              : event.key === "Home"
                ? narrowest
                : event.key === "End"
                  ? widest
                  : null;
        if (next === null) return;
        event.preventDefault();
        const held = widthAt(next);
        onWidth(held);
        keep(held);
      }}
    />
  );
}
