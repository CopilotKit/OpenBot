import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AnimatePresence } from "motion/react";
import { BotOrb } from "@/components/agents/bot-orb";
import {
  IconClock,
  IconEye,
  IconLoader2,
  IconPlayerPause,
  IconTarget,
} from "@/components/icons";
import { KIND_LABEL } from "@/components/responsibilities/triggers";
import { useGoalTriggers } from "@/components/responsibilities/use-goal-reads";
import { Unfold } from "@/components/routines/unfold";
import { Switch } from "@/components/ui/switch";
import { agentQueryOptions } from "@/lib/agents/queries";
import { changeProactiveSettingMutationOptions } from "@/lib/proactive";
import { responsibilityActionMutationOptions } from "@/lib/responsibilities";
import {
  type BotGroup,
  isOff,
  isRunning,
  nextRunWords,
  type RowTone,
  rowFact,
  rowName,
} from "@/lib/routines/by-bot";
import { describeEvent } from "@/lib/routines/events";
import { goalStarts, type MergedRoutine } from "@/lib/routines/merged";
import { setRoutineEnabledMutationOptions } from "@/lib/routines/mutations";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/*
 * The row is a box holding two controls side by side: a link that opens the routine, stretched over
 * the whole row with `after:`, and its on/off switch, raised above that stretch. A switch inside the
 * link would be a control nested in a control.
 */
const ROW_CLASS =
  "relative flex items-center gap-3 rounded-lg px-2 py-2 text-sm hover:bg-muted";

const LINK_CLASS =
  "flex min-w-0 flex-1 flex-col gap-0.5 rounded-lg outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-3 focus-visible:after:ring-ring/50 sm:flex-row sm:items-center sm:gap-3";

const FACT_CLASS: Record<RowTone, string> = {
  running: "text-foreground",
  warning: "text-warning",
  muted: "text-muted-foreground",
  normal: "text-muted-foreground",
};

function RowIcon({ row }: { row: MergedRoutine }) {
  const className = "size-4 shrink-0 text-muted-foreground";
  if (isRunning(row))
    return (
      <IconLoader2
        className={cn(className, "animate-spin motion-reduce:animate-none")}
      />
    );
  if (isOff(row)) return <IconPlayerPause className={className} />;
  switch (row.kind) {
    case "routine":
      return <IconClock className={className} />;
    case "goal":
      return <IconTarget className={className} />;
    case "check-in":
      return <IconEye className={className} />;
  }
}

/**
 * A row's on/off switch, each kind with the write its own page already makes: a routine is paused
 * and resumed, a goal paused and resumed, a check-in toggled. A completed goal has none: nothing
 * turns it back on.
 */
function RowSwitch({ row }: { row: MergedRoutine }) {
  const routine = useMutation(setRoutineEnabledMutationOptions(queryClient));
  const goal = useMutation(responsibilityActionMutationOptions(queryClient));
  const checkIn = useMutation(
    changeProactiveSettingMutationOptions(queryClient),
  );
  const pending = routine.isPending || goal.isPending || checkIn.isPending;
  const failed = Boolean(routine.error || goal.error || checkIn.error);
  if (row.kind === "goal" && row.goal.status === "completed") return null;
  const on =
    row.kind === "routine"
      ? row.routine.enabled
      : row.kind === "goal"
        ? row.goal.status === "active"
        : row.checkIn.enabled;
  return (
    <span className="relative z-10 flex shrink-0 items-center gap-2">
      {failed ? (
        <span className="text-destructive text-xs" role="alert">
          Couldn't switch it
        </span>
      ) : null}
      <Switch
        aria-label={`${rowName(row)}: on`}
        checked={on}
        disabled={pending}
        onCheckedChange={(next) => {
          routine.reset();
          goal.reset();
          checkIn.reset();
          if (row.kind === "routine")
            routine.mutate({ id: row.routine.id, enabled: next });
          else if (row.kind === "goal")
            goal.mutate({ id: row.goal.id, action: next ? "resume" : "pause" });
          else if (next !== row.checkIn.enabled)
            checkIn.mutate({
              setting: row.checkIn,
              change: { kind: "toggle" },
            });
        }}
        size="sm"
      />
    </span>
  );
}

/** A row's line: its icon and name, then its state, and when it runs next where that is known. */
function RowLine({
  row,
  starts,
}: {
  row: MergedRoutine;
  /** A goal's starts in words; the others have none. */
  starts: string | null;
}) {
  const fact = rowFact(row, starts);
  const next = fact.tone === "normal" ? nextRunWords(row) : null;
  return (
    <>
      <span
        className={cn(
          "flex min-w-0 flex-1 items-center gap-3",
          fact.tone === "muted" && "opacity-60",
        )}
      >
        <RowIcon row={row} />
        <span className="truncate">{rowName(row)}</span>
      </span>
      <span className="flex shrink-0 flex-wrap gap-x-1 pl-7 text-sm sm:pl-0">
        <span className={FACT_CLASS[fact.tone]}>{fact.text}</span>
        {next ? (
          <span className="text-muted-foreground">
            <span aria-hidden="true">· </span>
            {next}
          </span>
        ) : null}
      </span>
    </>
  );
}

/**
 * A goal's row. Its own component, so only an active goal reads its triggers (`useGoalTriggers`),
 * which its starts are made of.
 */
function GoalRow({ row }: { row: Extract<MergedRoutine, { kind: "goal" }> }) {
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
  return (
    <div className={ROW_CLASS}>
      <Link
        className={LINK_CLASS}
        params={{ goalId: row.goal.id }}
        to="/routines/goals/$goalId"
      >
        <RowLine row={row} starts={starts} />
      </Link>
      <RowSwitch row={row} />
    </div>
  );
}

/** One row as the Routines page draws it, opening the routine, goal or check-in it is. */
export function GroupRow({ row }: { row: MergedRoutine }) {
  switch (row.kind) {
    case "routine":
      return (
        <div className={ROW_CLASS}>
          <Link
            className={LINK_CLASS}
            params={{ routineId: row.routine.id }}
            to="/routines/schedules/$routineId"
          >
            <RowLine row={row} starts={null} />
          </Link>
          <RowSwitch row={row} />
        </div>
      );
    case "goal":
      return <GoalRow row={row} />;
    case "check-in":
      return (
        <div className={ROW_CLASS}>
          <Link
            className={LINK_CLASS}
            params={{ checkInId: row.checkIn.id }}
            to="/routines/check-ins/$checkInId"
          >
            <RowLine row={row} starts={null} />
          </Link>
          <RowSwitch row={row} />
        </div>
      );
  }
}

/**
 * The name a group heads with. A Bot no list has (one shared with you, or not listed for this
 * person) is read on its own, so its group says its real name; "A Bot" only while that read is on
 * its way or when it fails, as for a Bot that was deleted.
 */
function useGroupName(group: BotGroup): string {
  const bot = useQuery({
    ...agentQueryOptions(group.botId),
    enabled: !group.known,
    retry: false,
  });
  return group.known ? group.name : (bot.data?.name ?? group.name);
}

/** "1 routine", "3 routines". */
function routineCount(count: number): string {
  return count === 1 ? "1 routine" : `${count} routines`;
}

/**
 * One Bot's routines on the Routines page: the Bot's orb, name and how many it has, then one line
 * per row. The name opens the Bot's own Routines page, except for a Bot no list knows, which has none.
 */
export function BotGroupSection({ group }: { group: BotGroup }) {
  const name = useGroupName(group);
  return (
    // Spaced with padding, not margin: the group's height opens and folds, and a margin outside it
    // would jump.
    <section aria-label={name} className="pb-6">
      <div className="flex items-center gap-2 px-2 pb-1.5 text-muted-foreground text-sm">
        <BotOrb name={name} seed={group.seed} size={18} />
        {group.known ? (
          <Link
            className="font-medium text-foreground hover:underline"
            params={{ agentId: group.botId }}
            to="/bots/$agentId/routines"
          >
            {name}
          </Link>
        ) : (
          <span className="font-medium text-foreground">{name}</span>
        )}
        <span className="tabular-nums">{routineCount(group.rows.length)}</span>
      </div>
      {/* A routine made or removed while the page is open opens or folds; the rest just appear. */}
      <AnimatePresence initial={false}>
        {group.rows.map((row) => (
          <Unfold key={`${row.kind}:${row.id}`}>
            <GroupRow row={row} />
          </Unfold>
        ))}
      </AnimatePresence>
    </section>
  );
}
