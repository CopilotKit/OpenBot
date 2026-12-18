import { createFileRoute } from "@tanstack/react-router";
import { ChiefOfStaffTasksTab } from "@/components/chief-of-staff/tasks-tab";
import { chiefOfStaffQueryOptions } from "@/lib/chief-of-staff/queries";
import { loadFirstScreen } from "@/lib/route-data";

/** All tasks, opened from the Chief of Staff's page: what needs the person, what is being handled, and what is done. */
export const Route = createFileRoute("/_authed/_app/chief-of-staff/tasks")({
  loader: ({ context }) =>
    context.queryClient
      ? loadFirstScreen(context.queryClient, [chiefOfStaffQueryOptions()])
      : undefined,
  component: ChiefOfStaffTasksTab,
});
