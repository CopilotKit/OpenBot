import { CHIEF_OF_STAFF_DEFAULT_WORDS } from "@openbot/shared/chief-of-staff-schedule";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useId } from "react";
import {
  PageRows,
  PageSection,
  PageShell,
  WHOLE_ROWS,
} from "@/components/layout/page-shell";
import {
  lastCheckInLine,
  lastCheckInState,
  lastCheckInTone,
  PausedWhy,
  TurnBackOnButton,
} from "@/components/suggestions/proactive-panel";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { updateChiefOfStaffScheduleMutationOptions } from "@/lib/chief-of-staff/mutations";
import { chiefOfStaffQueryOptions } from "@/lib/chief-of-staff/queries";
import { useReadOnly } from "@/lib/licence/read-only";
import { NOT_WHILE_READ_ONLY } from "@/lib/licence/read-only-words";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { useCheckInPause } from "@/lib/proactive";
import { usePersonClock } from "@/lib/schedule-clock";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { ProactivityOffNotice } from "./off-notice";
import { BACK_TO_SETTINGS, lookWhen } from "./page-frame";
import { HowOftenSelect, SCHEDULE_REACHES } from "./schedule";

/** A read-only fact: what it is on the left, its value under it. */
function Fact({
  title,
  value,
  className,
  state,
}: {
  title: string;
  value: string;
  /** The value's tone, where it says something went wrong or needs the person. */
  className?: string | undefined;
  /** Where the fact stands, for finding it. */
  state?: string | undefined;
}) {
  return (
    <Item size="sm">
      <ItemContent>
        <ItemTitle>{title}</ItemTitle>
        <ItemDescription className={className} data-state={state}>
          {value}
        </ItemDescription>
      </ItemContent>
    </Item>
  );
}

/**
 * Its schedule, on a screen of its own: how often it looks (saved as soon as it is picked; the Bots
 * that report to it follow it), when it last looked, and when it looks next. A server from before
 * schedules sends no `intervalMinutes`, and then there is nothing to pick.
 */
export function ChiefOfStaffScheduleScreen() {
  const state = useQuery(chiefOfStaffQueryOptions());
  const chief = state.data?.chiefOfStaff ?? null;
  const off = state.data?.off ?? null;
  const id = useId();
  const clock = usePersonClock();
  const readOnly = useReadOnly();
  const update = useMutation(
    updateChiefOfStaffScheduleMutationOptions(queryClient),
  );
  // Its check-ins paused because nothing it raised got an answer for 14 days, or null.
  const checksPaused = useCheckInPause(chief?.checkInId);
  const saved = chief?.intervalMinutes;
  // The pick shows while it is saved, and what the server saved after.
  const shown = update.isPending ? update.variables : saved;
  return (
    <PageShell
      className={WHOLE_ROWS}
      backButton={BACK_TO_SETTINGS}
      description={`Unless you choose another: ${CHIEF_OF_STAFF_DEFAULT_WORDS}. ${SCHEDULE_REACHES}`}
      title="Schedule"
    >
      <ProactivityOffNotice off={off} />
      <PageSection>
        {chief ? (
          <PageRows>
            {shown === undefined ? null : (
              <>
                <Item size="sm">
                  <ItemContent>
                    <ItemTitle>
                      <label htmlFor={`${id}-interval`}>
                        How often it looks
                      </label>
                    </ItemTitle>
                    <ItemDescription>
                      Every look reads, never acts.
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <span
                      className="contents"
                      data-proactivity-setting="chief-of-staff-schedule"
                    >
                      <HowOftenSelect
                        disabled={off === "admin" || update.isPending}
                        id={`${id}-interval`}
                        onChange={(minutes) => update.mutate(minutes)}
                        value={shown}
                      />
                    </span>
                  </ItemActions>
                </Item>
                <Separator />
              </>
            )}
            <Fact
              // A look OpenBot stopped says so, with why, read in full: never a failure's red.
              className={cn("line-clamp-none", lastCheckInTone(chief.lastRun))}
              state={lastCheckInState(chief.lastRun)}
              title="Last look"
              value={
                lastCheckInLine(chief.lastRun) ??
                "Not yet. Its first look runs in its conversation."
              }
            />
            <Separator />
            {checksPaused && !chief.paused && off === null ? (
              // Nothing it raised got an answer for 14 days: no next look until it is turned back on.
              <Item data-paused="" size="sm">
                <ItemContent>
                  <ItemTitle>Next look</ItemTitle>
                  <PausedWhy botId={chief.botId} pause={checksPaused} />
                </ItemContent>
                <ItemActions>
                  <TurnBackOnButton botId={chief.botId} />
                </ItemActions>
              </Item>
            ) : (
              <Fact
                title="Next look"
                value={
                  chief.paused || checksPaused
                    ? "None while it's paused."
                    : readOnly && off === null
                      ? `${NOT_WHILE_READ_ONLY}.`
                      : chief.nextSweepAt
                        ? lookWhen(chief.nextSweepAt, clock)
                        : "None while proactivity is off."
                }
              />
            )}
          </PageRows>
        ) : state.error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {loadFailure(
              state.error,
              "Couldn't load your Chief of Staff. Try again in a moment.",
            )}
          </p>
        ) : null}
        {update.error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {failureSaid(update.error)}
          </p>
        ) : null}
      </PageSection>
    </PageShell>
  );
}
