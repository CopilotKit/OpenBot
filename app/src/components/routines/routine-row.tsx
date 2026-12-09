import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type * as React from "react";
import { useState } from "react";
import {
  IconClock,
  IconEye,
  IconLoader2,
  IconPlayerPause,
  IconTarget,
} from "@/components/icons";
import { KIND_LABEL } from "@/components/responsibilities/triggers";
import { useGoalTriggers } from "@/components/responsibilities/use-goal-reads";
import {
  blockedLabel,
  type ProactivityOff,
  useProactivityOff,
} from "@/components/suggestions/proactive-panel";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Switch } from "@/components/ui/switch";
import { loadFailure } from "@/lib/load-failure";
import { changeProactiveSettingMutationOptions } from "@/lib/proactive";
import { responsibilityActionMutationOptions } from "@/lib/responsibilities";
import {
  isOff,
  isRunning,
  nextRunWords,
  type RowTone,
  rowFact,
  rowName,
} from "@/lib/routines/by-bot";
import { describeEvent } from "@/lib/routines/events";
import {
  goalStarts,
  intervalLabel,
  type MergedRoutine,
} from "@/lib/routines/merged";
import { setRoutineEnabledMutationOptions } from "@/lib/routines/mutations";
import { scheduleWords } from "@/lib/routines/words";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/**
 * One routine row, the same wherever a list of routines is drawn (the Routines page, a Bot's own
 * page): an icon tile, the name as the link that opens it, one line saying where it stands, and its
 * on/off switch beside the link, never inside it.
 */

/** Whether a row is switched on: a routine or check-in that is on, a goal that is active. */
export function switchedOn(row: MergedRoutine): boolean {
  switch (row.kind) {
    case "routine":
      return row.routine.enabled;
    case "goal":
      return row.goal.status === "active";
    case "check-in":
      return row.checkIn.enabled;
  }
}

/**
 * Turning a row on or off, with the write its own page already makes: a routine is paused and
 * resumed, a goal paused and resumed, a check-in toggled. `failure` says what went wrong and what to
 * do, in the row's own words, or the server's own sentence, calm, when it is holding off.
 */
export function useRoutineSwitch(row: MergedRoutine) {
  const routine = useMutation(setRoutineEnabledMutationOptions(queryClient));
  const goal = useMutation(responsibilityActionMutationOptions(queryClient));
  const checkIn = useMutation(
    changeProactiveSettingMutationOptions(queryClient),
  );
  // Which way the last press went, for the words of its failure.
  const [wanted, setWanted] = useState(true);
  const error = routine.error ?? goal.error ?? checkIn.error;
  const toggle = (on: boolean) => {
    routine.reset();
    goal.reset();
    checkIn.reset();
    setWanted(on);
    switch (row.kind) {
      case "routine":
        routine.mutate({ id: row.routine.id, enabled: on });
        return;
      case "goal":
        goal.mutate({ id: row.goal.id, action: on ? "resume" : "pause" });
        return;
      case "check-in":
        if (on !== row.checkIn.enabled)
          checkIn.mutate({
            setting: row.checkIn,
            change: { kind: "toggle" },
          });
        return;
    }
  };
  const pending = routine.isPending || goal.isPending || checkIn.isPending;
  return {
    /*
     * Where the press put it, from the press, until the read that carries it lands: each of these
     * writes waits for that read before it is done. A refusal ends the write, so the switch goes back
     * and `failure` says why.
     */
    on: pending ? wanted : switchedOn(row),
    pending,
    failure: error
      ? loadFailure(
          error,
          `Couldn't turn it ${wanted ? "on" : "off"}. Try again.`,
        )
      : null,
    toggle,
  };
}

/**
 * A row's on/off switch. A completed goal has none: nothing turns it back on. Pass the hook's result
 * when the row also says the failure; otherwise the switch keeps its own.
 */
export function RoutineSwitch({
  row,
  control,
  locked = false,
}: {
  row: MergedRoutine;
  control?: ReturnType<typeof useRoutineSwitch>;
  /**
   * The admin turned proactivity off for this person, and this row is a proactive check: the switch
   * shows off and can't be pressed, as the person's own switch in Notifications does. Their choice is
   * kept for when the admin turns it back on.
   */
  locked?: boolean;
}) {
  const own = useRoutineSwitch(row);
  const { on, pending, toggle } = control ?? own;
  if (row.kind === "goal" && row.goal.status === "completed") return null;
  return (
    <Switch
      aria-label={rowName(row)}
      checked={on && !locked}
      disabled={pending || locked}
      onCheckedChange={toggle}
    />
  );
}

/** Whether this row is a proactive check that proactivity being off for the person stops. */
export const stoppedBy = (row: MergedRoutine, off: ProactivityOff) =>
  row.kind === "check-in" && off !== null;

/** The glyph a row leads with: running, paused, or its kind. */
export function RowIcon({
  row,
  off,
}: {
  row: MergedRoutine;
  off: ProactivityOff;
}) {
  if (isRunning(row))
    return <IconLoader2 className="animate-spin motion-reduce:animate-none" />;
  if (isOff(row) || stoppedBy(row, off)) return <IconPlayerPause />;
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
 * The address a row opens: its routine's, goal's or check-in's page. `agentId` is the Bot whose
 * Routines page it is on, so the page's back link returns there; `hash` opens the page at a section.
 */
export function RowLink({
  row,
  agentId,
  hash,
  ...props
}: {
  row: MergedRoutine;
  agentId?: string;
  hash?: string;
} & Omit<React.ComponentProps<"a">, "href">) {
  const search = agentId ? { agentId } : {};
  switch (row.kind) {
    case "routine":
      return (
        <Link
          {...props}
          hash={hash}
          params={{ routineId: row.routine.id }}
          search={search}
          to="/routines/schedules/$routineId"
        />
      );
    case "goal":
      return (
        <Link
          {...props}
          hash={hash}
          params={{ goalId: row.goal.id }}
          search={search}
          to="/routines/goals/$goalId"
        />
      );
    case "check-in":
      return (
        <Link
          {...props}
          hash={hash}
          params={{ checkInId: row.checkIn.id }}
          search={search}
          to="/routines/check-ins/$checkInId"
        />
      );
  }
}

/** What a paused row still says after "Paused": when it would run, so turning it on is no guess. */
export function pausedWhen(row: MergedRoutine): string | null {
  switch (row.kind) {
    case "routine":
      return scheduleWords(row.routine);
    case "check-in":
      return `Checks ${intervalLabel(row.checkIn.intervalMinutes).toLowerCase()}`;
    case "goal":
      return null;
  }
}

/**
 * The line under a row's name, the first of these that applies: running, a warning, paused (with
 * when it would run), turned off for all the person's Bots (a proactive check, while their admin or
 * they turned proactivity off: with how often it would look, and never a next run that won't come),
 * and otherwise when it starts and when it runs next.
 */
export function routineLine(
  row: MergedRoutine,
  starts: string | null,
  off: ProactivityOff = null,
): { text: string; tone: RowTone } {
  const fact = rowFact(row, starts);
  if (fact.tone === "muted" && fact.text === "Paused") {
    const when = pausedWhen(row);
    return { text: when ? `Paused · ${when}` : "Paused", tone: "muted" };
  }
  if (fact.tone !== "normal") return fact;
  const stopped = stoppedBy(row, off) ? blockedLabel(off) : null;
  if (stopped) {
    const when = pausedWhen(row);
    return { text: when ? `${stopped} · ${when}` : stopped, tone: "muted" };
  }
  const next = nextRunWords(row);
  return {
    text: [fact.text, next].filter(Boolean).join(" · "),
    tone: "normal",
  };
}

const LINE_CLASS: Record<RowTone, string> = {
  running: "text-foreground",
  warning: "text-warning",
  muted: "",
  normal: "",
};

function RowBody({
  row,
  starts,
}: {
  row: MergedRoutine;
  starts: string | null;
}) {
  const control = useRoutineSwitch(row);
  const off = useProactivityOff();
  const locked = row.kind === "check-in" && off === "admin";
  const name = rowName(row);
  const line = routineLine(row, starts, off);
  return (
    <Item
      data-routine-state={control.on && !locked ? "on" : "paused"}
      size="sm"
    >
      <ItemMedia variant="icon">
        <RowIcon off={off} row={row} />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="block w-auto truncate" title={name}>
          <RowLink
            className="rounded-md outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
            row={row}
          >
            {name}
          </RowLink>
        </ItemTitle>
        <ItemDescription
          className={cn(
            control.failure ? "text-destructive" : LINE_CLASS[line.tone],
          )}
          role={control.failure ? "alert" : undefined}
        >
          {control.failure ?? line.text}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <RoutineSwitch control={control} locked={locked} row={row} />
      </ItemActions>
    </Item>
  );
}

/** A goal's row: its own component, so only an active goal reads its triggers, its starts. */
function GoalBody({ row }: { row: Extract<MergedRoutine, { kind: "goal" }> }) {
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
  return <RowBody row={row} starts={starts} />;
}

/** One routine, goal or check-in, as every list of routines draws it. */
export function RoutineRow({ row }: { row: MergedRoutine }) {
  return row.kind === "goal" ? (
    <GoalBody row={row} />
  ) : (
    <RowBody row={row} starts={null} />
  );
}
