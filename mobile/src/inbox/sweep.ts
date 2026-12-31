/**
 * The Inbox row's swipe on a touch screen, as the design's gesture contract draws it, kept free of the app's packages so
 * tests read it. The row (./inbox-row.tsx) feeds it each touch; it says how far the row slides, and what letting go does.
 *
 * - Recognition. The list owns vertical travel: a touch that moves more than 6 points down or up before it moves
 *   sideways is the list's, and so is one that is less than 1.35 times as far sideways as down. A swipe starts at 9
 *   points sideways. A swipe that starts within 24 points of the edge it moves away from is the system's.
 * - Reveal. Let go at 32 points, or 18 points flicked faster than 600 points a second, and the row stays open on its
 *   action, which then waits for a tap. A short flick only reveals.
 * - Full swipe. Past 40% of the row's width, bounded to 116-156 points, the row is ready, and letting go does the
 *   action: right opens the row's review (only looking), left dismisses it with Undo. A reversal faster than 400
 *   points a second cancels it.
 * - Reset on a second touch, on the list scrolling, on cancellation, and on a turn to vertical (more than 64 points,
 *   and more than sideways).
 *
 * What it can do is only ever "review" or "dismiss": nothing a swipe does starts work, answers, approves, sends or takes
 * over. Those need a tap on the control that says so.
 */

/** The contract's numbers. */
export const SWEEP = {
  /** Sideways travel that starts a swipe. */
  start: 9,
  /** How many times further sideways than down it must go. */
  bias: 1.35,
  /** Vertical travel, before a swipe started, that gives the touch to the list. */
  vertical: 6,
  /** Vertical travel, after it started, that resets it (when more than the sideways travel). */
  verticalReset: 64,
  /** The strip along each edge that belongs to the system's own back gesture. */
  edge: 24,
  /** Letting go this far reveals the action. */
  reveal: 32,
  /** This far reveals when flicked faster than flickSpeed. */
  flickReveal: 18,
  flickSpeed: 600,
  /** A full swipe: this share of the row's width, between min and max. */
  fullShare: 0.4,
  fullMin: 116,
  fullMax: 156,
  /** A reversal faster than this cancels a full swipe or a reveal. */
  reverseCancel: 400,
  /** A speed read longer ago than this before letting go is no speed at all. */
  speedFresh: 90,
  /** Past the full swipe, the row follows a little and then stops: at most this much more, at this rate. */
  overPull: 30,
  overPullRate: 0.18,
  /** The width of a revealed action, where the row rests open. */
  action: 98,
} as const;

/** One touch, in points from the screen's left and top, at a time in milliseconds. */
export type Touch = { x: number; y: number; t: number };

export type SweepState = {
  x: number;
  y: number;
  /** Where the row rested when the touch began: 0, or open on one side (± the action's width). */
  initial: number;
  canReview: boolean;
  canDismiss: boolean;
  screenWidth: number;
  /** The full-swipe distance for this row. */
  limit: number;
  active: boolean;
  /** The list took the touch, or the gesture was reset: nothing more happens. */
  reset: boolean;
  /** How far the row is drawn from its place, + right, - left. */
  slide: number;
  /** Past the full-swipe distance: letting go now does the action. */
  ready: boolean;
  last: number;
  xLast: number;
  /** Sideways speed, points a second. */
  v: number;
};

/** The full-swipe distance for a row this wide. */
export function fullSwipe(rowWidth: number): number {
  return Math.min(
    SWEEP.fullMax,
    Math.max(SWEEP.fullMin, rowWidth * SWEEP.fullShare),
  );
}

export function sweepBegin(
  touch: Touch,
  row: {
    width: number;
    screenWidth: number;
    canReview: boolean;
    canDismiss: boolean;
    /** Where the row rests now: 0, or open on one side. */
    resting?: number;
  },
): SweepState {
  const initial = row.resting ?? 0;
  return {
    x: touch.x,
    y: touch.y,
    initial,
    canReview: row.canReview,
    canDismiss: row.canDismiss,
    screenWidth: row.screenWidth,
    limit: fullSwipe(row.width),
    active: false,
    reset: false,
    slide: initial,
    ready: false,
    last: touch.t,
    xLast: touch.x,
    v: 0,
  };
}

/** The state after the touch moved. Once reset, it stays reset. */
export function sweepMove(state: SweepState, touch: Touch): SweepState {
  if (state.reset) return state;
  const dx = touch.x - state.x;
  const dy = Math.abs(touch.y - state.y);
  let next = state;
  if (!state.active) {
    // The list's: it went down or up first.
    if (dy > SWEEP.vertical && dy > Math.abs(dx))
      return { ...state, reset: true, slide: 0, ready: false };
    // Not yet a swipe: too little, or too steep.
    if (Math.abs(dx) < SWEEP.start || Math.abs(dx) < SWEEP.bias * dy)
      return state;
    // The system's back gesture owns the edge it moves away from.
    if (
      (dx > 0 && state.x < SWEEP.edge) ||
      (dx < 0 && state.x > state.screenWidth - SWEEP.edge)
    )
      return { ...state, reset: true, slide: 0, ready: false };
    next = { ...state, active: true };
  }
  if (dy > Math.max(SWEEP.verticalReset, Math.abs(dx)))
    return { ...next, reset: true, slide: 0, ready: false };
  const dt = touch.t - next.last;
  if (dt > 0)
    next = {
      ...next,
      v: ((touch.x - next.xLast) * 1000) / dt,
      last: touch.t,
      xLast: touch.x,
    };
  // A row open on one side closes on a drag back, and never goes through to its other side.
  const low = next.initial > 1 || !next.canDismiss ? 0 : -Infinity;
  const high = next.initial < -1 || !next.canReview ? 0 : Infinity;
  const offset = Math.min(high, Math.max(low, next.initial + dx));
  const travel = Math.abs(offset);
  const distance =
    travel <= next.limit
      ? travel
      : next.limit +
        Math.min(SWEEP.overPull, (travel - next.limit) * SWEEP.overPullRate);
  return {
    ...next,
    slide: Math.sign(offset) * distance,
    ready: travel >= next.limit,
  };
}

/** What letting go does. */
export type SweepEnd =
  /** Nothing moved: a tap, which the row's own controls take. */
  | { kind: "none" }
  /** The row goes back to its place. */
  | { kind: "close" }
  /** The row rests open on one side, its action waiting for a tap. */
  | { kind: "reveal"; side: "review" | "dismiss" }
  /** The full swipe: open the review (right), or dismiss with Undo (left). */
  | { kind: "commit"; side: "review" | "dismiss" };

/** Where the row rests after letting go, for an end. */
export function restingFor(end: SweepEnd): number {
  if (end.kind !== "reveal") return 0;
  return end.side === "review" ? SWEEP.action : -SWEEP.action;
}

/**
 * Letting go. `cancelled` is the system taking the touch (the list scrolled, a second finger, the app left): the row
 * goes back, and nothing is done.
 */
export function sweepEnd(
  state: SweepState,
  touch: Touch,
  cancelled = false,
): SweepEnd {
  if (cancelled || state.reset)
    return state.initial ? { kind: "close" } : { kind: "none" };
  if (!state.active)
    return state.initial ? { kind: "close" } : { kind: "none" };
  const v = touch.t - state.last < SWEEP.speedFresh ? state.v : 0;
  const x = state.slide;
  const direction = Math.sign(x);
  const distance = Math.abs(x);
  const speed = direction * v;
  const side = x > 0 ? "review" : "dismiss";
  if (state.ready && speed > -SWEEP.reverseCancel)
    return { kind: "commit", side };
  const reveal =
    speed > -SWEEP.reverseCancel &&
    (distance >= SWEEP.reveal ||
      (distance >= SWEEP.flickReveal && speed > SWEEP.flickSpeed));
  return reveal ? { kind: "reveal", side } : { kind: "close" };
}

/** The only things a swipe ever leads to. */
export type SweepIntent = "review" | "dismiss";

/** What a full swipe asks for, or nothing. A reveal asks for nothing: its action waits for a tap. */
export function intentOf(end: SweepEnd): SweepIntent | null {
  return end.kind === "commit" ? end.side : null;
}

/** A whole gesture, touch by touch, to its end: for the row's tests and anything that replays one. */
export function runSweep(
  row: Parameters<typeof sweepBegin>[1],
  touches: readonly Touch[],
  cancelled = false,
): { end: SweepEnd; state: SweepState } {
  const [first, ...rest] = touches;
  if (!first) throw new Error("a gesture needs a touch");
  let state = sweepBegin(first, row);
  for (const touch of rest) state = sweepMove(state, touch);
  const last = touches.at(-1) ?? first;
  return { end: sweepEnd(state, last, cancelled), state };
}
