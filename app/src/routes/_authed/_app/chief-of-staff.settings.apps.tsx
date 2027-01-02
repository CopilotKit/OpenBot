import { createFileRoute, redirect } from "@tanstack/react-router";
import { ChiefOfStaffAppsScreen } from "@/components/chief-of-staff/apps-screen";
import { redesignOffered } from "./-redesign-old-address";

/**
 * The apps the Chief of Staff reads, each switched on or off. With the new design on, an old address
 * of Settings → Notifications → Checks across Bots → Connectors.
 */
export const Route = createFileRoute(
  "/_authed/_app/chief-of-staff/settings/apps",
)({
  beforeLoad: async ({ context }) => {
    if (await redesignOffered(context.queryClient))
      throw redirect({
        to: "/settings/notifications/checks/connections",
        replace: true,
      });
  },
  component: ChiefOfStaffAppsScreen,
});
