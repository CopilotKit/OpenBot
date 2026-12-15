import { createFileRoute } from "@tanstack/react-router";
import { ChiefOfStaffActivityScreen } from "@/components/chief-of-staff/activity-screen";

/** What the Chief of Staff did with what its Bots reported: held back, or raised to the person. */
export const Route = createFileRoute(
  "/_authed/_app/chief-of-staff/settings/activity",
)({ component: ChiefOfStaffActivityScreen });
