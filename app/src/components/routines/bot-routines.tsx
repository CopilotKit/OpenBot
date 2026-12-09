import { useQuery } from "@tanstack/react-query";
import { IconClock } from "@/components/icons";
import { LoadingRows } from "@/components/layout/loading-rows";
import { PageEmpty, PageSection } from "@/components/layout/page-shell";
import { NewRoutineButton } from "@/components/routines/new-routine-button";
import { RoutineCards } from "@/components/routines/routine-card";
import { EMPTY_BODY } from "@/components/routines/routines-list";
import { loadFailure } from "@/lib/load-failure";
import { proactiveSettingsQueryOptions } from "@/lib/proactive";
import { responsibilitiesQueryOptions } from "@/lib/responsibilities";
import { sortedRows } from "@/lib/routines/by-bot";
import { mergeRoutines } from "@/lib/routines/merged";
import { routinesQueryOptions } from "@/lib/routines/queries";

/**
 * One Bot's routines, goals and check-ins on its own Routines page: the cards the Routines page
 * draws, in its order, without the Bot's chip, since the page is the Bot's. Each card's page returns
 * here.
 */
export function BotRoutines({
  agentId,
  botName,
}: {
  agentId: string;
  botName: string;
}) {
  const routines = useQuery(routinesQueryOptions());
  const goals = useQuery(responsibilitiesQueryOptions());
  const checkIns = useQuery(proactiveSettingsQueryOptions());
  const rows = sortedRows(
    mergeRoutines({
      routines: routines.data?.routines ?? [],
      goals: goals.data ?? [],
      checkIns: checkIns.data ?? [],
      agentId,
    }),
  );
  const pending = routines.isPending || goals.isPending || checkIns.isPending;
  const failed = [
    routines.error ? "routines" : null,
    goals.error ? "goals" : null,
    checkIns.error ? "proactive checks" : null,
  ].filter((name): name is string => name !== null);

  return (
    <PageSection>
      {/* One read failing leaves the other two listed, and says which part is missing. */}
      {failed.length > 0 ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure(
            [routines.error, goals.error, checkIns.error],
            `Couldn't load your ${failed.join(" and ")}. Try again in a moment.`,
          )}
        </p>
      ) : null}
      {/* Pending draws the list's shape, never the empty state, which would flash for the fetch. */}
      {pending ? (
        <LoadingRows label="Loading your routines" />
      ) : rows.length === 0 ? (
        failed.length > 0 ? null : (
          <PageEmpty
            action={<NewRoutineButton agentId={agentId} variant="outline" />}
            icon={IconClock}
            title="No routines for this Bot yet"
          >
            {EMPTY_BODY}
          </PageEmpty>
        )
      ) : (
        <RoutineCards
          agentId={agentId}
          cards={rows.map((row) => ({ row, botName }))}
        />
      )}
    </PageSection>
  );
}
