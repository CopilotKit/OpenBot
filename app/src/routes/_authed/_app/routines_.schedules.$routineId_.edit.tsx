import { createFileRoute } from "@tanstack/react-router";
import { OpensInNewDesign } from "@/components/bot-settings/bots-address";
import { EditRoutineRoutePage } from "@/components/routines/edit-routine-page";
import { searchTextEntry } from "@/lib/search-text";

/**
 * Edit routine: a scheduled routine's name, what it does, its schedule and its time zone, on a
 * screen of its own, opened from Edit on the routine's page. `?agentId=` is the Bot whose Routines
 * page the routine was opened from, kept on the way back so the routine's back link still returns
 * there.
 */
export const Route = createFileRoute(
  "/_authed/_app/routines_/schedules/$routineId_/edit",
)({
  validateSearch: (search: Record<string, unknown>): { agentId?: string } =>
    searchTextEntry("agentId", search.agentId),
  component: EditRoutineRoute,
});

function EditRoutineRoute() {
  const { routineId } = Route.useParams();
  const { agentId } = Route.useSearch();
  // The new design: the routine's view in the side panel, with Edit open over it (bots-address.tsx).
  return (
    <OpensInNewDesign>
      <EditRoutineRoutePage agentId={agentId} routineId={routineId} />
    </OpensInNewDesign>
  );
}
