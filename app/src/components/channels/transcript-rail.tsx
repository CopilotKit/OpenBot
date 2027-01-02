import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";
import { useVirtualizer } from "@tanstack/react-virtual";
import { memo, useEffect, useLayoutEffect, useRef } from "react";
import { useFocusBand } from "@/hooks/use-focus-band";
import { SCROLL_ROOT, useScrollParent } from "@/hooks/use-scroll-parent";
import { cn } from "@/lib/utils";
import type { Turn } from "./transcript-turns";
import { useTranscriptIndex } from "./transcript-window";

type RailProps = {
  redesign?: boolean;
  turns: readonly Turn[];
  /** The id of the turn being read. */
  active: string | null;
  onJump: (turn: Turn) => void;
};

function sameTurn(a: Turn, b: Turn): boolean {
  return (
    a.id === b.id &&
    a.index === b.index &&
    a.prompt === b.prompt &&
    a.reply === b.reply
  );
}

/**
 * The transcript re-renders on every streamed chunk and rebuilds its turns each time; the rail
 * redraws only when what it shows has changed, and then only the marks that did.
 */
export function sameRail(a: RailProps, b: RailProps): boolean {
  return (
    a.redesign === b.redesign &&
    a.active === b.active &&
    a.onJump === b.onJump &&
    a.turns.length === b.turns.length &&
    a.turns.every((turn, index) => {
      const other = b.turns[index];
      return other !== undefined && sameTurn(turn, other);
    })
  );
}

/**
 * THE FEWEST TURNS A RAIL IS DRAWN FOR: THREE.
 *
 * Two marks are 12px apart, one drawn at full length in `foreground` and the other short and faint,
 * so a rail of two reads as one stray dash in the margin, beside whatever happens to sit at the
 * middle of the view (an end-to-end run for 1.2.15 found it beside a turn's folded steps). It was
 * found twice before, and each time one case of it was taken away: a conversation whose turns are
 * all in view (`allInView` in chat-transcript.tsx), and a question's answer counted as a turn
 * (`turnsOf`). A two-turn conversation taller than the view still drew it. With two turns there is
 * one place to go, the turn above, and scrolling is the way there; from three, the rail is a list of
 * places, and its marks read as one.
 */
export const RAIL_FROM_TURNS = 3;

/**
 * A rail in the margin beside a conversation: a mark per turn, the one being read drawn longer.
 * Hovering or focusing a mark previews its turn — what the person sent, and the start of the
 * reply — and choosing it goes there.
 *
 * Only where the margin is wide enough to hold it clear of the messages (`@4xl` of the scroller,
 * 896px: the transcript's 768px `max-w-3xl` column, and 64px either side for the marks and a gap
 * after them), and only once there are `RAIL_FROM_TURNS` turns to move between.
 *
 * IN THE RIGHT MARGIN, BESIDE THE SCROLLBAR, where ChatGPT draws its own marks for a long chat's
 * prompts (its community's reports of the rail on the right, Aug 2026). In the left margin, against
 * the list of conversations, three short dashes read as a stray mark beside whatever turn sat at
 * the middle of the view (staging key loop, 14 Dec 2026). Clear of the scroller's thin scrollbar.
 */
export const TranscriptRail = memo(function TranscriptRail({
  redesign,
  turns,
  active,
  onJump,
}: RailProps) {
  const listRef = useRef<HTMLOListElement | null>(null);

  /* A long conversation's rail scrolls; keep the current mark on it. */
  useEffect(() => {
    if (active === null) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-turn="${CSS.escape(active)}"]`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [active]);

  if (turns.length < RAIL_FROM_TURNS) return null;

  return (
    <nav
      aria-label="Turns"
      className="pointer-events-none absolute inset-y-0 right-4 z-10 hidden items-center @4xl:flex"
    >
      {redesign && turns.length > 60 ? (
        <LongRail turns={turns} active={active} onJump={onJump} />
      ) : (
        <ol
          className="pointer-events-auto flex max-h-[min(60vh,32rem)] flex-col overflow-y-auto py-2 [scrollbar-width:none]"
          ref={listRef}
        >
          {turns.map((turn) => (
            <li key={turn.id}>
              <RailMark
                current={turn.id === active}
                onJump={onJump}
                turn={turn}
              />
            </li>
          ))}
        </ol>
      )}
    </nav>
  );
}, sameRail);

/** A mark and its preview per turn otherwise grow as fast as the transcript itself. */
function LongRail({ turns, active, onJump }: RailProps) {
  const list = useRef<HTMLOListElement | null>(null);
  const scroller = useScrollParent(list);
  const { rangeExtractor, focusProps } = useFocusBand(8);
  const { getItemKey, positions } = useTranscriptIndex(turns);
  const marks = useVirtualizer({
    count: turns.length,
    getScrollElement: () => scroller,
    getItemKey,
    estimateSize: () => 12, // The mark's h-3.
    overscan: 8,
    paddingStart: 8,
    paddingEnd: 8,
    rangeExtractor,
  });
  const index = active === null ? -1 : (positions.get(active) ?? -1);
  const height = marks.scrollRect?.height;
  useLayoutEffect(() => {
    // A phone has no rail. Find the current mark when a wider view shows it again.
    if (height && index >= 0) marks.scrollToIndex(index, { align: "auto" });
  }, [marks, index, height]);
  return (
    <div
      {...SCROLL_ROOT}
      className="pointer-events-auto max-h-[min(60vh,32rem)] overflow-y-auto [scrollbar-width:none]"
    >
      <ol
        ref={list}
        {...focusProps}
        className="relative w-8"
        style={{ height: marks.getTotalSize() }}
      >
        {marks.getVirtualItems().map((mark) => {
          const turn = turns[mark.index];
          if (!turn) return null;
          return (
            <li
              key={turn.id}
              data-index={mark.index}
              aria-setsize={turns.length}
              aria-posinset={mark.index + 1}
              className="absolute inset-x-0"
              style={{ top: mark.start }}
            >
              <RailMark
                current={turn.id === active}
                onJump={onJump}
                turn={turn}
              />
            </li>
          );
        })}
      </ol>
    </div>
  );
}

const RailMark = memo(function RailMark({
  turn,
  current,
  onJump,
}: {
  turn: Turn;
  current: boolean;
  onJump: (turn: Turn) => void;
}) {
  return (
    <TooltipPrimitive.Root>
      <TooltipPrimitive.Trigger
        aria-current={current ? "true" : undefined}
        aria-label={turn.prompt}
        className="group flex h-3 w-8 cursor-pointer items-center justify-end rounded-sm px-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
        data-slot="rail-mark"
        data-turn={turn.id}
        delay={0}
        onClick={() => onJump(turn)}
      >
        <span
          className={cn(
            // Grown with `scale`, not `width`, so running a pointer down the rail lays nothing out.
            "h-0.5 w-4 origin-right rounded-full transition-[scale,background-color] duration-150 motion-reduce:transition-none",
            current
              ? "bg-foreground"
              : "scale-x-[0.625] bg-muted-foreground/40 group-hover:scale-x-100 group-hover:bg-muted-foreground group-focus-visible:scale-x-100",
          )}
        />
      </TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Positioner
          align="center"
          className="isolate z-50"
          side="left"
          sideOffset={8}
        >
          <TooltipPrimitive.Popup
            className="w-80 origin-(--transform-origin) rounded-xl border bg-popover p-4 text-popover-foreground shadow-lg data-closed:animate-out data-closed:fade-out-0 data-open:animate-in data-open:fade-in-0 motion-reduce:animate-none"
            data-slot="rail-preview"
          >
            <p className="truncate font-medium text-sm">{turn.prompt}</p>
            {turn.reply ? (
              <p className="mt-1 line-clamp-3 text-muted-foreground text-sm">
                {turn.reply}
              </p>
            ) : null}
          </TooltipPrimitive.Popup>
        </TooltipPrimitive.Positioner>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}, sameMark);

function sameMark(
  a: { turn: Turn; current: boolean; onJump: (turn: Turn) => void },
  b: { turn: Turn; current: boolean; onJump: (turn: Turn) => void },
): boolean {
  return (
    a.current === b.current && a.onJump === b.onJump && sameTurn(a.turn, b.turn)
  );
}
