import { createFileRoute } from "@tanstack/react-router";
import { BotsToIncludePage } from "@/components/checks-across-bots/bots-page";
import { onlyWithRedesign } from "./-checks-gate";

/** Checks across Bots → Bots: which Bots' updates are included. Without the new design, its settings. */
export const Route = createFileRoute(
  "/_authed/settings/notifications_/checks_/bots",
)({
  beforeLoad: ({ context }) =>
    onlyWithRedesign(context.queryClient, "/chief-of-staff/settings"),
  component: BotsToIncludePage,
});
