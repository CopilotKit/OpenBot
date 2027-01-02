import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment } from "react";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { RoutineRow } from "@/components/routines/routine-row";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { loadFailure } from "@/lib/load-failure";
import { responsibilitiesQueryOptions } from "@/lib/responsibilities";
import { sortedRows } from "@/lib/routines/by-bot";
import { type MergedRoutine, mergeRoutines } from "@/lib/routines/merged";
import { routinesQueryOptions } from "@/lib/routines/queries";
import { NotReadYet, valueUnknown } from "@/lib/value-unknown";

/** How many rows the Bot's page shows before All routines. */
const SHOWN = 5;

const ROUTINES_UNREAD =
  "Couldn't load all of this Bot's routines. Try again in a moment.";

/** A goal that is completed has nothing to switch back on, so the Bot's page leaves it out. */
function completed(row: MergedRoutine): boolean {
  return row.kind === "goal" && row.goal.status === "completed";
}

/**
 * A Bot's routines on its own page, under For you, in the Routines page's own rows
 * (`RoutineRow`): each says where it stands and has its on/off switch, changed right here. Running
 * and lined-up ones first, then the paused ones, as the Routines page orders them. At most five,
 * then All routines with the total, to the Bot's Routines. Before, paused routines were left out and
 * nothing could be switched here. Not drawn for a Bot with no routines, which its Routines row on its
 * Settings tab already says. Its proactive checks are on its Proactivity tab.
 */
export function BotRoutinesSummary({ agentId }: { agentId: string }) {
  const routines = useQuery(routinesQueryOptions());
  const goals = useQuery(responsibilitiesQueryOptions());
  /*
   * Not drawn for a Bot with none, so nothing while the reads are on their way; but one that can't
   * be read (offline, or asked again after a failure) says so, or the section vanished unexplained.
   */
  if (routines.isPending || goals.isPending)
    return valueUnknown(routines) || valueUnknown(goals) ? (
      <PageSection title="Routines">
        {valueUnknown(routines) ? (
          <NotReadYet
            className="mt-4"
            loading="Loading this Bot's routines"
            read={routines}
            said={ROUTINES_UNREAD}
          />
        ) : (
          <NotReadYet
            className="mt-4"
            loading="Loading this Bot's routines"
            read={goals}
            said={ROUTINES_UNREAD}
          />
        )}
      </PageSection>
    ) : null;

  const all = mergeRoutines({
    routines: routines.data?.routines ?? [],
    goals: goals.data ?? [],
    // Its proactive checks are on its Proactivity tab, not among its routines.
    checkIns: [],
  }).filter((row) => row.agentId === agentId);
  const failed = [routines.error, goals.error].find(Boolean);
  if (all.length === 0 && !failed) return null;
  const listed = sortedRows(all.filter((row) => !completed(row)));
  const shown = listed.slice(0, SHOWN);

  return (
    <PageSection
      action={
        <Button
          render={<Link params={{ agentId }} to="/bots/$agentId/routines" />}
          size="sm"
          variant="ghost"
        >
          {failed ? "All routines" : `All routines (${all.length})`}
        </Button>
      }
      title="Routines"
    >
      {/* One read failing leaves the others listed, and says so. */}
      {failed ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure(failed, ROUTINES_UNREAD)}
        </p>
      ) : null}
      {shown.length > 0 ? (
        <PageRows>
          {shown.map((row, index) => (
            <Fragment key={`${row.kind}:${row.id}`}>
              {index > 0 ? <Separator /> : null}
              <RoutineRow row={row} />
            </Fragment>
          ))}
        </PageRows>
      ) : failed ? null : (
        <p className="mt-4 text-muted-foreground text-sm">
          Every goal this Bot had is completed.
        </p>
      )}
    </PageSection>
  );
}
