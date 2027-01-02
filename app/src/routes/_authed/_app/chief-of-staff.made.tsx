import { createFileRoute, redirect } from "@tanstack/react-router";
import { ChiefOfStaffMadeTab } from "@/components/chief-of-staff/made-tab";
import { chiefOfStaffQueryOptions } from "@/lib/chief-of-staff/queries";
import { loadFirstScreen } from "@/lib/route-data";
import { redesignOffered } from "./-redesign-old-address";

/**
 * Made, opened from the Chief of Staff's page: the artifacts it and the Bots it covers made for the
 * person, newest first. Where the new design is offered, an old address of the same list, Checks
 * across Bots → Made, before the Chief of Staff's read can set one up or start a look
 * (`redesignOffered`).
 */
export const Route = createFileRoute("/_authed/_app/chief-of-staff/made")({
  beforeLoad: async ({ context }) => {
    if (await redesignOffered(context.queryClient))
      throw redirect({
        to: "/settings/notifications/checks/made",
        replace: true,
      });
  },
  loader: ({ context }) =>
    context.queryClient
      ? loadFirstScreen(context.queryClient, [chiefOfStaffQueryOptions()])
      : undefined,
  component: ChiefOfStaffMadeTab,
});
