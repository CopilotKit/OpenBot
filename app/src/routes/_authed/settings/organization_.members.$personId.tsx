import { createFileRoute, redirect } from "@tanstack/react-router";
import { MemberPage } from "@/components/organizations/member-page";
import { ownOrganizationsQueryOptions } from "@/lib/organizations/queries";

/** One member of the organization, in the new design: their role and their membership. */
export const Route = createFileRoute(
  "/_authed/settings/organization_/members/$personId",
)({
  // As on the Organization page: where OpenBot lists no organizations there is no member to open.
  beforeLoad: async ({ context }) => {
    const mine = await context.queryClient.ensureQueryData(
      ownOrganizationsQueryOptions(),
    );
    if (!mine || mine.organizations.length === 0) {
      throw redirect({ to: "/settings" });
    }
  },
  component: MemberRoute,
});

function MemberRoute() {
  const { personId } = Route.useParams();
  return <MemberPage personId={personId} />;
}
