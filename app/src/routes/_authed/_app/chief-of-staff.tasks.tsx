import { createFileRoute, redirect } from "@tanstack/react-router";
import { ChiefOfStaffTasksTab } from "@/components/chief-of-staff/tasks-tab";
import { chiefOfStaffQueryOptions } from "@/lib/chief-of-staff/queries";
import { loadFirstScreen } from "@/lib/route-data";
import { searchTextEntry } from "@/lib/search-text";
import { redesignOffered } from "./-redesign-old-address";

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
  /*
   * Where the new design is offered, an old address: Inbox, on the same row, before the Chief of
   * Staff's read can set one up or start a look (`redesignOffered`). A link a Bot or a brief gave
   * out keeps opening its row.
   */
  beforeLoad: async ({ context, search }) => {
    if (await redesignOffered(context.queryClient))
      throw redirect({
        to: "/inbox",
        search: search.entry ? { entry: search.entry } : {},
        replace: true,
      });
  },
  loader: ({ context }) =>
    context.queryClient
      ? loadFirstScreen(context.queryClient, [chiefOfStaffQueryOptions()])
      : undefined,
  component: ChiefOfStaffTasksTab,
});
