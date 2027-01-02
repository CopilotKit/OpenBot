import { createFileRoute } from "@tanstack/react-router";
import { MadePage } from "@/components/checks-across-bots/made-page";
import { onlyWithRedesign } from "./-checks-gate";

/** Checks across Bots → Made: what the Bots it covers made for you. Without the new design, Made. */
export const Route = createFileRoute(
  "/_authed/settings/notifications_/checks_/made",
)({
  beforeLoad: ({ context }) =>
    onlyWithRedesign(context.queryClient, "/chief-of-staff/made"),
  component: MadePage,
});
