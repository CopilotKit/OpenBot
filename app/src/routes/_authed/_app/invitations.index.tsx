import { createFileRoute } from "@tanstack/react-router";
import { InvitationsPage } from "@/components/organizations/invitations-page";
import { organizationsOnly } from "@/lib/organizations/guard";

export const Route = createFileRoute("/_authed/_app/invitations/")({
  beforeLoad: organizationsOnly,
  // In the new design, a page of Settings, under Organization.
  staticData: { settings: "organization" },
  component: InvitationsPage,
});
