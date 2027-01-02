/**
 * Written by scripts/generate-mobile-shared.ts from shared/plan-trial.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * Where a person stands on their free trial, by one rule in the web app and OpenBot Mobile: the web's message box and
 * Plan row in Settings, and the phone's plan chip on Home. Read only from what the server sent (getOrganizationPlan):
 * nothing is counted here.
 */

/** The fields of the server's plan this rule reads. */
export type TrialPlan = {
  required: boolean;
  status: string;
  cardOnFile?: boolean;
  freeRunsUsedPercent?: number;
  freeRunsAllowance?: number;
};

/** From how much of the free trial used the message box, the Plan row and the phone's chip say it is running out. */
export const RUNNING_LOW_PERCENT = 80;

/**
 * Whether the person has used up their free trial: the server sends the allowance's size only from
 * then on (`freeRunsAllowance`), so the number never shows before.
 */
export function trialUsedUp(plan: TrialPlan | null | undefined): boolean {
  return (
    plan?.required === true &&
    plan.status === "none" &&
    typeof plan.freeRunsAllowance === "number"
  );
}

/**
 * Whether most of the free trial is used but runs are still left: the message box warns, the Plan
 * row offers the card where the server sent the way to add one, and the phone's chip says the trial
 * is ending. Never once a card is saved (`cardOnFile`), when nobody's runs stop.
 */
export function trialRunningLow(plan: TrialPlan | null | undefined): boolean {
  return (
    plan?.required === true &&
    plan.status === "free" &&
    plan.cardOnFile !== true &&
    typeof plan.freeRunsUsedPercent === "number" &&
    plan.freeRunsUsedPercent >= RUNNING_LOW_PERCENT
  );
}
