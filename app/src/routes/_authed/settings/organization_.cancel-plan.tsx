import { createFileRoute, redirect } from "@tanstack/react-router";
import { CancelPlanPage } from "@/components/plan/cancel-plan-page";
import { ownOrganizationsQueryOptions } from "@/lib/organizations/queries";

export const Route = createFileRoute(
  "/_authed/settings/organization_/cancel-plan",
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
  component: CancelPlanPage,
});
