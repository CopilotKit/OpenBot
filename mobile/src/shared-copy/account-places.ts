/**
 * Written by scripts/generate-mobile-shared.ts from shared/account-places.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * ACCOUNT'S ORGANIZATION ROWS AND MORE, in the new design: the words both apps show for them, who sees each, and the
 * web app's page each opens. The web app draws them in Settings (app/src/components/settings-frame); OpenBot Mobile
 * draws them on Account (mobile/src/account/organization-rows.tsx), where the ones a phone doesn't do itself open the
 * web app's page in the phone's browser, as the design's phone settings list them.
 *
 * It imports nothing, so the phone's copy is this file word for word (scripts/generate-mobile-shared.ts).
 */

/** The rows under the organization's name: switching, its page, its plan, what its Bots used, and Admin settings. */
export const ORGANIZATION_ROWS = {
  switch: "Switch organization",
  organization: "Organization",
  billing: "Billing",
  usage: "Usage",
  admin: "Admin settings",
} as const;

/** The rows under More: where to find a Bot, what Bots made, and the Inbox. */
export const MORE_ROWS = {
  heading: "More",
  explore: "Explore Bots",
  artifacts: "Artifacts",
  inbox: "Inbox",
} as const;

/**
 * The web app's page for each row a phone opens in the browser, by the web app's own routes. Billing is Settings'
 * Billing page, where the web app's new design keeps the plan, the card and the invoices; the phone draws these rows
 * only in the new design, which an OpenBot turns on only where its web app serves that page. Home's trial chip opens
 * it too.
 */
export const WEB_APP_PAGES = {
  organization: "/settings/organization",
  billing: "/settings/billing",
  usage: "/settings/usage",
  admin: "/admin",
  explore: "/bots",
  artifacts: "/artifacts",
} as const;

export type WebAppPage = keyof typeof WEB_APP_PAGES;

/**
 * Whether a role administers its organization: an owner governs it exactly as an admin does. Admin settings is
 * offered to them alone; the server decides the same way and refuses anybody else.
 */
export function administers(role: string | null | undefined): boolean {
  return role === "admin" || role === "owner";
}

/** What a screen reader says for the count beside Organization: "1 invitation waiting". */
export function invitationsWaiting(waiting: number): string {
  return `${waiting} ${waiting === 1 ? "invitation" : "invitations"} waiting`;
}

/** The server's plan, as much of it as Billing's pill reads (the API's OrganizationPlan). */
export type PlanStanding = {
  required: boolean;
  status: string;
  freeRunsAllowance?: number;
};

/**
 * Whether this OpenBot bills the organization: it needs a plan (`required`). Billing is offered only there; a
 * self-hosted OpenBot, and one from before plans, needs none.
 */
export function billsOrganization(
  plan: PlanStanding | null | undefined,
): boolean {
  return plan?.required === true;
}

/**
 * The pill beside Billing: where the organization stands on its plan, in a word or two, from the server's `status`.
 * Nothing where no plan is needed, or where the plan couldn't be read just now (`unknown`, or a status this app
 * doesn't know).
 */
export function planPill(plan: PlanStanding | null | undefined): string | null {
  if (!plan?.required) return null;
  switch (plan.status) {
    case "free":
    case "trialing":
      return "Free trial";
    case "active":
      return "Active";
    case "past_due":
      return "Payment failed";
    case "none":
      // The allowance's size is sent only once the free runs are all used.
      return typeof plan.freeRunsAllowance === "number"
        ? "Trial ended"
        : "No plan yet";
    default:
      return null;
  }
}
