import { createFileRoute, redirect } from "@tanstack/react-router";
import { BillingPage } from "@/components/org-pages/billing-page";
import { ownOrganizationsQueryOptions } from "@/lib/organizations/queries";

/**
 * Settings, Billing, in the new design: the organization's plan on a page of its own. With the new
 * design off it goes to the Organization page, which shows the plan there (`BillingPage`).
 */
export const Route = createFileRoute("/_authed/settings/billing")({
  // As on the Organization page: where OpenBot lists no organizations there is no plan to show.
  beforeLoad: async ({ context }) => {
    const mine = await context.queryClient.ensureQueryData(
      ownOrganizationsQueryOptions(),
    );
    if (!mine || mine.organizations.length === 0) {
      throw redirect({ to: "/settings" });
    }
  },
  component: BillingPage,
});
