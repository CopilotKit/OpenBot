import { createFileRoute, redirect } from "@tanstack/react-router";
import { ChiefOfStaffInstructionsPage } from "@/components/chief-of-staff/instructions";
import { redesignOffered } from "./-redesign-old-address";

/**
 * The Chief of Staff's instructions: the box to change them, Reset to default, and every version. With
 * the new design on, an old address of Checks across Bots → What matters to you.
 */
export const Route = createFileRoute(
  "/_authed/_app/chief-of-staff/settings/instructions",
)({
  beforeLoad: async ({ context }) => {
    if (await redesignOffered(context.queryClient))
      throw redirect({
        to: "/settings/notifications/checks/instructions",
        replace: true,
      });
  },
  component: ChiefOfStaffInstructionsPage,
});
