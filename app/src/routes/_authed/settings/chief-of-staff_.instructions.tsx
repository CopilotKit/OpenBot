import { createFileRoute } from "@tanstack/react-router";
import { ChiefOfStaffInstructionsPage } from "@/components/chief-of-staff/instructions";

export const Route = createFileRoute(
  "/_authed/settings/chief-of-staff_/instructions",
)({
  component: ChiefOfStaffInstructionsPage,
});
