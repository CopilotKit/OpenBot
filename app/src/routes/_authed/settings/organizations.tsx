import { createFileRoute } from "@tanstack/react-router";
import { SwitchOrganizationPage } from "@/components/settings-frame/switch-organization-page";

/** Switch organization, in the new design: opened from the end of General's list on a phone. */
export const Route = createFileRoute("/_authed/settings/organizations")({
  component: SwitchOrganizationPage,
});
