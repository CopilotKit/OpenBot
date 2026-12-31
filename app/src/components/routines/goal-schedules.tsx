import { useMutation } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import { IconHistory, IconTrash } from "@/components/icons";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { stopIfReadOnly, useReadOnly } from "@/lib/licence/read-only";
import { OFF_WHILE_READ_ONLY } from "@/lib/licence/read-only-words";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import {
  deleteRoutineMutationOptions,
  setRoutineEnabledMutationOptions,
} from "@/lib/routines/mutations";
import type { RoutineRecord } from "@/lib/routines/queries";
import { queryClient } from "@/query-client";
import { LastRunChip, RoutineRuns } from "./routine-runs";

/**
 * The routines that run a goal, on the goal's page. On the Routines list such a routine is a
 * start of the goal's row rather than a row of its own, so this is where it is switched off or
 * deleted, through the same mutations its own row used, and where its last run and its history are,
 * as its own row showed them (`routine-runs.tsx`).
 */
export function GoalSchedules({
  paused = false,
  completed = false,
  routines,
  error,
}: {
  /** The goal is paused, so an enabled schedule waits for it to resume. */
  paused?: boolean;
  /**
   * The goal is completed. Nothing starts it again, and the server refuses to switch its schedules
   * back on, so they have no switch: they keep their history and Delete.
   */
  completed?: boolean;
  /** Undefined when the routines couldn't be read: the section says so, and lists nothing. */
  routines: readonly RoutineRecord[] | undefined;
  /** Why the routines couldn't be read, when they couldn't. */
  error?: unknown;
}) {
  const setEnabled = useMutation(setRoutineEnabledMutationOptions(queryClient));
  const readOnly = useReadOnly();
  const remove = useMutation(deleteRoutineMutationOptions(queryClient));
  /** The schedule a delete is being confirmed for. A second press deletes it. */
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  /** Which schedule's run history is open. One at a time, as on the Routines list. */
  const [historyId, setHistoryId] = useState<string | null>(null);
  if (routines === undefined)
    return (
      <PageSection title="Schedules">
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure(
            error,
            "Couldn't load this goal's schedules. Try again in a moment.",
          )}
        </p>
      </PageSection>
    );
  if (routines.length === 0) return null;
  return (
    <PageSection title="Schedules">
      <PageRows>
        {routines.map((routine, index) => (
          <Fragment key={routine.id}>
            {index > 0 ? <Separator /> : null}
            <Item size="sm">
              <ItemContent>
                <ItemTitle>{routine.schedule}</ItemTitle>
                <ItemDescription>
                  {completed
                    ? "The goal is completed, so this schedule won't start it again."
                    : routine.enabled
                      ? paused
                        ? `Starts it again when you resume it · ${routine.timezone}`
                        : readOnly
                          ? `${OFF_WHILE_READ_ONLY} · ${routine.timezone}`
                          : `Starts it on a schedule · ${routine.timezone}`
                      : "Off. This schedule won't start it."}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                {completed ? null : (
                  <Switch
                    aria-label={`Start it ${routine.schedule}`}
                    checked={routine.enabled}
                    disabled={
                      setEnabled.isPending &&
                      setEnabled.variables?.id === routine.id
                    }
                    onCheckedChange={(next) => {
                      // Turning it off is always open; on, it would start work that can't run.
                      if (next && stopIfReadOnly()) return;
                      setEnabled.mutate({ id: routine.id, enabled: next });
                    }}
                  />
                )}
                <Button
                  aria-label={
                    confirmingId === routine.id
                      ? `Confirm deleting the schedule ${routine.schedule}`
                      : `Delete the schedule ${routine.schedule}`
                  }
                  disabled={remove.isPending}
                  onClick={() => {
                    if (confirmingId !== routine.id) {
                      remove.reset();
                      setConfirmingId(routine.id);
                      return;
                    }
                    remove.mutate(routine.id, {
                      onSuccess: () => setConfirmingId(null),
                    });
                  }}
                  size="sm"
                  type="button"
                  variant={
                    confirmingId === routine.id ? "destructive" : "ghost"
                  }
                >
                  <IconTrash />
                  {confirmingId === routine.id ? "Delete for good" : null}
                </Button>
              </ItemActions>
              <ItemFooter className="flex-wrap">
                <LastRunChip lastRun={routine.lastRun} />
                <Button
                  aria-expanded={historyId === routine.id}
                  aria-label={`Run history for the schedule ${routine.schedule}`}
                  onClick={() =>
                    setHistoryId(historyId === routine.id ? null : routine.id)
                  }
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  <IconHistory />
                  History
                </Button>
              </ItemFooter>
              {historyId === routine.id ? (
                <div className="basis-full border-border border-t pt-2">
                  <RoutineRuns routine={routine} />
                </div>
              ) : null}
            </Item>
          </Fragment>
        ))}
      </PageRows>
      {setEnabled.error || remove.error ? (
        <p className="mt-2 text-destructive text-sm" role="alert">
          {failureSaid(setEnabled.error ?? remove.error)}
        </p>
      ) : null}
    </PageSection>
  );
}
