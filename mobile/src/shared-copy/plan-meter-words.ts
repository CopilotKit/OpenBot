/**
 * Written by scripts/generate-mobile-shared.ts from shared/plan-meter-words.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * The words for where a person stands on their free trial, said the same in the web app and OpenBot Mobile: the
 * Plan row in Settings, and the plan chip in the phone's Home header (the design's `#homeUsage`: a small ring, the
 * plan's name, and the count).
 *
 * Only what the server sent (getOrganizationPlan): the count and the limit where it sends them, else the percentage,
 * an end date only for a trial that ends on one. Nothing is worked out here, so no limit, zero or end is made up.
 */

/** "42%", whole and between 0 and 100. */
export function percentOf(percent: number): string {
  return `${Math.min(100, Math.max(0, Math.round(percent)))}%`;
}

/** "212 of 500 Bot runs used": the person's own count, as the server bills by it. */
export function runsUsed(used: number, limit: number): string {
  return `${used.toLocaleString()} of ${limit.toLocaleString()} Bot runs used`;
}

/** "42% used": how much of the free trial is gone, never the count or the cap. */
export function trialUsed(percent: number): string {
  return `${percentOf(percent)} used`;
}

/** The plan chip in the phone's Home header. */
export const PLAN_CHIP_WORDS = {
  /** While runs are left on the free trial. */
  trial: "Free trial",
  /** Once most of it is used and no card is saved (the web's running-low rule). */
  ending: "Trial ending",
  /** Every free run used: Bots wait for a card. */
  ended: "Trial ended",
  /** "212 / 500 runs", the design's short count. */
  count: (used: number, limit: number) =>
    `${used.toLocaleString()} / ${limit.toLocaleString()} runs`,
  /** "12 left", once it is running low. */
  left: (left: number) => `${left.toLocaleString()} left`,
  /** "Ends Jan 5", for a trial that ends on a date. */
  ends: (date: string) => `Ends ${date}`,
} as const;
