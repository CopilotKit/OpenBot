import { localStore } from "@openbot/shared/browser-storage";
import type { PlanStatus } from "./queries";

/**
 * The two friendly heads-ups before a person's free Bot runs on OpenBot Cloud are used up: one at 100
 * runs to go, one at 50. Each opens once, and only says what will happen. Nothing here stops, pauses
 * or holds back a Bot, a run or a routine (components/plan/free-runs-heads-up-dialog.tsx).
 *
 * THE COUNT IS BILLING'S OWN. `freeRunsUsed` and `freeRunsLimit` are the very count and allowance the
 * server refuses a run by (the plan read, `getOrganizationPlan`), so the heads-up, the Plan row in
 * Settings and the dialog at the limit can never disagree. The marks are worked out from the limit
 * the server sends, never a number written here: 500 gives 400 and 450.
 *
 * WHOSE. The free runs are each person's own, across every organization they are in, and every
 * person's runs need the plan once theirs are used: a member's as much as an admin's. So everybody
 * gets them, with words for who sets up billing. A CopilotKit employee, whose runs never stop, gets
 * none.
 *
 * WHERE. Only where a plan is required and the organization isn't on it (`free`): OpenBot Cloud. A
 * self-hosted OpenBot, OpenBot Desktop's own and the personal edition answer `not_required`, and a
 * server from before the count sends no count, so none opens there.
 */

/** How many runs before the limit each heads-up opens: 100 to go, then 50. */
export const HEADS_UP_RUNS_BEFORE = [100, 50] as const;

/** The counts a heads-up opens at, lowest first: `[400, 450]` for a limit of 500. */
export function headsUpMarks(limit: number): number[] {
  return HEADS_UP_RUNS_BEFORE.map((before) => limit - before).filter(
    (mark, index, marks) =>
      mark >= 1 && mark < limit && marks.indexOf(mark) === index,
  );
}

/** What a heads-up says: how many are used, of how many, and which mark it is for. */
export type HeadsUp = {
  /** The count it opens at (400 or 450 of 500), remembered once it is closed. */
  mark: number;
  /** Whether it is the last one before the limit: the "just so you know". */
  last: boolean;
  used: number;
  limit: number;
};

/**
 * The person's count on the free runs, where a heads-up could ever apply: OpenBot Cloud, the
 * organization not on the plan, runs still left, not a CopilotKit employee, and a server that sends
 * the count. Null anywhere else.
 */
export function freeRunsCount(
  plan: PlanStatus | undefined,
): { used: number; limit: number } | null {
  if (
    plan?.required !== true ||
    plan.status !== "free" ||
    plan.copilotKitEmployee === true ||
    typeof plan.freeRunsUsed !== "number" ||
    typeof plan.freeRunsLimit !== "number" ||
    plan.freeRunsLimit < 1 ||
    plan.freeRunsUsed >= plan.freeRunsLimit
  )
    return null;
  return { used: plan.freeRunsUsed, limit: plan.freeRunsLimit };
}

/**
 * The heads-up due now, or null. The highest mark the count has reached, unless it has been seen: a
 * person who passes both between two reads gets the later one only, and the earlier one is never
 * shown after it (`markSeen` remembers every mark up to the one closed).
 */
export function dueHeadsUp(
  plan: PlanStatus | undefined,
  seen: (mark: number) => boolean,
): HeadsUp | null {
  const count = freeRunsCount(plan);
  if (!count) return null;
  const marks = headsUpMarks(count.limit);
  const reached = marks.filter((mark) => count.used >= mark);
  const mark = reached.at(-1);
  if (mark === undefined || seen(mark)) return null;
  return {
    mark,
    last: mark === marks.at(-1),
    used: count.used,
    limit: count.limit,
  };
}

/* ---------------------------- what this browser remembers ---------------------------- */

/** Where this browser remembers a heads-up was closed, per person and mark. */
const SEEN_KEY = "openbot.free-runs-heads-up.seen";

/** In this page, for a browser that keeps nothing (private windows, storage turned off). */
const seenHere = new Set<string>();

function seenKey(personId: string, mark: number): string {
  return `${SEEN_KEY}:${personId}:${mark}`;
}

/**
 * Whether the person has closed the heads-up for this mark. The person's, not an organization's: the
 * count is theirs across every organization, so moving to another doesn't open it again.
 */
export function headsUpSeen(personId: string, mark: number): boolean {
  const key = seenKey(personId, mark);
  if (seenHere.has(key)) return true;
  try {
    return localStore().getItem(key) !== null;
  } catch {
    return false;
  }
}

/** Remember the heads-up for `mark` was closed, and every one before it, which it outdates. */
export function markHeadsUpSeen(
  personId: string,
  mark: number,
  limit: number,
): void {
  for (const each of headsUpMarks(limit)) {
    if (each > mark) continue;
    const key = seenKey(personId, each);
    seenHere.add(key);
    try {
      localStore().setItem(key, new Date().toISOString());
    } catch {
      // Remembered for this page only.
    }
  }
}

/**
 * Forget every heads-up closed. For tests, which share one module and one storage: `"page"` forgets
 * only what this page held, as loading it again does.
 */
export function forgetHeadsUpSeen(what: "page" | "everywhere" = "everywhere") {
  seenHere.clear();
  if (what === "page") return;
  try {
    for (const key of Object.keys(localStore()))
      if (key.startsWith(`${SEEN_KEY}:`)) localStore().removeItem(key);
  } catch {
    // Nothing kept to forget.
  }
}

/**
 * How often the plan is read again while a heads-up could still be due, so one opens while the
 * person is working, not only when the page loads: their routines run without them. Only on
 * OpenBot Cloud, before the limit; nothing is asked anywhere else.
 */
export const HEADS_UP_READ_EVERY_MS = 60_000;
