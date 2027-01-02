import { useMutation, useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import {
  IconChevronRight,
  IconLayoutSidebarRight,
  IconPlayerPlayCircle,
  IconPlus,
} from "@/components/icons";
import { WorkButton } from "@/components/licence/work-button";
import { useSidePanelIfAny } from "@/components/redesign-shell/side-panel/side-panel";
import { PlaceLink } from "@/components/tasks-list/place-link";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { TaskListEntry } from "@/lib/api/generated/model";
import { botLifecycleQueryOptions } from "@/lib/bot-lifecycle/queries";
import { useNamedBot } from "@/lib/chief-of-staff/coordinator";
import { useItemConversations } from "@/lib/deployment/queries";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { stopIfNeedsCard } from "@/lib/plan/queries";
import { rowIcon, rowStatus } from "@/lib/planning/bot-tasks";
import { askForPlanRow, type PlanTab } from "@/lib/planning/plan-tab";
import {
  measureFilled,
  type PlanRecord,
  recordFact,
  recordRunning,
  recordTitle,
  recordWarns,
  showsMeasure,
} from "@/lib/planning/records";
import {
  compactFact,
  goalTally,
  TILE_ROWS,
  tileGoals,
  tileRoutines,
  tileTasks,
  useWorkPanelsShown,
} from "@/lib/planning/work-panels";
import { runRoutineNowMutationOptions } from "@/lib/routines/mutations";
import { WAITING_STATUS } from "@/lib/routines/words";
import { entryPlace } from "@/lib/tasks-list/place";
import { tasksListQueryOptions } from "@/lib/tasks-list/queries";
import { queryClient } from "@/query-client";
import {
  ALL_ROUTINES_PANEL,
  PLAN_PANEL,
  PLAN_RECORD_PANEL,
  type PlanBot,
  PROACTIVITY_PANEL,
  usePlanPanel,
} from "./openers";
import { GiveTaskDialog } from "./plan-head";
import { usePlanRecords } from "./records-view";
import { NewRoutineDialog } from "./routine-dialogs";
import { RowWords } from "./rows";
import { TASK_ICONS } from "./tasks-view";
import { useGiveTask } from "./use-give-task";

/*
 * A BOT'S WORK PANELS, beside its main chat (the design's `#floatPlans` and `#toggleFloats`): three
 * summaries, Tasks, Routines and Goals, each its title (which opens the Bot's plan panel on that
 * tab), its add button, a few rows and "View all" when there are more.
 *
 * - They start hidden. Show work panels in the chat's head shows them, and the choice is remembered
 *   in this browser (lib/planning/work-panels.ts).
 * - Only in a Bot's main chat, and only where the conversation is at least 790px wide (planning.css):
 *   narrower, and on a phone, the head's Tasks, Routines and Goals stay the way to them.
 * - While they show, the head's Tasks, Routines and Goals step aside: the summaries are the way in.
 * - A view of the plan panel (a tab, a routine, a goal) takes their place while it is open, as the
 *   design's single detail replaces the preview stack.
 *
 * Every row and count is the server's: the Tasks list, the routines and the goals, the reads the plan
 * panel makes. A Bot reads the same through `manage_tasks_list`, `list_routines` and `list_goals`.
 */

/** The side panel's views of a Bot's plan: while one is open, it stands in for the summaries. */
const PLAN_VIEWS = new Set([
  PLAN_PANEL,
  PLAN_RECORD_PANEL,
  ALL_ROUTINES_PANEL,
  PROACTIVITY_PANEL,
]);

/** The aside's id, which the head's toggle controls. */
export const WORK_PANELS_ID = "work-panels";

/** Whether a view of the plan panel is open, standing in for the summaries. */
function usePlanViewOpen(): boolean {
  const name = useSidePanelIfAny()?.current?.name;
  return name !== undefined && PLAN_VIEWS.has(name);
}

/**
 * Show work panels, in a Bot's main chat's head. Pressed while a view of the plan panel stands in
 * for them, it closes that view first, as the design's does.
 */
export function WorkPanelsToggle() {
  const [shown, setShown] = useWorkPanelsShown();
  const panel = useSidePanelIfAny();
  const covered = usePlanViewOpen();
  const label = shown ? "Hide work panels" : "Show work panels";
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            aria-controls={shown ? WORK_PANELS_ID : undefined}
            aria-expanded={shown}
            aria-label={label}
            className="work-panels-toggle"
            data-slot="work-panels-toggle"
            onClick={() => {
              if (covered) panel?.close({ focus: false });
              setShown(!shown);
            }}
            size="icon"
            variant="ghost"
          >
            <IconLayoutSidebarRight aria-hidden className="size-4.5" />
          </Button>
        }
      />
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

/** Whether the summaries are drawn beside this chat now: shown, and no plan view in their place. */
export function useWorkPanelsDrawn(): boolean {
  const [shown] = useWorkPanelsShown();
  const covered = usePlanViewOpen();
  return shown && !covered;
}

/**
 * A Bot's main chat's body (`children`: its transcript and message box) and, while they are drawn,
 * its work panels in a lane beside it. The conversation around it carries `work-conversation`, so the
 * lane shows only where it is wide enough (work-panels.css).
 */
export function WorkLane({
  bot,
  chat,
  children,
}: {
  /** A phone or a Bot that hasn't loaded yet has no panels. */
  bot: PlanBot | null;
  chat: string;
  children: ReactNode;
}) {
  const drawn = useWorkPanelsDrawn();
  return (
    <div className="work-lane">
      <div className="work-lane-chat">{children}</div>
      {bot && drawn ? <WorkPanels bot={bot} chat={chat} /> : null}
    </div>
  );
}

/** The three summaries, in the lane beside the chat. */
export function WorkPanels({ bot, chat }: { bot: PlanBot; chat: string }) {
  return (
    <aside
      aria-label="Bot work panels"
      className="work-panels"
      data-slot="work-panels"
      id={WORK_PANELS_ID}
    >
      <TasksTile bot={bot} chat={chat} />
      <RecordsTile bot={bot} chat={chat} tab="routines" />
      <RecordsTile bot={bot} chat={chat} tab="goals" />
    </aside>
  );
}

const TITLES: Record<PlanTab, string> = {
  tasks: "Tasks",
  routines: "Routines",
  goals: "Goals",
};

/** What a summary's add button and empty row say. */
function addWords(tab: PlanTab, name: string): { add: string; empty: string } {
  switch (tab) {
    case "tasks":
      return { add: `Give a task to ${name}`, empty: `Give ${name} a task` };
    case "routines":
      return { add: "Schedule a routine", empty: "Schedule a routine" };
    case "goals":
      return { add: "Set a goal", empty: "Set a goal" };
  }
}

/** One icon button in a summary, named for what it does, with its name as its tooltip. */
function TileButton({
  label,
  onClick,
  icon,
  className,
  starts = false,
}: {
  label: string;
  onClick: () => void;
  icon: ReactNode;
  className?: string;
  /** Run now starts work. Add just opens the editor. */
  starts?: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <WorkButton
            aria-label={label}
            className={className ?? "work-tile-button"}
            onClick={onClick}
            size="icon"
            starts={starts}
            variant="ghost"
          >
            {icon}
          </WorkButton>
        }
      />
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * One summary: its title (to the Bot's plan panel on its tab), its add button, its rows, and after
 * them "View all" with the whole count where there are more, or, with none, the add as a row.
 * Nothing while the rows load: a list still on its way never says it is empty.
 */
function Tile({
  bot,
  chat,
  tab,
  add,
  rows,
  count,
  pending,
  error,
}: {
  bot: PlanBot;
  chat: string;
  tab: PlanTab;
  add: () => void;
  rows: ReactNode[];
  count: number;
  pending: boolean;
  error: Error | null;
}) {
  const plan = usePlanPanel();
  const title = TITLES[tab];
  // Named by the one rule: the coordinator's Bot is the checks across Bots in the new design.
  const words = addWords(tab, useNamedBot(bot).name);
  const titleId = `work-tile-${tab}`;
  const openTab = () => plan.openTab(bot, tab, { chat });
  return (
    <section aria-labelledby={titleId} className="work-tile" data-tile={tab}>
      <div className="work-tile-head">
        <button
          className="work-tile-title"
          id={titleId}
          onClick={openTab}
          title={`View ${title.toLowerCase()}`}
          type="button"
        >
          {title}
          <IconChevronRight aria-hidden />
        </button>
        <TileButton
          icon={<IconPlus aria-hidden />}
          label={words.add}
          onClick={add}
        />
      </div>
      <div className="work-tile-body">
        {error ? (
          <p className="work-tile-note" role="alert">
            {loadFailure(error, "Couldn't load this. Try again in a moment.")}
          </p>
        ) : pending ? null : count === 0 ? (
          <button className="work-tile-more" onClick={add} type="button">
            {words.empty}
          </button>
        ) : (
          <>
            {rows}
            {count > rows.length ? (
              <button
                aria-label={`View all ${count} ${title.toLowerCase()}`}
                className="work-tile-more"
                onClick={openTab}
                type="button"
              >
                View all {count}
                <IconChevronRight aria-hidden />
              </button>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}

/* ---------- Tasks ---------- */

function TasksTile({ bot, chat }: { bot: PlanBot; chat: string }) {
  const list = useQuery(tasksListQueryOptions());
  const giveTask = useGiveTask(bot.id);
  const [giving, setGiving] = useState(false);
  const entries = tileTasks(list.data?.entries ?? [], bot.id);
  return (
    <>
      <Tile
        add={() => setGiving(true)}
        bot={bot}
        chat={chat}
        count={entries.length}
        error={list.error}
        pending={list.isPending}
        rows={entries
          .slice(0, TILE_ROWS.tasks)
          .map((entry) => (
            <TaskTileRow bot={bot} chat={chat} entry={entry} key={entry.id} />
          ))}
        tab="tasks"
      />
      <GiveTaskDialog
        bot={bot}
        giveTask={giveTask}
        onOpenChange={setGiving}
        open={giving}
      />
    </>
  );
}

/**
 * A task's row: its icon, its title over what it asks or is on. What a Bot found opens for review, and
 * a task the Bot is working on opens where it works, each where everything else opens them. Anything
 * else opens the Bot's Tasks with the row brought forward and what it waits on open under it.
 */
function TaskTileRow({
  entry,
  bot,
  chat,
}: {
  entry: TaskListEntry;
  bot: PlanBot;
  chat: string;
}) {
  const plan = usePlanPanel();
  const itemPages = useItemConversations();
  const place = entryPlace(entry, { itemPages });
  const kind = rowIcon(entry);
  const Glyph = TASK_ICONS[kind];
  const words = (
    <>
      <Glyph
        aria-hidden
        className={
          kind === "working" ? "work-row-icon animate-spin" : "work-row-icon"
        }
      />
      <RowWords meta={rowStatus(entry)} title={entry.title} />
    </>
  );
  const opensAtSource =
    (kind === "found" || entry.state === "being_handled") &&
    place !== null &&
    place.kind !== "answer";
  return (
    <div className="work-task" data-entry={entry.id}>
      {opensAtSource ? (
        <PlaceLink className="work-row" place={place}>
          {words}
        </PlaceLink>
      ) : (
        <button
          className="work-row"
          onClick={() => {
            askForPlanRow(bot.id, entry.id);
            plan.openTasks(bot, { chat });
          }}
          type="button"
        >
          {words}
        </button>
      )}
    </div>
  );
}

/* ---------- Routines and Goals ---------- */

function RecordsTile({
  bot,
  chat,
  tab,
}: {
  bot: PlanBot;
  chat: string;
  tab: "routines" | "goals";
}) {
  const { records, pending, error } = usePlanRecords(bot.id);
  const [making, setMaking] = useState(false);
  const goals = tab === "goals";
  const shown = goals ? tileGoals(records) : tileRoutines(records);
  return (
    <>
      <Tile
        add={() => setMaking(true)}
        bot={bot}
        chat={chat}
        count={shown.length}
        error={error}
        pending={pending}
        rows={shown
          .slice(0, goals ? TILE_ROWS.goals : TILE_ROWS.routines)
          .map((record) =>
            goals && showsMeasure(record) ? (
              <GoalTileRow chat={chat} key={record.id} record={record} />
            ) : (
              <RecordTileRow chat={chat} key={record.id} record={record} />
            ),
          )}
        tab={tab}
      />
      <NewRoutineDialog
        bot={bot}
        goal={goals}
        onOpenChange={setMaking}
        open={making}
      />
    </>
  );
}

/**
 * A routine's row (or a goal with nothing to measure): its title over its one fact, said short, and
 * Run now where it can start now, as the design's row offers it.
 */
function RecordTileRow({ record, chat }: { record: PlanRecord; chat: string }) {
  const plan = usePlanPanel();
  const title = recordTitle(record);
  return (
    <div
      className="work-record"
      data-plan-kind={record.kind}
      data-plan-warning={recordWarns(record) ? "" : undefined}
    >
      <button
        className="work-row"
        id={`work-${record.kind}-${record.id}`}
        onClick={() =>
          plan.openRecord(
            { kind: record.kind, id: record.id, botId: record.botId },
            { chat },
          )
        }
        type="button"
      >
        <RowWords meta={compactFact(recordFact(record))} title={title} />
      </button>
      {record.kind === "routine" ? (
        <RunNow record={record} title={title} />
      ) : null}
    </div>
  );
}

/**
 * Run now, on a routine that can start now: switched on, not running or waiting on the person, its
 * conversation there, and its Bot not paused. The server says if it refuses, under the row.
 */
function RunNow({
  record,
  title,
}: {
  record: Extract<PlanRecord, { kind: "routine" }>;
  title: string;
}) {
  const lifecycle = useQuery(botLifecycleQueryOptions(record.botId));
  const run = useMutation(runRoutineNowMutationOptions(queryClient));
  const routine = record.routine;
  const ready =
    routine.enabled &&
    !recordRunning(record) &&
    routine.lastRun?.status !== WAITING_STATUS &&
    !routine.conversation.gone &&
    lifecycle.data?.paused === false;
  if (!ready && !run.error) return null;
  return (
    <>
      {ready ? (
        <TileButton
          className="work-tile-button work-run"
          icon={<IconPlayerPlayCircle aria-hidden />}
          label={`Run ${title} now`}
          onClick={() => {
            if (run.isPending || stopIfNeedsCard()) return;
            run.mutate(record.id);
          }}
          starts
        />
      ) : null}
      {run.error ? (
        <p className="work-tile-note" role="alert">
          {failureSaid(run.error)}
        </p>
      ) : null}
    </>
  );
}

/** An active goal's row: its title and its numbers on one line, its progress drawn under them. */
function GoalTileRow({ record, chat }: { record: PlanRecord; chat: string }) {
  const plan = usePlanPanel();
  const measure = showsMeasure(record);
  if (!measure) return null;
  const filled = Math.round(measureFilled(measure) * 10) / 10;
  return (
    <button
      className="work-goal"
      id={`work-goal-${record.id}`}
      onClick={() =>
        plan.openRecord(
          { kind: "goal", id: record.id, botId: record.botId },
          { chat },
        )
      }
      type="button"
    >
      <span className="work-goal-words">
        {/* The title gives way to the numbers, which always show in full. */}
        <span className="work-goal-line">
          <b>{recordTitle(record)}</b>
          <small>{goalTally(measure)}</small>
        </span>
        <span aria-hidden className="work-goal-track" data-filled={filled}>
          <i style={{ width: `${filled}%` }} />
        </span>
      </span>
    </button>
  );
}
