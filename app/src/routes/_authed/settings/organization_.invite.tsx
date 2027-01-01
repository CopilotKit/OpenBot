import { createFileRoute, redirect } from "@tanstack/react-router";
import { InvitePage } from "@/components/organizations/invite-page";
import { ownOrganizationsQueryOptions } from "@/lib/organizations/queries";

/** Invite a member, in the new design: the organization's Invite as a page of its own. */
export const Route = createFileRoute("/_authed/settings/organization_/invite")({
  // As on the Organization page: where OpenBot lists no organizations there is nobody to invite to.
  beforeLoad: async ({ context }) => {
    const mine = await context.queryClient.ensureQueryData(
      ownOrganizationsQueryOptions(),
    );
    if (!mine || mine.organizations.length === 0) {
      throw redirect({ to: "/settings" });
    }
  },
  component: InvitePage,
});
