import { spring } from "motion";

/**
 * THE NUMBERS BEHIND DRAGGING IN THE SIDEBAR: when a drag lifts, where a drop lands, how fast the
 * list scrolls at its edge, and how a row settles. Pure, so they are held by a fast test; the
 * pointer handling that uses them lives with the rail and the list.
 */

export const clamp = (min: number, max: number, value: number) =>
  Math.min(max, Math.max(min, value));

/** How far a pointer travels before a press becomes a drag. */
export const LIFT = {
  /** A pinned subthread. */
  pin: 5,
  /** A Bot in the rail: a finger needs more room than a mouse. */
  railTouch: 7,
  railMouse: 4,
} as const;

/** How long after a drag a click is swallowed, so it can't land on a row the list moved under it. */
export const SWALLOW_CLICK_MS = { pin: 550, rail: 475 } as const;

/** How long the rail waits before showing what a drop would do. A release uses the hit at once. */
export const PREVIEW_DELAY_MS = {
  pair: 76,
  sort: 155,
  block: 105,
  join: 76,
  exit: 0,
} as const;

/** A row's resting box, measured once when a drag lifts and never again during it. */
export type Slot = { y: number; h: number; mid: number; bottom: number };

export function slot(y: number, h: number): Slot {
  return { y, h, mid: y + h / 2, bottom: y + h };
}

/**
 * PINNED SUBTHREADS. Where the dragged row would land, from its top edge (`next`), and how far each
 * other row moves aside: neighbours give way at their midpoints.
 */
export function pinTarget(
  slots: readonly Slot[],
  from: number,
  next: number,
): { to: number; shifts: number[] } {
  const start = slots[from] as Slot;
  let i = from;
  if (next > start.y)
    while (i + 1 < slots.length && next + start.h > (slots[i + 1] as Slot).mid)
      i++;
  if (next < start.y) while (i > 0 && next < (slots[i - 1] as Slot).mid) i--;
  const shifts = slots.map((_, j) => {
    if (j === from) return 0;
    if (from < j && j <= i) return start.y - (slots[from + 1] as Slot).y;
    if (i <= j && j < from) {
      const above = slots[from - 1] as Slot;
      return start.y + start.h - above.y - above.h;
    }
    return 0;
  });
  return { to: i, shifts };
}

/** Whether a pinned row let go here is a drop: on the list, give or take a few pixels. */
export function pinDropValid(
  x: number,
  y: number,
  local: number,
  list: { left: number; right: number },
  visible: { top: number; bottom: number },
  slots: readonly Slot[],
): boolean {
  const first = slots[0] as Slot;
  const last = slots[slots.length - 1] as Slot;
  return (
    x >= list.left - 8 &&
    x <= list.right + 8 &&
    local >= first.y - 6 &&
    local <= last.bottom + 6 &&
    y >= visible.top - 6 &&
    y <= visible.bottom + 6
  );
}

/**
 * How far the subthread list scrolls this frame while a pin is held near its edge: 34px zones,
 * faster the deeper in, repeated while the finger rests. Negative scrolls up.
 */
export function pinEdgeScroll(
  y: number,
  box: { top: number; bottom: number },
  dt: number,
): number {
  const step = clamp(0, 34, dt);
  const amount =
    clamp(-1, 0, (y - box.top - 34) / 34) +
    clamp(0, 1, (y - box.bottom + 34) / 34);
  return Math.sign(amount) * step * 0.52 * amount ** 2;
}

/**
 * How far the rail scrolls this frame while a Bot is held near its edge: 32px zones on a desktop,
 * 48px on a phone, at least a whole pixel so WebKit never rounds a live drag to a stop.
 */
export function railEdgeScroll(
  y: number,
  box: { top: number; bottom: number },
  dt: number,
  phone: boolean,
): number {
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

/** The pair zone around an orb's centre: dropping inside it makes a group. */
export function pairRadius(rowHeight: number, phone: boolean): number {
  return Math.min(phone ? 14 : 15, rowHeight * 0.3);
}

/** How far the aim may wander before a shown preview starts over. */
export const AIM_STICKINESS = { phone: 9, desktop: 6 } as const;

/** How far neighbours part to leave a landing gap, nearest first. */
export const GAP = {
  desktop: 13,
  phone: 17,
  falloff: [1, 0.52, 0.19],
} as const;

/** A rail row as the hit test sees it. */
export type RailSlot = Slot & {
  i: number;
  /** A Bot's id, or a group heading's id. */
  bot?: string;
  group?: string;
  /** The section the row is in: a group's id, or "other". */
  section: string;
};

export type RailHit =
  | { kind: "pair"; item: RailSlot }
  | { kind: "join"; item: RailSlot; group: string }
  | { kind: "sort"; item: RailSlot; before: boolean; outside?: boolean };

/**
 * What a Bot held at `y` would do. The centre of another loose Bot's orb gets first refusal (pair,
 * with a few pixels of extra play once shown); a group heading takes the Bot in; elsewhere it sorts
 * before or after the row under it. Nothing when it would land where it started.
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
  const item =
    slots.find((s) => y <= s.bottom + 1) ??
    (slots[slots.length - 1] as RailSlot);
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

/** How long a rail row's settle runs: longer for a longer way, within limits; a group lands together. */
export function railSettleDuration(distance: number, carried: boolean): number {
  return carried ? 284 : clamp(220, 330, 220 + Math.abs(distance) * 0.5);
}

/**
 * A rail row's settle from `distance` back to rest, sampled to 25 keyframes for the compositor.
 * The dragged row keeps its release speed, within limits.
 */
export function railSettleFrames(
  distance: number,
  velocity: number,
  carried = false,
): { duration: number; frames: number[] } {
  const duration = railSettleDuration(distance, carried);
  const path = spring({
    keyframes: [distance, 0],
    velocity: clamp(-550, 550, velocity),
    stiffness: 525,
    damping: 45,
    mass: 0.92,
  });
  const frames = Array.from({ length: 25 }, (_, i) =>
    i === 24 ? 0 : path.next((i * duration) / 24).value,
  );
  return { duration, frames };
}

/** A pinned row's settle, followed frame by frame: its offset at `elapsed` ms, and whether it rests. */
export function pinSettle(
  y: number,
  velocity: number,
): (elapsed: number) => { value: number; done: boolean } {
  const curve = spring({
    keyframes: [y, 0],
    velocity: clamp(-620, 620, velocity),
    stiffness: 780,
    damping: 49,
    mass: 0.88,
  });
  return (elapsed) => {
    const frame = curve.next(Math.max(0, elapsed));
    return { value: frame.value, done: frame.done };
  };
}
