import { createFileRoute } from "@tanstack/react-router";
import { ChecksAcrossBotsPage } from "@/components/checks-across-bots/checks-page";
import { onlyWithRedesign } from "./-checks-gate";

/**
 * Settings → Notifications → Checks across Bots: the cross-Bot coverage, its schedule and what it
 * reads, in the new design. Without it, the Chief of Staff's settings, which hold the same.
 */
export const Route = createFileRoute("/_authed/settings/notifications_/checks")(
  {
    beforeLoad: ({ context }) =>
      onlyWithRedesign(context.queryClient, "/chief-of-staff/settings"),
    component: ChecksAcrossBotsPage,
  },
);
