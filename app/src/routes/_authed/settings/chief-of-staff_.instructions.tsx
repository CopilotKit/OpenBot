import { createFileRoute, redirect } from "@tanstack/react-router";
import { redesignOffered } from "@/routes/_authed/_app/-redesign-old-address";

/**
 * The instructions' old address: they are part of the Chief of Staff's own settings now, or, with the
 * new design on, of Checks across Bots → What matters to you.
 */
export const Route = createFileRoute(
  "/_authed/settings/chief-of-staff_/instructions",
)({
  beforeLoad: async ({ context }) => {
    throw redirect({
      to: (await redesignOffered(context.queryClient))
        ? "/settings/notifications/checks/instructions"
        : "/chief-of-staff/settings/instructions",
      replace: true,
    });
  },
});
