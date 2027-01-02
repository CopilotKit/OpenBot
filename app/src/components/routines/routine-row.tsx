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
import { useGoalEventSources } from "@/lib/deployment/queries";
import type { ScheduleWords } from "@/lib/inbox/design-words";
import { useCoordinatorWords } from "@/lib/inbox/design-words";
import { stopIfReadOnly, useReadOnly } from "@/lib/licence/read-only";
import { loadFailure } from "@/lib/load-failure";
import {
  changeProactiveSettingMutationOptions,
  checkInPause,
  turnBackOnMutationOptions,
} from "@/lib/proactive";
import { responsibilityActionMutationOptions } from "@/lib/responsibilities";
import {
  isOff,
  isRunning,
  nextRunWords,
  type RowTone,
  rowFact,
  rowName,
} from "@/lib/routines/by-bot";
import { describeEvent, subscriptionStarts } from "@/lib/routines/events";
import {
  checkInWhen,
  goalStarts,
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

/** "1 routine", "3 routines": how a heading counts a list of routines, goals and check-ins. */
export function routineCount(count: number): string {
  return count === 1 ? "1 routine" : `${count} routines`;
}

/**
 * Whether a row is switched on: a routine or check-in that is on, a goal that is active. A check-in
 * whose Bot's Proactivity paused reads off: it doesn't run until it is turned back on.
 */
export function switchedOn(row: MergedRoutine): boolean {
  switch (row.kind) {
    case "routine":
      return row.routine.enabled;
    case "goal":
      return row.goal.status === "active";
    case "check-in":
      return row.checkIn.enabled && !checkInPause(row.checkIn);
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
  const turnBackOn = useMutation(turnBackOnMutationOptions(queryClient));
  // Which way the last press went, for the words of its failure.
  const [wanted, setWanted] = useState(true);
  const error =
    routine.error ?? goal.error ?? checkIn.error ?? turnBackOn.error;
  const toggle = (on: boolean) => {
    // Turning one off is always open; on, it would start work that can't run.
    if (on && stopIfReadOnly()) return;
    routine.reset();
    goal.reset();
    checkIn.reset();
    turnBackOn.reset();
    setWanted(on);
    // Its Bot's Proactivity paused: on is Turn back on, the Bot's Proactivity page's own write.
    if (on && row.kind === "check-in" && checkInPause(row.checkIn)) {
      turnBackOn.mutate({ botId: row.checkIn.botId });
      if (row.checkIn.enabled) return;
    }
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
  const pending =
    routine.isPending ||
    goal.isPending ||
    checkIn.isPending ||
    turnBackOn.isPending;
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

/**
 * Why a row that is on doesn't start by itself, or null when it does: a proactive check while
 * proactivity is off for the person, and any of them while OpenBot is read-only for want of a payment.
 */
const heldBy = (
  row: MergedRoutine,
  off: ProactivityOff,
  readOnly: boolean,
): string | null =>
  blockedLabel(row.kind === "check-in" ? off : null, readOnly);

function RowIcon({ row, held }: { row: MergedRoutine; held: string | null }) {
  if (isRunning(row))
    return <IconLoader2 className="animate-spin motion-reduce:animate-none" />;
  if (isOff(row) || held) return <IconPlayerPause />;
  switch (row.kind) {
    case "routine":
      return <IconClock />;
    case "goal":
      return <IconTarget />;
    case "check-in":
      return <IconEye />;
  }
}

/** The address a row opens: its routine's, goal's or check-in's page. */
function RowLink({
  row,
  className,
  children,
}: {
  row: MergedRoutine;
  className: string;
  children: React.ReactNode;
}) {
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

/** What a paused row still says after "Paused": when it would run, so turning it on is no guess. */
function pausedWhen(row: MergedRoutine, words: ScheduleWords): string | null {
  switch (row.kind) {
    case "routine":
      return scheduleWords(row.routine);
    case "check-in":
      return checkInWhen(row.checkIn, words);
    case "goal":
      return null;
  }
}

/**
 * The line under a row's name, the first of these that applies: running, a warning, paused (with
 * when it would run), held (`heldBy`: with when it would run, and never a next run that won't come),
 * and otherwise when it starts and when it runs next.
 */
export function routineLine(
  row: MergedRoutine,
  starts: string | null,
  words: ScheduleWords,
  off: ProactivityOff = null,
  readOnly = false,
): { text: string; tone: RowTone } {
  const fact = rowFact(row, starts, words);
  if (fact.tone === "muted" && fact.text === "Paused") {
    const when = pausedWhen(row, words);
    return { text: when ? `Paused · ${when}` : "Paused", tone: "muted" };
  }
  if (fact.tone !== "normal") return fact;
  const held = heldBy(row, off, readOnly);
  if (held)
    return {
      text: [held, fact.text].filter(Boolean).join(" · "),
      tone: "muted",
    };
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
  const readOnly = useReadOnly();
  const words = useCoordinatorWords();
  const line = routineLine(row, starts, words, off, readOnly);
  const held = heldBy(row, off, readOnly);
  return (
    <Item
      data-held={control.on && held ? "" : undefined}
      data-routine-state={control.on && !locked ? "on" : "paused"}
      size="sm"
    >
      <ItemMedia variant="icon">
        <RowIcon held={held} row={row} />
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
  const enabled = triggers.data?.filter((trigger) => trigger.enabled);
  const matched = useGoalEventSources();
  const starts = goalStarts(
    row.goal,
    enabled?.map((trigger) => `${KIND_LABEL[trigger.kind]} trigger`),
    row.routines,
    describeEvent,
    // Until the server says which sources it matches, every subscription is named, as before.
    (subscription) =>
      !matched ||
      subscriptionStarts(
        subscription,
        matched,
        (enabled ?? []).map((trigger) => trigger.kind),
      ),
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
