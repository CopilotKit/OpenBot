/**
 * The rules of pulling a phone's sheet down to close it (prototype phoneGestures.start, 20585-20651).
 * components/redesign-phone/phone-sheet.tsx runs them.
 */

/** How far a pull must go to close a sheet this tall (px): clamp(60, 29% of its height, 122). */
export function pullLimit(height: number): number {
  return Math.min(122, Math.max(60, height * 0.29));
}

/** The backdrop's strength at this pull: 1 - distance / limit x 0.45, at least 0.1. */
export function pullShade(position: number, limit: number): number {
  return Math.min(1, Math.max(0.1, 1 - (position / limit) * 0.45));
}

/**
 * Whether a finger that has moved `down` px down and `across` px across is pulling the sheet yet:
 * "pull" after 7px down and 1.35 times more down than across; "cancel" when it went across first
 * (over 8px) or up (over 7px, unless it caught a sheet in flight); "wait" until then.
 */
export function pullStart(
  down: number,
  across: number,
  caught: boolean,
): "pull" | "wait" | "cancel" {
  if ((across > 8 && across > Math.abs(down)) || (down < -7 && !caught))
    return "cancel";
  if (Math.abs(down) < 7 || Math.abs(down) < across * 1.35) return "wait";
  return "pull";
}

/** Mid-pull, the finger has gone so far across that it isn't a pull any more. */
export function pullStrays(down: number, across: number): boolean {
  return across > Math.max(72, down);
}

/** A speed counts only if the finger moved in the last 95ms before it lifted. */
export const PULL_SPEED_FRESH_MS = 95;

/** Whether a pull let go here, at this speed (px/s, down is positive), closes the sheet. */
export function pullCloses(
  position: number,
  limit: number,
  speed: number,
): boolean {
  return (position >= limit || (position > 36 && speed > 640)) && speed > -480;
}

/** Let go short, the sheet springs back; its starting speed is held to -900..320 px/s. */
export const PULL_SPRING = { stiffness: 750, damping: 52, mass: 0.86 };
export const pullSpringSpeed = (speed: number) =>
  Math.min(320, Math.max(-900, speed));
