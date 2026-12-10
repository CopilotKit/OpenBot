import { motion, useReducedMotion } from "motion/react";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { usePanelRef } from "react-resizable-panels";
import { IconX } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { EASE_OUT } from "@/lib/motion";

/**
 * A main pane with details beside it when there is room, or in a sheet on narrow windows.
 *
 * The open/closed state belongs to the caller, in practice a search parameter, so opening a detail
 * is a real navigation: it survives a reload, it can be linked to, and Back closes it.
 *
 * BESIDE THE MAIN PANE, THE TWO ARE RESIZABLE PANELS (shadcn's Resizable, on react-resizable-panels):
 * the line between them drags, and both reflow as it moves. It is a WAI-ARIA window splitter, so
 * Tab reaches it and the arrows, Home and End move it. A double-click puts the pane back at its own
 * width, as VS Code's and Cursor's dividers do. The pointer is captured while it drags, so a drag
 * over an artifact's frame is not lost to it. The main pane keeps `MIN_MAIN_WIDTH` and the pane
 * `MIN_DETAIL_WIDTH`. The width a person chose is kept per kind of pane (`detailWidthKey`), in this
 * browser, across reloads; the pane keeps that width in pixels as the window changes, and the main
 * pane takes the difference.
 *
 * The pane eases open and shut by width with its content laid out at its open width, so the content
 * is laid out once and the pane reveals it. While it is dragged, nothing eases.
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

/**
 * Where a width the person dragged a pane to is kept: one per kind of pane, told apart by the width it opens at
 * (the Computer's, an artifact's or a canvas's, a profile's), so widening the Computer to watch a page does not also
 * widen every artifact.
 */
export function detailWidthKey(detailWidth: number): string {
  return `openbot-detail-width:${detailWidth}`;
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

function keepWidth(key: string, pixels: number) {
  try {
    window.localStorage.setItem(key, String(Math.round(pixels)));
  } catch {
    // Storage refused (a private window's quota): the width holds until the page is reloaded.
  }
}

function forgetWidth(key: string) {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Storage refused: nothing was kept.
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
  const group = useRef<HTMLDivElement>(null);
  const pane = usePanelRef();
  const [overlay, setOverlay] = useState(true);
  /** The width the main pane and the detail share. */
  const [room, setRoom] = useState(0);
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

  const key = detailWidthKey(detailWidth);
  const paneId = `detail-${detailWidth}`;
  const beside = open && !overlay;
  /*
   * The pane's width belongs to the library, open or shut: shut, the pane is drawn at nothing over the width it keeps
   * and the main pane at the whole of it (`data-shut`; the library's panels grow by shares of one), so it opens again
   * at the width it had. It opens at the width kept for its kind, else at the kind's own width.
   */
  // biome-ignore lint/correctness/useExhaustiveDependencies: read once for each kind of pane, as it is placed.
  const opensAt = useMemo(() => storedWidth(key) ?? detailWidth, [key]);
  /** The pane's width in pixels, as the library last laid it out, open or shut, for this kind of pane. */
  const [laidOut, setLaidOut] = useState({ key, width: opensAt });
  const paneWidth = laidOut.key === key ? laidOut.width : opensAt;
  const setPaneWidth = (width: number) => setLaidOut({ key, width });
  /*
   * Opened or shut after the page was first laid out, the pane eases by width (`data-easing`), its content laid out
   * at the pane's open width so it is laid out once, and clipped as the pane moves. The page as it loads, a drag and
   * a window that changes size never ease.
   */
  const [shown, setShown] = useState({ beside, measured: room > 0 });
  const [easing, setEasing] = useState(false);
  if (shown.beside !== beside || shown.measured !== room > 0) {
    setShown({ beside, measured: room > 0 });
    if (shown.measured && shown.beside !== beside && !shouldReduceMotion)
      setEasing(true);
  }
  useEffect(() => {
    if (!easing) return;
    const done = window.setTimeout(
      () => setEasing(false),
      ANIMATION_DURATION_SECONDS * 1000,
    );
    return () => window.clearTimeout(done);
  }, [easing]);

  return (
    <div ref={container} className="flex h-full min-h-0">
      <ResizablePanelGroup
        elementRef={group}
        orientation="horizontal"
        data-easing={easing ? "" : undefined}
        data-shut={beside ? undefined : ""}
        className="min-h-0 data-easing:[&>[data-panel]]:transition-[flex-grow] data-easing:[&>[data-panel]]:duration-300 data-easing:[&>[data-panel]]:ease-[cubic-bezier(0.23,1,0.32,1)] data-shut:[&>[data-panel]:first-child]:grow! data-shut:[&>[data-panel]:last-child]:grow-0!"
        onLayoutChanged={(layout, meta) => {
          // From the layout it moved to, in hundredths of the group: the pane itself is drawn at it a moment later.
          const share = layout[paneId];
          const across = group.current?.offsetWidth;
          if (share === undefined || !across) return;
          const pixels = (share / 100) * across;
          if (pixels < MIN_DETAIL_WIDTH) return;
          setPaneWidth(pixels);
          // Kept only when the person moved it: not when it opened, or the window changed.
          if (meta.isUserInteraction) keepWidth(key, pixels);
        }}
      >
        <ResizablePanel
          id="main"
          minSize={MIN_MAIN_WIDTH}
          className="flex min-w-0 flex-col"
          style={{ overflow: "visible" }}
        >
          {children}
        </ResizablePanel>
        <ResizableHandle
          aria-label="Resize the panel"
          title="Drag to resize"
          // Shut, it is not drawn, so nothing tabs to it.
          disabled={!beside}
          /*
           * A double-click puts the pane back at its kind's own width and forgets the one kept, as VS Code's and
           * Cursor's dividers do. Not the library's own, which goes back to the width the pane opened at.
           */
          disableDoubleClick
          onDoubleClick={() => {
            pane.current?.resize(`${detailWidth}px`);
            forgetWidth(key);
          }}
          // Laid over the pane's own left edge, which draws the line as it always has, so the handle takes no room.
          className="-mr-px bg-transparent after:w-1 after:transition-colors data-[separator=active]:after:bg-ring data-[separator=disabled]:hidden data-[separator=hover]:after:bg-ring data-[separator=hover]:after:delay-300"
        />
        <ResizablePanel
          // A panel of its own for each kind of pane, placed at the width kept for that kind.
          id={paneId}
          key={paneId}
          panelRef={pane}
          defaultSize={`${opensAt}px`}
          minSize={MIN_DETAIL_WIDTH}
          groupResizeBehavior="preserve-pixel-size"
          style={{ overflow: "hidden" }}
        >
          <div
            className="flex h-full flex-col bg-card border-l border-border"
            data-slot="detail-pane"
            // Shut, nothing in it is reached by Tab or a screen reader while it eases away.
            inert={!beside}
            style={{ width: easing ? paneWidth : "100%" }}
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
            {beside ? (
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
        </ResizablePanel>
      </ResizablePanelGroup>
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
      ) : null}
    </div>
  );
}
