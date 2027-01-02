/**
 * THE RULES OF A PHONE LIST ROW'S SWIPE: when a finger's movement is a swipe, how far the row
 * follows it, and what letting go does. Pure, so a test holds every number to the design's.
 *
 * The design's rules (prototype `reading` module, 20401-20466; HANDOFF "Gesture contract"):
 * - vertical travel belongs to the list: more than 6px down or up, and more down than across, and
 *   it is not a swipe;
 * - a swipe needs 9px across, and 1.35 times more across than down;
 * - a swipe that starts within 24px of the screen's edge, moving away from it, is left to the
 *   system's own Back gesture;
 * - once swiping, more than max(64px, the distance across) down ends it;
 * - a reveal: 32px, or 18px when the finger is moving faster than 600px/s; a finger moving back
 *   faster than 400px/s reveals nothing;
 * - a full swipe (Inbox rows only): 40% of the row's width, never less than 116px nor more than
 *   156px; let go past it, and not moving back faster than 400px/s, and its action runs;
 * - past the limit the row follows at 0.18 of the finger, at most 30px more;
 * - the finger's speed counts only if it moved in the last 90ms;
 * - the row settles on a spring: stiffness 790, damping 51, mass 0.83, starting at the finger's
 *   speed held within 1000px/s.
 */

/** A subthread's Pin or Unpin (px). */
export const PIN_ACTION_WIDTH = 84;
/** An Inbox row's review action and Dismiss (px). */
export const REVIEW_ACTION_WIDTH = 98;

/** A start this close to either edge of the screen, moving away from it, is the system's (px). */
export const SYSTEM_EDGE = 24;
/** Down (or up) travel past this, and more than across, is a scroll (px). */
export const VERTICAL_ABORT = 6;
/** Across travel before a swipe can start (px). */
export const HORIZONTAL_START = 9;
/** How much more across than down a swipe must be. */
export const HORIZONTAL_BIAS = 1.35;
/** Once swiping, down travel past the larger of this and the travel across ends it (px). */
export const MID_DRAG_ABORT = 64;

/** Let go this far out, a row reveals its action (px). */
export const REVEAL_DISTANCE = 32;
/** A flick this far out reveals it too (px)... */
export const FLICK_DISTANCE = 18;
/** ...when the finger moves faster than this (px/s). */
export const FLICK_SPEED = 600;
/** A finger moving back faster than this (px/s, as a negative) reveals and commits nothing. */
export const CANCEL_SPEED = -400;
/** The finger's speed counts only if it moved this recently before lifting (ms). */
export const VELOCITY_WINDOW_MS = 90;

/** The full swipe's share of the row's width, and its floor and ceiling (px). */
export const FULL_SWIPE_SHARE = 0.4;
export const FULL_SWIPE_MIN = 116;
export const FULL_SWIPE_MAX = 156;
/** Past its limit the row follows the finger at this rate... */
export const RUBBER_BAND = 0.18;
/** ...and at most this much further (px). */
export const RUBBER_BAND_MAX = 30;

/** Holding a row this long opens its preview (ms)... */
export const LONG_PRESS_MS = 455;
/** ...unless the finger moves more than this first (px). */
export const LONG_PRESS_SLOP = 7;
/** A page zoomed further than this from 1 keeps its swipes for panning. */
export const ZOOM_TOLERANCE = 0.02;

/** The spring a row settles on. */
export const SWIPE_SPRING = { stiffness: 790, damping: 51, mass: 0.83 };
/** The finger's speed the spring starts from is held within this (px/s). */
export const SPRING_VELOCITY_LIMIT = 1000;

const clamp = (min: number, max: number, value: number) =>
  Math.min(max, Math.max(min, value));

/** How far an Inbox row must travel for a full swipe, for a row this wide (px). */
export function fullSwipeLimit(rowWidth: number): number {
  return clamp(FULL_SWIPE_MIN, FULL_SWIPE_MAX, rowWidth * FULL_SWIPE_SHARE);
}

/**
 * Before a swipe has started: whether the finger's travel so far starts one, is the list's (or the
 * system's), or can't tell yet.
 */
export function recognise(input: {
  /** Travel across since the finger went down (px; right is positive). */
  dx: number;
  /** Travel down or up since the finger went down (px). */
  dy: number;
  /** Where the finger went down, from the screen's left (px). */
  startX: number;
  /** The window's width (px). */
  viewportWidth: number;
}): "wait" | "abort" | "swipe" {
  const dy = Math.abs(input.dy);
  const across = Math.abs(input.dx);
  if (dy > VERTICAL_ABORT && dy > across) return "abort";
  if (across < HORIZONTAL_START || across < HORIZONTAL_BIAS * dy) return "wait";
  if (
    (input.dx > 0 && input.startX < SYSTEM_EDGE) ||
    (input.dx < 0 && input.startX > input.viewportWidth - SYSTEM_EDGE)
  )
    return "abort";
  return "swipe";
}

/** Once swiping, whether the finger has gone so far down (or up) that the list takes it back. */
export function midDragAborts(dx: number, dy: number): boolean {
  return Math.abs(dy) > Math.max(MID_DRAG_ABORT, Math.abs(dx));
}

/**
 * Where the finger puts the row, before the limit's rubber band (px; right is positive). A row
 * opened on one side only closes when dragged back: it never passes through to the other side. A
 * row with no action on its left can't be pulled right.
 */
export function dragOffset(input: {
  /** Where the row was when the finger went down. */
  initial: number;
  dx: number;
  /** The row has an action revealed by a right swipe. */
  hasStart: boolean;
}): number {
  const { initial, dx, hasStart } = input;
  return clamp(
    initial > 1 ? 0 : -Infinity,
    !hasStart || initial < -1 ? 0 : Infinity,
    initial + dx,
  );
}

/** How far the row is drawn for this travel, given its limit: rubber-banded past it (px). */
export function rubberBand(travel: number, max: number): number {
  return travel <= max
    ? travel
    : max + Math.min(RUBBER_BAND_MAX, (travel - max) * RUBBER_BAND);
}

/** The finger's speed at release: only if it moved within the last 90ms (px/s). */
export function releaseVelocity(
  velocity: number,
  sinceLastMoveMs: number,
): number {
  return sinceLastMoveMs < VELOCITY_WINDOW_MS ? velocity : 0;
}

export type ReleaseResult =
  /** Run the action on the side the row went to (a full swipe). */
  | { kind: "perform"; side: "start" | "end" }
  /** Leave the action on that side showing, for a tap. */
  | { kind: "reveal"; side: "start" | "end" }
  | { kind: "close" };

/**
 * What letting go does.
 *
 * @param offset Where the row is drawn (px; right is positive).
 * @param velocity The finger's speed across at release, after `releaseVelocity` (px/s).
 * @param ready The row is past its full-swipe limit (never for a subthread's Pin).
 */
export function releaseResult(input: {
  offset: number;
  velocity: number;
  ready: boolean;
}): ReleaseResult {
  const direction = Math.sign(input.offset);
  const distance = Math.abs(input.offset);
  // Positive when the finger moves the way the row went, negative when it moves back.
  const speed = direction * input.velocity;
  const side = direction > 0 ? "start" : "end";
  if (input.ready && direction && speed > CANCEL_SPEED)
    return { kind: "perform", side };
  const reveal =
    direction !== 0 &&
    speed > CANCEL_SPEED &&
    (distance >= REVEAL_DISTANCE ||
      (distance >= FLICK_DISTANCE && speed > FLICK_SPEED));
  return reveal ? { kind: "reveal", side } : { kind: "close" };
}

/** The finger's speed handed to the settling spring (px/s). */
export function springVelocity(velocity: number): number {
  return clamp(-SPRING_VELOCITY_LIMIT, SPRING_VELOCITY_LIMIT, velocity);
}
