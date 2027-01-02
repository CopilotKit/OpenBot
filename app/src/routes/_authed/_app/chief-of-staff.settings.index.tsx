import { createFileRoute, redirect } from "@tanstack/react-router";
import { ChiefOfStaffSettingsPage } from "@/components/chief-of-staff/settings-page";
import { redesignOffered } from "./-redesign-old-address";

/**
 * The Chief of Staff's settings, opened from its page's Settings button: every proactivity choice for
 * all the person's Bots, in one place. Not the account menu's Settings. With the new design on, an old
 * address of Settings → Notifications → Checks across Bots, which holds the same.
 */
export const Route = createFileRoute("/_authed/_app/chief-of-staff/settings/")({
  beforeLoad: async ({ context }) => {
    if (await redesignOffered(context.queryClient))
      throw redirect({ to: "/settings/notifications/checks", replace: true });
  },
  component: ChiefOfStaffSettingsPage,
});
