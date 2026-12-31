import { createFileRoute, redirect } from "@tanstack/react-router";
import { redesignOffered } from "@/routes/_authed/_app/-redesign-old-address";

/**
 * The Chief of Staff's old address, four clicks deep under Settings → Notifications. It has a page of
 * its own now, first in the main menu, so a link from anywhere (a saved bookmark, an older release's
 * notice, a Bot's answer) lands there. With the new design on, its settings are Settings →
 * Notifications → Checks across Bots, and the link lands there.
 */
export const Route = createFileRoute("/_authed/settings/chief-of-staff")({
  beforeLoad: async ({ context }) => {
    throw redirect({
      to: (await redesignOffered(context.queryClient))
        ? "/settings/notifications/checks"
        : "/chief-of-staff",
      replace: true,
    });
  },
});
