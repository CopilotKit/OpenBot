import { createFileRoute } from "@tanstack/react-router";
import { CheckFrequencyPage } from "@/components/checks-across-bots/frequency-page";
import { onlyWithRedesign } from "./-checks-gate";

/** Checks across Bots → Frequency: how often the checks run. Without the new design, Schedule. */
export const Route = createFileRoute(
  "/_authed/settings/notifications_/checks_/frequency",
)({
  beforeLoad: ({ context }) =>
    onlyWithRedesign(context.queryClient, "/chief-of-staff/settings/schedule"),
  component: CheckFrequencyPage,
});
