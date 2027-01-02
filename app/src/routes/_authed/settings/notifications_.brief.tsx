import { createFileRoute } from "@tanstack/react-router";
import { MorningBriefPage } from "@/components/checks-across-bots/brief-page";
import { onlyWithRedesign } from "./-checks-gate";

/**
 * Settings → Notifications → Morning brief: the scheduled brief, its time, days and time zone, in the
 * new design. Without it, the Chief of Staff's settings, where its row is.
 */
export const Route = createFileRoute("/_authed/settings/notifications_/brief")({
  beforeLoad: ({ context }) =>
    onlyWithRedesign(context.queryClient, "/chief-of-staff/settings"),
  component: MorningBriefPage,
});
