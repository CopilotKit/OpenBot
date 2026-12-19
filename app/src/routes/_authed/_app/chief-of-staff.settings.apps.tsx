import { createFileRoute } from "@tanstack/react-router";
import { ChiefOfStaffAppsScreen } from "@/components/chief-of-staff/apps-screen";

/** The apps the Chief of Staff reads, each switched on or off. */
export const Route = createFileRoute(
  "/_authed/_app/chief-of-staff/settings/apps",
)({ component: ChiefOfStaffAppsScreen });
