import { createFileRoute, redirect } from "@tanstack/react-router";
import { ChiefOfStaffScheduleScreen } from "@/components/chief-of-staff/schedule-screen";
import { redesignOffered } from "./-redesign-old-address";

/**
 * How often the Chief of Staff looks, and when it last looked and looks next. With the new design on,
 * an old address of Checks across Bots → Frequency.
 */
export const Route = createFileRoute(
  "/_authed/_app/chief-of-staff/settings/schedule",
)({
  beforeLoad: async ({ context }) => {
    if (await redesignOffered(context.queryClient))
      throw redirect({
        to: "/settings/notifications/checks/frequency",
        replace: true,
      });
  },
  component: ChiefOfStaffScheduleScreen,
});
