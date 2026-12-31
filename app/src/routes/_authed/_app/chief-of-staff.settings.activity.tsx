import { createFileRoute, redirect } from "@tanstack/react-router";
import { ChiefOfStaffActivityScreen } from "@/components/chief-of-staff/activity-screen";
import { redesignOffered } from "./-redesign-old-address";

/**
 * What the Chief of Staff did with what its Bots reported: held back, or raised to the person. With
 * the new design on, an old address of Settings → Notifications → Checks across Bots → Recent checks.
 */
export const Route = createFileRoute(
  "/_authed/_app/chief-of-staff/settings/activity",
)({
  beforeLoad: async ({ context }) => {
    if (await redesignOffered(context.queryClient))
      throw redirect({
        to: "/settings/notifications/checks/activity",
        replace: true,
      });
  },
  component: ChiefOfStaffActivityScreen,
});
