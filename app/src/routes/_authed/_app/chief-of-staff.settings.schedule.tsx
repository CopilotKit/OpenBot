import { createFileRoute } from "@tanstack/react-router";
import { ChiefOfStaffScheduleScreen } from "@/components/chief-of-staff/schedule-screen";

/** How often the Chief of Staff looks, and when it last looked and looks next. */
export const Route = createFileRoute(
  "/_authed/_app/chief-of-staff/settings/schedule",
)({ component: ChiefOfStaffScheduleScreen });
