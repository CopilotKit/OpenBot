import { createFileRoute } from "@tanstack/react-router";
import { ChiefOfStaffTasksTab } from "@/components/chief-of-staff/tasks-tab";
import { chiefOfStaffQueryOptions } from "@/lib/chief-of-staff/queries";
import { loadFirstScreen } from "@/lib/route-data";
import { searchTextEntry } from "@/lib/search-text";

/** All tasks, opened from the Chief of Staff's page: what needs the person, what is being handled, and what is done. */
export const Route = createFileRoute("/_authed/_app/chief-of-staff/tasks")({
  /*
   * `entry`: the one row a link opened the list on (lib/tasks-list/place.ts `answer`), a run paused
   * at its limit with no conversation, which is answered on its row. Read as text, whatever the router
   * parsed it into (`searchText`).
   */
  validateSearch: (search: Record<string, unknown>): { entry?: string } => ({
    ...searchTextEntry("entry", search.entry),
  }),
  loader: ({ context }) =>
    context.queryClient
      ? loadFirstScreen(context.queryClient, [chiefOfStaffQueryOptions()])
      : undefined,
  component: ChiefOfStaffTasksTab,
});
