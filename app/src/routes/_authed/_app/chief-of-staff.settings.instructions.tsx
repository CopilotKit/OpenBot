import { createFileRoute } from "@tanstack/react-router";
import { ChiefOfStaffInstructionsPage } from "@/components/chief-of-staff/instructions";

/** The Chief of Staff's instructions: the box to change them, Reset to default, and every version. */
export const Route = createFileRoute(
  "/_authed/_app/chief-of-staff/settings/instructions",
)({ component: ChiefOfStaffInstructionsPage });
