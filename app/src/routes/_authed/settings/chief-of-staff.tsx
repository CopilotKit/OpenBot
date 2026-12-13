import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * The Chief of Staff's old address, four clicks deep under Settings → Notifications. It has a page of
 * its own now, first in the main menu, so a link from anywhere (a saved bookmark, an older release's
 * notice, a Bot's answer) lands there.
 */
export const Route = createFileRoute("/_authed/settings/chief-of-staff")({
  beforeLoad: () => {
    throw redirect({ to: "/chief-of-staff", replace: true });
  },
});
