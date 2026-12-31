/**
 * THE NUMBERS BEHIND REORDERING BOTS ON THE PHONE: when a held grip lifts, where a drop lands, how far neighbours
 * part, how fast the list scrolls at its edge, and where each row settles. Pure, so a fast test holds them; the
 * gesture that uses them is ./bots-list.tsx. Each function is a worklet too, so the hit test runs on the UI thread
 * with the finger, one transform a frame.
 *
 * The design's values (the handoff's gesture contract and its rail's drag): the grip always sorts on touch; one lifted
 * preview and one insertion gap; neighbours yield after about 155 ms of steady aim, a whole group's place after
 * about 105 ms; a release uses the current hit at once and never moves twice; below the last row always means the end.
 * The values shared with the web app's rail (app/src/lib/sidebar-layout/drag-maths.ts) are its own; the parity test in
 * tests/rail-order.test.ts holds them together.
 */

export const clamp = (min: number, max: number, value: number) => {
  "worklet";
  return value > max ? max : value < min ? min : value;
};

/** How far a finger travels on a grip before it lifts the row. */
export const LIFT_TOUCH = 7;

/** How long after a drag a tap is swallowed, so it can't land on a row the list moved under it. */
export const SWALLOW_TAP_MS = 475;

/** How long the list waits before showing what a drop would do. A release uses the hit at once. */
export const PREVIEW_DELAY_MS = {
  pair: 76,
  sort: 155,
  block: 105,
  join: 76,
  exit: 0,
} as const;

/** How far the aim may wander, on a phone, before a shown preview starts over. */
export const AIM_STICKINESS = 9;

/** How far neighbours part, on a phone, to leave a landing gap, nearest first. */
export const GAP = { phone: 17, falloff: [1, 0.52, 0.19] } as const;

/** The settle's spring, and how long it may run: longer for a longer way, within limits; a group lands together. */
export const SETTLE_SPRING = {
  stiffness: 525,
  damping: 45,
  mass: 0.92,
  velocity: 550,
} as const;

export function railSettleDuration(distance: number, carried: boolean): number {
  "worklet";
  return carried ? 284 : clamp(220, 330, 220 + Math.abs(distance) * 0.5);
}

/** A row's resting box in the list's content, measured once when a drag lifts and never again during it. */
export type Slot = { y: number; h: number; mid: number; bottom: number };

export function slot(y: number, h: number): Slot {
  "worklet";
  return { y, h, mid: y + h / 2, bottom: y + h };
}

/** A row as the hit test sees it. */
export type RailSlot = Slot & {
  i: number;
  /** A Bot's id, or a group heading's id. */
  bot?: string;
  group?: string;
  /** The section the row is in: a group's id, or "other" for the top level (the web rail's name for it). */
  section: string;
};

export type RailHit =
  | { kind: "pair"; item: RailSlot }
  | { kind: "join"; item: RailSlot; group: string }
  | { kind: "sort"; item: RailSlot; before: boolean; outside?: boolean };

/** The pair zone around an orb's centre: dropping inside it makes a group (never from a phone's grip). */
export function pairRadius(rowHeight: number, phone: boolean): number {
  "worklet";
  return Math.min(phone ? 14 : 15, rowHeight * 0.3);
}

/**
 * What a Bot held at `y` would do. A group heading takes the Bot in; elsewhere it sorts before or after the row under
 * it; on a phone, below the last row, a Bot from a group goes out to the end. Nothing when it would land where it
 * started. (The web app's own; `sortOnly` is always true for a phone's grip, so it never pairs.)
 */
export function railLocate(
  slots: readonly RailSlot[],
  start: RailSlot,
  y: number,
  options: {
    phone: boolean;
    sortOnly: boolean;
    paired?: RailSlot;
    endY: number;
  },
): RailHit | undefined {
  "worklet";
  let item = slots[slots.length - 1] as RailSlot;
  for (const s of slots)
    if (y <= s.bottom + 1) {
      item = s;
      break;
    }
  if (
    options.phone &&
    y >= options.endY &&
    (item.group || (item.section && item.section !== "other"))
  )
    return { kind: "sort", item, before: false, outside: true };
  if (item === start) return undefined;
  if (item.group)
    return item.group !== start.section
      ? { kind: "join", item, group: item.group }
      : undefined;
  const d = Math.abs(y - item.mid);
  const radius = pairRadius(item.h, options.phone);
  if (!options.sortOnly && d <= radius + (options.paired === item ? 3 : 0))
    return { kind: "pair", item };
  const before = options.sortOnly && d < 6 ? item.i < start.i : y < item.mid;
  if (
    item.section === start.section &&
    item.i + (before ? 0 : 1) === start.i + (item.i > start.i ? 1 : 0)
  )
    return undefined;
  return { kind: "sort", item, before };
}

/**
 * How far the list scrolls this frame while a row is held near its edge: 48px zones on a phone, faster the deeper in,
 * at least a whole point so a live drag never rounds to a stop. Negative scrolls up.
 */
export function railEdgeScroll(
  y: number,
  box: { top: number; bottom: number },
  dt: number,
  phone = true,
): number {
  "worklet";
  const edge = phone ? 48 : 32;
  const distance =
    y - box.top < edge
      ? Math.min(0, y - box.top - edge)
      : Math.max(0, y - box.bottom + edge);
  if (!distance || y < box.top - 10 || y > box.bottom + 10) return 0;
  const speed =
    Math.sign(distance) *
    Math.min(1, Math.abs(distance) / edge) ** 2 *
    clamp(1, 34, dt) *
    0.55;
  return Math.abs(speed) > 0.4
    ? Math.sign(speed) * Math.max(1, Math.round(Math.abs(speed)))
    : 0;
}

/** Where a hit opens the gap: the index of the row the dragged one would go before, or -1 for no gap. */
export function gapAt(hit: RailHit | undefined, count: number): number {
  "worklet";
  if (hit?.kind !== "sort") return -1;
  if (hit.outside) return count;
  return hit.item.i + (hit.before ? 0 : 1);
}

/**
 * How far row `i` stands aside while the gap is at `gap` (a row index, or -1 for none): the three nearest on each side
 * part, nearest most. The lifted row (`from`) keeps its slot: no list reflow during a drag.
 */
export function gapShift(i: number, from: number, gap: number): number {
  "worklet";
  if (gap < 0 || i === from) return 0;
  const above = i < gap;
  const d = above ? gap - 1 - i : i - gap;
  const fall = GAP.falloff[d];
  if (fall === undefined) return 0;
  return (above ? -1 : 1) * GAP.phone * fall;
}

/**
 * Where each row settles on a release that opens the gap at `gap`: the lifted row to its new place, and the rows it
 * passed one row-height the other way, so each lands on the slot the new order gives it before the list is redrawn.
 */
export function settleShift(
  i: number,
  from: number,
  gap: number,
  slots: readonly Slot[],
): number {
  "worklet";
  const start = slots[from] as Slot;
  if (gap < 0) return 0;
  if (gap > from + 1) {
    // Moving down: the rows between move up by the lifted row's height.
    if (i === from) return (slots[gap - 1] as Slot).bottom - start.h - start.y;
    return i > from && i < gap ? -start.h : 0;
  }
  if (gap < from) {
    if (i === from) return (slots[gap] as Slot).y - start.y;
    return i >= gap && i < from ? start.h : 0;
  }
  return 0;
}

/** A top-level place as a dragged group sees it: a loose Bot's row, or a group's heading and its rows. */
export type UnitSlot = Slot & { i: number; first: number; last: number };

/**
 * Where a group held at `y` would go among the top-level places: the index of the place it would go before (the
 * count for the end). Null when it would stay where it is.
 */
export function unitTarget(
  units: readonly UnitSlot[],
  from: number,
  y: number,
): number | null {
  "worklet";
  let to = units.length;
  for (const unit of units)
    if (unit.i !== from && y < unit.mid) {
      to = unit.i;
      break;
    }
  return to === from || to === from + 1 ? null : to;
}

/**
 * How far place `i` stands aside, or settles, while a group from `from` would go before `to`: the places it passes
 * move one block the other way, and the group itself to the room they leave.
 */
export function unitShift(
  i: number,
  from: number,
  to: number | null,
  units: readonly UnitSlot[],
): number {
  "worklet";
  if (to === null) return 0;
  const block = units[from] as UnitSlot;
  if (to > from) {
    if (i === from) return (units[to - 1] as UnitSlot).bottom - block.bottom;
    return i > from && i < to ? -block.h : 0;
  }
  if (i === from) return (units[to] as UnitSlot).y - block.y;
  return i >= to && i < from ? block.h : 0;
}
