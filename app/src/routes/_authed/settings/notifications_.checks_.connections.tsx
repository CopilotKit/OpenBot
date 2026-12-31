import { createFileRoute } from "@tanstack/react-router";
import { ConnectorsToReadPage } from "@/components/checks-across-bots/connections-page";
import { onlyWithRedesign } from "./-checks-gate";

/** Checks across Bots → Connectors: which accounts the checks read. Without the new design, Your connectors. */
export const Route = createFileRoute(
  "/_authed/settings/notifications_/checks_/connections",
)({
  beforeLoad: ({ context }) =>
    onlyWithRedesign(context.queryClient, "/chief-of-staff/settings/apps"),
  component: ConnectorsToReadPage,
});
