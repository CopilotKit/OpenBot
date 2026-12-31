import { createFileRoute, redirect } from "@tanstack/react-router";
import { PlanInvoicesPage } from "@/components/plan/invoices-page";
import { ownOrganizationsQueryOptions } from "@/lib/organizations/queries";

export const Route = createFileRoute(
  "/_authed/settings/organization_/invoices",
)({
  // As on the Organization page: where OpenBot lists no organizations there is no plan of one.
  beforeLoad: async ({ context }) => {
    const mine = await context.queryClient.ensureQueryData(
      ownOrganizationsQueryOptions(),
    );
    if (!mine || mine.organizations.length === 0) {
      throw redirect({ to: "/settings" });
    }
  },
  component: PlanInvoicesPage,
});
