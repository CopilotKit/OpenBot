import { useMutation } from "@tanstack/react-query";
import { Fragment } from "react";
import { clockTime } from "@/components/chief-of-staff/page-frame";
import { IconCheck } from "@/components/icons";
import {
  PageRows,
  PageSection,
  PageShell,
  WHOLE_ROWS,
} from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { updateChiefOfStaffScheduleMutationOptions } from "@/lib/chief-of-staff/mutations";
import { useReadOnly } from "@/lib/licence/read-only";
import { failureSaid } from "@/lib/load-failure";
import { useCheckInPause } from "@/lib/proactive";
import { CHECK_IN_INTERVALS } from "@/lib/routines/merged";
import { usePersonClock } from "@/lib/schedule-clock";
import { queryClient } from "@/query-client";
import { useCoordinator } from "./coordinator";
import { BACK_TO_CHECKS, Hint, SetUpSection } from "./parts";

/**
 * CHECK FREQUENCY, opened from Checks across Bots → Frequency: the four schedules, one pressed, saved
 * as soon as another is pressed. The Bots that report here look on it too; the morning brief keeps its
 * own time. Under the choices, when it last checked and when it checks next.
 */
export function CheckFrequencyPage() {
  const { known, settled, coordinator, off } = useCoordinator();
  const clock = usePersonClock();
  const readOnly = useReadOnly();
  const update = useMutation(
    updateChiefOfStaffScheduleMutationOptions(queryClient),
  );
  const saved = coordinator?.intervalMinutes;
  const shown = update.isPending ? update.variables : saved;
  const last = coordinator?.lastRun?.startedAt;
  // Its check-ins paused because nothing it raised got an answer for 14 days: no next check.
  const checksPaused = useCheckInPause(coordinator?.checkInId) !== null;
  const next =
    coordinator && !coordinator.paused && !checksPaused && !off && !readOnly
      ? coordinator.nextSweepAt
      : null;
  return (
    <PageShell
      backButton={BACK_TO_CHECKS}
      className={WHOLE_ROWS}
      description="This schedule applies to Bots reporting here. Morning brief delivery has its own time."
      title="Check frequency"
    >
      {settled && !known ? <SetUpSection /> : null}
      {coordinator && shown !== undefined ? (
        <PageSection>
          <PageRows>
            {CHECK_IN_INTERVALS.map((choice, index) => {
              const chosen = choice.minutes === shown;
              return (
                <Fragment key={choice.minutes}>
                  {index > 0 ? <Separator /> : null}
                  <Item
                    aria-pressed={chosen}
                    data-checks-row={`every-${choice.minutes}`}
                    data-proactivity-setting="chief-of-staff-schedule"
                    render={
                      <button
                        disabled={off === "admin" || update.isPending}
                        onClick={() => {
                          if (!chosen) update.mutate(choice.minutes);
                        }}
                        type="button"
                      />
                    }
                    size="sm"
                  >
                    <ItemContent>
                      <ItemTitle>{choice.label}</ItemTitle>
                    </ItemContent>
                    <ItemActions>
                      {chosen ? (
                        <IconCheck className="size-4 text-foreground" />
                      ) : (
                        <span className="size-4" />
                      )}
                    </ItemActions>
                  </Item>
                </Fragment>
              );
            })}
          </PageRows>
          {update.error ? (
            <p className="mt-4 text-destructive text-sm" role="alert">
              {failureSaid(update.error)}
            </p>
          ) : null}
        </PageSection>
      ) : null}
      {coordinator ? (
        <Hint>
          {[
            last ? `Last check at ${clockTime(last, clock)}` : "No checks yet",
            next ? `Next at ${clockTime(next, clock)}` : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </Hint>
      ) : null}
    </PageShell>
  );
}
