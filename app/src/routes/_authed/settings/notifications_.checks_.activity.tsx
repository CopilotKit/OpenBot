import { createFileRoute } from "@tanstack/react-router";
import { RecentChecksPage } from "@/components/checks-across-bots/activity-page";
import { onlyWithRedesign } from "./-checks-gate";

/** Checks across Bots → Recent checks: every check, and what was held back. Without the new design, Activity. */
export const Route = createFileRoute(
  "/_authed/settings/notifications_/checks_/activity",
)({
  beforeLoad: ({ context }) =>
    onlyWithRedesign(context.queryClient, "/chief-of-staff/settings/activity"),
  component: RecentChecksPage,
});
