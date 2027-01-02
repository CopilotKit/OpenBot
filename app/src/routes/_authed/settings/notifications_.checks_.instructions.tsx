import { createFileRoute } from "@tanstack/react-router";
import { WhatMattersPage } from "@/components/checks-across-bots/instructions-page";
import { onlyWithRedesign } from "./-checks-gate";

/** Checks across Bots → What matters to you: the checks' instructions. Without the new design, Instructions. */
export const Route = createFileRoute(
  "/_authed/settings/notifications_/checks_/instructions",
)({
  beforeLoad: ({ context }) =>
    onlyWithRedesign(
      context.queryClient,
      "/chief-of-staff/settings/instructions",
    ),
  component: WhatMattersPage,
});
