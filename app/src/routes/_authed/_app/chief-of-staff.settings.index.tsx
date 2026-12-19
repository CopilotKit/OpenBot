import { createFileRoute } from "@tanstack/react-router";
import { ChiefOfStaffSettingsPage } from "@/components/chief-of-staff/settings-page";

/**
 * The Chief of Staff's settings, opened from its page's Settings button: every proactivity choice for
 * all the person's Bots, in one place. Not the account menu's Settings.
 */
export const Route = createFileRoute("/_authed/_app/chief-of-staff/settings/")({
  component: ChiefOfStaffSettingsPage,
});
