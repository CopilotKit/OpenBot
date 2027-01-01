import { createFileRoute } from "@tanstack/react-router";
import { OpensInNewDesign } from "@/components/bot-settings/bots-address";
import { RoutineRoutePage } from "@/components/routines/routine-page";
import { searchTextEntry } from "@/lib/search-text";

/**
 * One scheduled routine, on a page of its own: opened from its row on a Routines list. `?agentId=`
 * is the Bot whose Routines page it came from, so its back link returns there.
 */
export const Route = createFileRoute(
  "/_authed/_app/routines_/schedules/$routineId",
)({
  validateSearch: (search: Record<string, unknown>): { agentId?: string } =>
    searchTextEntry("agentId", search.agentId),
  component: RoutineRoute,
});

function RoutineRoute() {
  const { routineId } = Route.useParams();
  const { agentId } = Route.useSearch();
  // The new design: the routine's view in the side panel (bots-address.tsx).
  return (
    <OpensInNewDesign>
      <RoutineRoutePage agentId={agentId} routineId={routineId} />
    </OpensInNewDesign>
  );
}
