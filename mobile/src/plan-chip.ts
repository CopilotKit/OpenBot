/**
 * The plan chip in Home's header, in the new design (the design's `#homeUsage`, "Trial usage belongs in the desktop
 * rail or phone header"): a small ring of how much of the free trial is used, the plan's name, and the count. Free of
 * the app's packages, so tests/plan-chip.test.ts holds it on its own.
 *
 * Only what the server sent (getOrganizationPlan), in the web app's words (shared/plan-meter-words.ts), and by the
 * web app's rules (shared/plan-trial.ts, a generated copy): the exact count out of the limit where it is sent, else the
 * percentage alone (an older server); "Trial ending" and the runs left from 80% used while no card is saved
 * (`trialRunningLow`); "Trial ended" once every free run is used (`trialUsedUp`); an end date for a trial that ends on
 * one. Nothing where no plan is needed (self-hosted, OpenBot Desktop), on the plan, or while it is read: no limit, zero
 * or end is ever made up, and the allowance is the person's own, never added up or counted down here.
 */
import type { OrganizationPlan } from "./api/generated/model";
import {
  PLAN_CHIP_WORDS,
  runsUsed,
  trialUsed,
} from "./shared-copy/plan-meter-words";
import { trialRunningLow, trialUsedUp } from "./shared-copy/plan-trial";
import { formatDate } from "./shared-copy/tool-name";

/**
 * From how much of the free trial used the chip says it is ending, whether it is used up, and whether it is running
 * low with no card saved: the web app's rule, as shared/plan-trial.ts says it.
 */
export {
  RUNNING_LOW_PERCENT,
  trialRunningLow,
  trialUsedUp,
} from "./shared-copy/plan-trial";

export type PlanChip = {
  /** "Free trial", "Trial ending" or "Trial ended". */
  label: string;
  /** "212 / 500 runs", "12 left", "42% used" or "Ends Jan 5". */
  what: string;
  /** How much of the ring is drawn, 0 to 100; null for a trial that ends on a date, which has no count. */
  percent: number | null;
  /** Ending or ended: the count in the alert colour, as the design's `.planEntry.attention`. */
  attention: boolean;
  /** What a screen reader says: the plan and the web app's full count. */
  spoken: string;
};

/** What the chip shows for this plan, or null for nothing. */
export function planChip(
  plan: OrganizationPlan | null | undefined,
): PlanChip | null {
  if (!plan?.required) return null;
  if (trialUsedUp(plan)) {
    const allowance = plan.freeRunsAllowance as number;
    return {
      label: PLAN_CHIP_WORDS.ended,
      what: PLAN_CHIP_WORDS.count(allowance, allowance),
      percent: 100,
      attention: true,
      spoken: `${PLAN_CHIP_WORDS.ended}, ${runsUsed(allowance, allowance)}`,
    };
  }
  if (plan.status === "trialing" && plan.trialEndsAt) {
    const end = formatDate(plan.trialEndsAt, {
      month: "short",
      day: "numeric",
    });
    if (!end) return null;
    const ends = PLAN_CHIP_WORDS.ends(end);
    return {
      label: PLAN_CHIP_WORDS.trial,
      what: ends,
      percent: null,
      attention: false,
      spoken: `${PLAN_CHIP_WORDS.trial}, ${ends}`,
    };
  }
  if (plan.status !== "free" || typeof plan.freeRunsUsedPercent !== "number")
    return null;
  const percent = Math.min(100, Math.max(0, plan.freeRunsUsedPercent));
  const low = trialRunningLow(plan);
  const label = low ? PLAN_CHIP_WORDS.ending : PLAN_CHIP_WORDS.trial;
  const { freeRunsUsed: used, freeRunsLimit: limit } = plan;
  const counted = typeof used === "number" && typeof limit === "number";
  const what = counted
    ? low
      ? PLAN_CHIP_WORDS.left(Math.max(0, limit - used))
      : PLAN_CHIP_WORDS.count(used, limit)
    : trialUsed(percent);
  return {
    label,
    what,
    percent,
    attention: low,
    spoken: `${label}, ${counted ? runsUsed(used, limit) : trialUsed(percent)}`,
  };
}
