import type { OrganizationPlanPerson } from "@/lib/api/generated/model";
import type { PaymentStanding } from "@/lib/licence/billing";
import { organizationNeedsCard, type PlanStatus } from "./queries";
import { askSubject } from "./words";

/**
 * Who the plan names, as the server decides it: to a member whose runs are held back, the owners
 * and admins who can add the card (`admins`); to an owner or an admin, the members whose runs are
 * held back (`heldBack`, with `heldBackCount`). Never to anyone outside the organization, and never
 * a member's list to another member: the server sends each only to its reader.
 */
export type PlanPerson = OrganizationPlanPerson;

/** The owners and admins a member whose runs are held is told to ask. Empty when not sent. */
export function adminsToAsk(
  plan: PlanStatus | undefined,
): readonly PlanPerson[] {
  return plan?.admins ?? [];
}

/**
 * The members whose runs wait on the card, for an owner or an admin who can add it: the first ones
 * by name and how many in all. Null while nobody waits, when the reader can't add the card, and while a
 * failed payment holds nobody back or has made OpenBot read-only, which its own bar says.
 */
export function heldBack(
  plan: PlanStatus | undefined,
  payment: PaymentStanding,
): { people: readonly PlanPerson[]; count: number } | null {
  if (!plan?.addCardUrl || !plan.heldBack) return null;
  const count = plan.heldBackCount ?? plan.heldBack.length;
  if (count < 1) return null;
  // On the plan or trialing nobody waits; the server sends no list then, but keep to that here too.
  if (plan.status !== "free" && !organizationNeedsCard(plan)) return null;
  if (payment === "locked") return null;
  if (plan.status === "past_due" && payment !== "unsaid") return null;
  return { people: plan.heldBack, count };
}

/** An email to an admin asking them to add or update the card, with a subject that says so. */
export function askHref(person: { email: string }, plan: PlanStatus): string {
  // The address escaped, so nothing in it can add a field to the email, with its @ kept readable.
  const to = encodeURIComponent(person.email).replace("%40", "@");
  return `mailto:${to}?subject=${encodeURIComponent(askSubject(plan))}`;
}
