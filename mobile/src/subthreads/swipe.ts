/**
 * HOW A ROW TELLS A SWIPE FROM A SCROLL, AND WHAT A SWIPE DOES WHEN THE FINGER LIFTS. Pure rules, the design's gesture
 * contract exactly:
 *
 * - The list owns vertical travel. A swipe starts only after 9 points of sideways travel at least 1.35 times the
 *   vertical, never from the outer 24 points the system's own edge gestures keep.
 * - Released, a swipe reveals its action from 32 points, or from 18 points when it moves faster than 600 points a
 *   second. A short flick only reveals.
 * - A full swipe needs 40% of the row's width, never less than 116 nor more than 156 points. It completes only what can
 *   be taken back (a dismissal with Undo, an inspection). A reversal faster than 400 points a second cancels it.
 * - A row whose action needs a tap (Pin) never completes on a swipe: past the action's width it only stretches.
 *
 * Each function is a worklet, so the gesture runs it on the UI thread; it is plain code under the test runner.
 */

export const SWIPE = {
  /** Sideways travel before a swipe can start. */
  travel: 9,
  /** How much more sideways than vertical the travel must be. */
  bias: 1.35,
  /** Vertical travel that hands the touch to the list before any swipe has started. */
  scroll: 6,
  /** The window's outer edge the system's back and forward gestures keep. */
  edge: 24,
  /** A released swipe reveals its action from here. */
  reveal: 32,
  /** Or from here, when it moves faster than {@link SWIPE.flick}. */
  flickReveal: 18,
  flick: 600,
  /** A reversal faster than this cancels a reveal or a full swipe. */
  reversal: 400,
  /** A full swipe: this share of the row's width, between the two bounds. */
  fullShare: 0.4,
  fullMin: 116,
  fullMax: 156,
  /** How far past its end a row stretches, and how stiffly. */
  stretch: 30,
  stretchRate: 0.18,
} as const;

/** What a touch that has moved is, so far. */
export type Claim = "wait" | "swipe" | "scroll";

/**
 * Whether a touch that started at `startX` in a window `windowWidth` wide and has moved `dx`, `dy` is a swipe, still
 * undecided, or the list's to scroll. A touch that starts in the system's edge, heading off it, is never a swipe.
 */
export function claim(
  dx: number,
  dy: number,
  startX: number,
  windowWidth: number,
): Claim {
  "worklet";
  const across = Math.abs(dx);
  const down = Math.abs(dy);
  if (down > SWIPE.scroll && down > across) return "scroll";
  if (across < SWIPE.travel || across < SWIPE.bias * down) return "wait";
  if (
    (dx > 0 && startX < SWIPE.edge) ||
    (dx < 0 && startX > windowWidth - SWIPE.edge)
  )
    return "scroll";
  return "swipe";
}

/** Whether a swipe under way has turned into a scroll: the finger went down further than 64 points and than across. */
export function abandoned(dx: number, dy: number): boolean {
  "worklet";
  return Math.abs(dy) > Math.max(64, Math.abs(dx));
}

/** How far a full swipe must travel on a row this wide. */
export function fullSwipeDistance(rowWidth: number): number {
  "worklet";
  return Math.min(
    SWIPE.fullMax,
    Math.max(SWIPE.fullMin, rowWidth * SWIPE.fullShare),
  );
}

/**
 * Where the row is drawn for a finger `offset` points along (negative: to the left): up to `max` it follows the
 * finger, past it it stretches a little and no further.
 */
export function stretched(offset: number, max: number): number {
  "worklet";
  const travel = Math.abs(offset);
  const distance =
    travel <= max
      ? travel
      : max + Math.min(SWIPE.stretch, (travel - max) * SWIPE.stretchRate);
  return Math.sign(offset) * distance;
}

/** What a released swipe does. */
export type Release = "commit" | "reveal" | "close";

/**
 * What a swipe released at `offset` (negative: to the left), moving at `velocity` points a second, does. `full` is the
 * full-swipe distance where the row completes on a full swipe, or null where its action needs a tap.
 */
export function release(
  offset: number,
  velocity: number,
  full: number | null,
): Release {
  "worklet";
  const direction = Math.sign(offset);
  const distance = Math.abs(offset);
  // Positive while the finger moves the way the row was pulled; a fast move back cancels.
  const speed = direction * velocity;
  if (speed <= -SWIPE.reversal) return "close";
  if (full !== null && distance >= full) return "commit";
  if (
    distance >= SWIPE.reveal ||
    (distance >= SWIPE.flickReveal && speed > SWIPE.flick)
  )
    return "reveal";
  return "close";
}

/**
 * Where a pin lifted from place `from` lands after the finger moved it `dy` points, among rows of these heights: past
 * the middle of a neighbour, it takes that neighbour's place. Below the last row means last.
 */
export function dropIndex(
  heights: readonly number[],
  from: number,
  dy: number,
): number {
  "worklet";
  let to = from;
  if (dy > 0) {
    let moved = dy;
    for (let index = from + 1; index < heights.length; index++) {
      const half = (heights[index] ?? 0) / 2;
      if (moved < half) break;
      to = index;
      moved -= heights[index] ?? 0;
    }
  } else if (dy < 0) {
    let moved = -dy;
    for (let index = from - 1; index >= 0; index--) {
      const half = (heights[index] ?? 0) / 2;
      if (moved < half) break;
      to = index;
      moved -= heights[index] ?? 0;
    }
  }
  return to;
}

/** How far a neighbouring pin steps aside while the pin lifted from `from` hovers over place `to`. */
export function yieldOffset(
  index: number,
  from: number,
  to: number,
  liftedHeight: number,
): number {
  "worklet";
  if (index === from) return 0;
  if (from < to && index > from && index <= to) return -liftedHeight;
  if (from > to && index < from && index >= to) return liftedHeight;
  return 0;
}
