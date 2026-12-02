import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type * as React from "react";
import { Fragment } from "react";
import {
  IconClock,
  IconEye,
  IconLoader2,
  IconPlayerPause,
  IconTarget,
} from "@/components/icons";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { KIND_LABEL } from "@/components/responsibilities/triggers";
import { useGoalTriggers } from "@/components/responsibilities/use-goal-reads";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import {
  changeProactiveSettingMutationOptions,
  proactiveSettingsQueryOptions,
} from "@/lib/proactive";
import {
  responsibilitiesQueryOptions,
  responsibilityActionMutationOptions,
} from "@/lib/responsibilities";
import {
  isOff,
  isRunning,
  rowFact,
  rowName,
  sortedRows,
} from "@/lib/routines/by-bot";
import { describeEvent } from "@/lib/routines/events";
import {
  goalStarts,
  type MergedRoutine,
  mergeRoutines,
} from "@/lib/routines/merged";
import { setRoutineEnabledMutationOptions } from "@/lib/routines/mutations";
import { routinesQueryOptions } from "@/lib/routines/queries";
import { scheduleWords } from "@/lib/routines/words";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/** How many rows the Bot's page shows before See all. */
const SHOWN = 5;

/** A goal that is completed has nothing to switch back on, so the Bot's page leaves it out. */
function completed(row: MergedRoutine): boolean {
  return row.kind === "goal" && row.goal.status === "completed";
}

/** Whether a row is switched on: a routine or check-in that is on, a goal that is active. */
function switchedOn(row: MergedRoutine): boolean {
  switch (row.kind) {
    case "routine":
      return row.routine.enabled;
    case "goal":
      return row.goal.status === "active";
    case "check-in":
      return row.checkIn.enabled;
  }
}

/** The row's name, opening the routine, goal or check-in it is. */
function RowLink({
  row,
  children,
}: {
  row: MergedRoutine;
  children: React.ReactNode;
}) {
  const className =
    "rounded-md outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50";
  switch (row.kind) {
    case "routine":
      return (
        <Link
          className={className}
          params={{ routineId: row.routine.id }}
          to="/routines/schedules/$routineId"
        >
          {children}
        </Link>
      );
    case "goal":
      return (
        <Link
          className={className}
          params={{ goalId: row.goal.id }}
          to="/routines/goals/$goalId"
        >
          {children}
        </Link>
      );
    case "check-in":
      return (
        <Link
          className={className}
          params={{ checkInId: row.checkIn.id }}
          to="/routines/check-ins/$checkInId"
        >
          {children}
        </Link>
      );
  }
}

function RowIcon({ row }: { row: MergedRoutine }) {
  if (isRunning(row))
    return <IconLoader2 className="animate-spin motion-reduce:animate-none" />;
  if (isOff(row)) return <IconPlayerPause />;
  switch (row.kind) {
    case "routine":
      return <IconClock />;
    case "goal":
      return <IconTarget />;
    case "check-in":
      return <IconEye />;
  }
}

/**
 * What a row says under its name. A paused routine still says when it would run, so switching it
 * back on is not a guess. Otherwise the one fact the Routines page says (`rowFact`).
 */
function rowLine(row: MergedRoutine, starts: string | null): string {
  if (isOff(row) && !isRunning(row))
    return row.kind === "routine"
      ? `Paused · ${scheduleWords(row.routine)}`
      : "Paused";
  return rowFact(row, starts).text;
}

/**
 * One routine, goal or check-in: its name opens it, the line says when it runs or that it is paused,
 * and the switch turns it on or off at once, with the same calls its own page makes.
 */
function RoutineItem({
  row,
  starts = null,
}: {
  row: MergedRoutine;
  /** A goal's starts in words, which only its own row reads. */
  starts?: string | null;
}) {
  const setRoutine = useMutation(setRoutineEnabledMutationOptions(queryClient));
  const setGoal = useMutation(responsibilityActionMutationOptions(queryClient));
  const setCheckIn = useMutation(
    changeProactiveSettingMutationOptions(queryClient),
  );
  const pending =
    setRoutine.isPending || setGoal.isPending || setCheckIn.isPending;
  const error = setRoutine.error ?? setGoal.error ?? setCheckIn.error;
  const name = rowName(row);
  const toggle = (on: boolean) => {
    // A press that asks for the state it is already in sends nothing. A check-in's write is a
    // toggle, so sending it again would switch it back.
    if (on === switchedOn(row)) return;
    setRoutine.reset();
    setGoal.reset();
    setCheckIn.reset();
    switch (row.kind) {
      case "routine":
        setRoutine.mutate({ id: row.routine.id, enabled: on });
        return;
      case "goal":
        setGoal.mutate({ id: row.goal.id, action: on ? "resume" : "pause" });
        return;
      case "check-in":
        setCheckIn.mutate({ setting: row.checkIn, change: { kind: "toggle" } });
        return;
    }
  };
  const line = rowLine(row, starts);
  const warning = !isOff(row) && rowFact(row, starts).tone === "warning";
  return (
    <Item data-routine-state={switchedOn(row) ? "on" : "paused"} size="sm">
      <ItemMedia variant="icon">
        <RowIcon row={row} />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="block w-auto truncate" title={name}>
          {/* The name opens it; the row itself holds the switch, so it is not one big link. */}
          <RowLink row={row}>{name}</RowLink>
        </ItemTitle>
        <ItemDescription className={cn(warning && "text-warning")}>
          {error ? failureSaid(error) : line}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <Switch
          aria-label={name}
          checked={switchedOn(row)}
          disabled={pending}
          onCheckedChange={toggle}
        />
      </ItemActions>
    </Item>
  );
}

/** A goal's row, its own component so only a goal reads its triggers, which its starts are made of. */
function GoalItem({ row }: { row: Extract<MergedRoutine, { kind: "goal" }> }) {
  const triggers = useGoalTriggers(row.goal.id, {
    enabled: row.goal.status === "active",
  });
  const starts = goalStarts(
    row.goal,
    triggers.data
      ?.filter((trigger) => trigger.enabled)
      .map((trigger) => `${KIND_LABEL[trigger.kind]} trigger`),
    row.routines,
    describeEvent,
  );
  return <RoutineItem row={row} starts={starts} />;
}

/**
 * A Bot's routines on its own page, under For you, each with its switch: on or paused, changed right
 * here. Running and lined-up ones first, then the paused ones, as the Routines page orders them, with
 * See all to the Bot's Routines. Before, paused routines were left out and nothing could be switched
 * here. Not drawn for a Bot with no routines, which its Routines row under Settings already says.
 */
export function BotRoutinesSummary({ agentId }: { agentId: string }) {
  const routines = useQuery(routinesQueryOptions());
  const goals = useQuery(responsibilitiesQueryOptions());
  const checkIns = useQuery(proactiveSettingsQueryOptions());
  if (routines.isPending || goals.isPending || checkIns.isPending) return null;

  const all = mergeRoutines({
    routines: routines.data?.routines ?? [],
    goals: goals.data ?? [],
    checkIns: checkIns.data ?? [],
  }).filter((row) => row.agentId === agentId);
  const failed = [routines.error, goals.error, checkIns.error].find(Boolean);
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
          See all
        </Button>
      }
      count={listed.length}
      title="Routines"
    >
      {/* One read failing leaves the others listed, and says so. */}
      {failed ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure(
            failed,
            "Couldn't load all of this Bot's routines. Try again in a moment.",
          )}
        </p>
      ) : null}
      {shown.length > 0 ? (
        <PageRows>
          {shown.map((row, index) => (
            <Fragment key={`${row.kind}:${row.id}`}>
              {index > 0 ? <Separator /> : null}
              {row.kind === "goal" ? (
                <GoalItem row={row} />
              ) : (
                <RoutineItem row={row} />
              )}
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
