/**
 * How the 12-month support window counts its days, shared by scripts/support-window.ts and
 * desktop/scripts/upgrade-legs.ts. No imports, so the Desktop upgrade job runs it without
 * installing anything.
 *
 * The window counts whole UTC days from each release's publish date, never the hour: a release
 * published on day D is served through the whole of day D + 365, UTC, and leaves the window at the
 * midnight after. A deprecation's sunset is counted the same way (at least 365 days after the
 * date its first release was published), so a release and its shortest sunset end on the same day.
 */

/** How long the window is: 12 months, both for apps served and for deprecations. */
export const WINDOW_DAYS = 365;
export const DAY = 24 * 60 * 60 * 1000;

/** Midnight UTC at the start of the day `time` (milliseconds) falls on. */
export function utcDay(time: number): number {
  return Math.floor(time / DAY) * DAY;
}

/** The first UTC day of the window that ends on `now`'s UTC day, as milliseconds. */
export function windowStart(now: Date): number {
  return utcDay(now.getTime()) - WINDOW_DAYS * DAY;
}

/** Whether a release published at `publishedAt` (ISO 8601) is in the window on `now`. */
export function inWindow(publishedAt: string, now: Date): boolean {
  return utcDay(Date.parse(publishedAt)) >= windowStart(now);
}
