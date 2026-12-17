import { createFileRoute } from "@tanstack/react-router";
import { ChiefOfStaffMadeTab } from "@/components/chief-of-staff/made-tab";
import { chiefOfStaffQueryOptions } from "@/lib/chief-of-staff/queries";
import { loadFirstScreen } from "@/lib/route-data";

/** Made, opened from the Chief of Staff's page: the artifacts it and the Bots it covers made for the person, newest first. */
export const Route = createFileRoute("/_authed/_app/chief-of-staff/made")({
  loader: ({ context }) =>
    context.queryClient
      ? loadFirstScreen(context.queryClient, [chiefOfStaffQueryOptions()])
      : undefined,
  component: ChiefOfStaffMadeTab,
});
