import { createFileRoute, redirect } from "@tanstack/react-router";
import { BillEstimatePage } from "@/components/org-pages/bill-estimate-page";
import { ownOrganizationsQueryOptions } from "@/lib/organizations/queries";

/**
 * Settings, Billing, Estimate your bill, in the new design: what the plan costs a month, as the
 * server prices it. With the new design off it goes to the Organization page, where the plan is.
 */
export const Route = createFileRoute("/_authed/settings/billing_/estimate")({
  // As on Billing: where OpenBot lists no organizations there is no plan to price.
  beforeLoad: async ({ context }) => {
    const mine = await context.queryClient.ensureQueryData(
      ownOrganizationsQueryOptions(),
    );
    if (!mine || mine.organizations.length === 0) {
      throw redirect({ to: "/settings" });
    }
  },
  component: BillEstimatePage,
});
