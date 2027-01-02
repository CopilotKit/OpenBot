import { type PlanStatus, paysByCard } from "@/lib/plan/queries";

/** Back to the Organization page, from the plan's own screens. */
export const TO_ORGANIZATION = {
  label: "Organization",
  linkProps: { to: "/settings/organization" },
} as const;

/** Back to Billing, where the new design keeps the plan's own screens. */
export const TO_BILLING = {
  label: "Billing",
  linkProps: { to: "/settings/billing" },
} as const;

/**
 * Where the plan's own screens (Invoices, Cancel plan) sit, and where they go back and lead to:
 * Billing in the new design, as its design has them; the Organization page in today's design, which
 * has no Billing.
 */
export function planHome(redesign: boolean) {
  return redesign ? TO_BILLING : TO_ORGANIZATION;
}

/**
 * Whether a plan's screen leaves for the Organization page because no saved card pays for the plan
 * (no plan yet, or one paid another way). Only in today's design, which has no such screen then. The
 * new design keeps every one of Billing's screens on its own address, under Billing, saying there is
 * nothing there yet: a page opened from a link, a bookmark or a reload stays where it points.
 * Decided only once the plan and the server's answer about the design are both in.
 */
export function leavesWithNoCard(
  plan: PlanStatus | undefined,
  redesign: boolean,
): boolean {
  return plan !== undefined && !paysByCard(plan) && !redesign;
}
