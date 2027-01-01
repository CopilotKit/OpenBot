import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useBotLooking } from "@/components/bot-proactivity/use-bot-looking";
import {
  IconArrowUpRight,
  IconBell,
  IconCircleCheck,
  IconClock,
  IconLayoutGrid,
  IconLoader2,
  IconPlayerPause,
  IconPlus,
  IconTarget,
} from "@/components/icons";
import { AdminRoutinesRow } from "@/components/plan-admin/admin-routines";
import { Button } from "@/components/ui/button";
import {
  type BotLooking,
  OFF_FOR_ALL_LABEL,
  PAUSED_LABEL,
} from "@/lib/bot-proactivity/looking";
import { scheduleLine } from "@/lib/bot-proactivity/queries";
import {
  type ScheduleWords,
  useCoordinatorWords,
} from "@/lib/inbox/design-words";
import { OFF_WHILE_READ_ONLY } from "@/lib/licence/read-only-words";
import { loadFailure } from "@/lib/load-failure";
import {
  activeGoals,
  measureFilled,
  measureLine,
  type PlanRecord,
  planRecords,
  recordFact,
  recordMark,
  recordTitle,
  recordWaiting,
  recordWarns,
  showsMeasure,
} from "@/lib/planning/records";
import { responsibilitiesQueryOptions } from "@/lib/responsibilities";
import { routinesQueryOptions } from "@/lib/routines/queries";
import { type PlanBot, usePlanPanel } from "./openers";
import { NewRoutineDialog } from "./routine-dialogs";
import {
  AfterList,
  GoalMeter,
  PlanEmpty,
  PlanLine,
  PlanRowButton,
  RowChevron,
  RowWords,
} from "./rows";

/*
 * A BOT'S ROUTINES AND GOALS TABS. Routines lists everything that runs for the Bot on its own,
 * routines and goals together ("Schedules and goals"); Goals lists its goals, with how many are
 * active. Each row says the one fact worth knowing first (`recordFact`) and opens its own view in
 * the panel. After the list: the Bot's Proactivity, and Routines for all Bots.
 *
 * New routine and Set a goal open the one New routine form, for this Bot, in a dialog over the panel:
 * what the person writes there makes a routine or a goal.
 */

/** The person's routines and goals, as the panel's rows, for one Bot or every Bot. */
export function usePlanRecords(botId?: string) {
  const routines = useQuery(routinesQueryOptions());
  const goals = useQuery(responsibilitiesQueryOptions());
  const records = planRecords({
    routines: routines.data?.routines ?? [],
    goals: goals.data ?? [],
    ...(botId === undefined ? {} : { botId }),
  });
  return {
    records,
    pending: routines.isPending || goals.isPending,
    error: routines.error ?? goals.error,
  };
}

const MARKS = {
  running: IconLoader2,
  done: IconCircleCheck,
  paused: IconPlayerPause,
  goal: IconTarget,
  routine: IconClock,
} as const;

/** One routine's or goal's row: its mark, its title over its one fact, and a chevron to its view. */
export function RecordRow({
  record,
  chat,
  progress = false,
}: {
  record: PlanRecord;
  chat: string | null;
  /**
   * In place of an active goal's one fact, its progress: its numbers over a bar where the server
   * sends them (`goalMeasure`), else the Bot's own words for it, and no bar.
   */
  progress?: boolean;
}) {
  const plan = usePlanPanel();
  const mark = recordMark(record);
  const Mark = MARKS[mark];
  const measure = progress ? showsMeasure(record) : null;
  const words =
    progress &&
    record.kind === "goal" &&
    mark === "goal" &&
    !recordWarns(record)
      ? record.goal.progress.trim()
      : "";
  const line = measure ? measureLine(measure) : words || recordFact(record);
  const waits = recordWaiting(record);
  return (
    <div
      className="plan-record"
      data-plan-kind={record.kind}
      data-plan-waiting={waits ? "" : undefined}
      data-plan-warning={recordWarns(record) ? "" : undefined}
    >
      <PlanRowButton
        id={`plan-${record.kind}-${record.id}`}
        onClick={() =>
          plan.openRecord(
            { kind: record.kind, id: record.id, botId: record.botId },
            { chat },
          )
        }
      >
        <Mark
          aria-hidden
          className={
            mark === "running" ? "plan-row-icon animate-spin" : "plan-row-icon"
          }
        />
        <RowWords meta={line} title={recordTitle(record)}>
          {measure ? <GoalMeter filled={measureFilled(measure)} /> : null}
        </RowWords>
        <RowChevron />
      </PlanRowButton>
      {waits?.conversationId ? (
        <ReviewRun
          channelId={waits.conversationId}
          glyph
          name={recordTitle(record)}
        />
      ) : null}
    </div>
  );
}

/**
 * Review run: opens the conversation a routine's waiting run asks its question in, where the person
 * answers it. Beside the row as its icon alone, as the design puts a routine row's one quick action
 * (.routineRow's glyph), and in place of Run now on its view, in words, as the design's "Review run"
 * is.
 */
export function ReviewRun({
  channelId,
  name,
  glyph = false,
}: {
  channelId: string;
  /** The routine's title, so the link says whose question it opens. */
  name: string;
  /** The row's icon alone, named by its label and its tooltip. */
  glyph?: boolean;
}) {
  return (
    <Link
      aria-label={`Review run: ${name}`}
      className={
        glyph ? "plan-act-link plan-record-glyph" : "plan-act plan-act-link"
      }
      params={{ channelId }}
      title={glyph ? "Review run" : undefined}
      to="/channel/$channelId"
    >
      <IconArrowUpRight aria-hidden />
      {glyph ? null : "Review run"}
    </Link>
  );
}

/** "Every 4 hours", "Off", "Paused": whether and how often the Bot looks on its own. */
export function lookLine(
  looking: BotLooking | null | undefined,
  words: ScheduleWords,
): string {
  if (!looking) return "";
  switch (looking.state) {
    case "off":
      return "Off";
    case "off-for-all":
      return OFF_FOR_ALL_LABEL[looking.by];
    case "paused":
      return PAUSED_LABEL;
    case "read-only":
      return OFF_WHILE_READ_ONLY;
    case "on":
      return scheduleLine(looking.checks, words);
  }
}

/** The rows after a Bot's routines or goals: its Proactivity, and every Bot's routines. */
function PlanPointers({ bot, chat }: { bot: PlanBot; chat: string | null }) {
  const plan = usePlanPanel();
  const looking = useBotLooking(bot.id);
  const words = useCoordinatorWords();
  return (
    <AfterList>
      <AdminRoutinesRow bot={bot} chat={chat} />
      <PlanRowButton
        id={`plan-proactivity-${bot.id}`}
        onClick={() => plan.openProactivity(bot, { chat })}
      >
        <IconBell aria-hidden className="plan-row-icon" />
        <RowWords
          meta={lookLine(looking, words) || undefined}
          title="Proactivity"
        />
        <RowChevron />
      </PlanRowButton>
      <PlanRowButton
        id={`plan-all-routines-${bot.id}`}
        onClick={() => plan.openAllRoutines({ chat })}
      >
        <IconLayoutGrid aria-hidden className="plan-row-icon" />
        <RowWords title="Routines for all Bots" />
        <RowChevron />
      </PlanRowButton>
    </AfterList>
  );
}

/** New routine or Set a goal: the New routine form, for this Bot, in a dialog over the panel. */
function AddButton({ bot, goal }: { bot: PlanBot; goal: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        className="plan-add"
        onClick={() => setOpen(true)}
        size="sm"
        variant="ghost"
      >
        <IconPlus aria-hidden />
        {goal ? "Set a goal" : "New routine"}
      </Button>
      <NewRoutineDialog
        bot={bot}
        goal={goal}
        onOpenChange={setOpen}
        open={open}
      />
    </>
  );
}

export function RoutinesTabView({
  bot,
  chat,
}: {
  bot: PlanBot;
  chat: string | null;
}) {
  const { records, pending, error } = usePlanRecords(bot.id);
  return (
    <div data-plan-view="routines">
      <PlanLine
        action={<AddButton bot={bot} goal={false} />}
        label="Schedules and goals"
      />
      <RecordsBody
        chat={chat}
        empty="Create a routine to give this Bot recurring work."
        error={error}
        pending={pending}
        records={records}
      />
      <PlanPointers bot={bot} chat={chat} />
    </div>
  );
}

export function GoalsTabView({
  bot,
  chat,
}: {
  bot: PlanBot;
  chat: string | null;
}) {
  const { records, pending, error } = usePlanRecords(bot.id);
  const goals = records.filter((record) => record.kind === "goal");
  return (
    <div data-plan-view="goals">
      <div className="plan-line">
        <span className="plan-tally">{activeGoals(goals)} active</span>
        <AddButton bot={bot} goal />
      </div>
      <RecordsBody
        chat={chat}
        empty="Set a goal to track an outcome here."
        error={error}
        pending={pending}
        progress
        records={goals}
      />
      <PlanPointers bot={bot} chat={chat} />
    </div>
  );
}

function RecordsBody({
  records,
  pending,
  error,
  empty,
  chat,
  progress = false,
}: {
  records: PlanRecord[];
  pending: boolean;
  error: Error | null;
  empty: string;
  chat: string | null;
  /** Show an active goal's progress, as the Bot last recorded it, in place of when it starts. */
  progress?: boolean;
}) {
  if (error)
    return (
      <p className="plan-empty" role="alert">
        {loadFailure(
          error,
          "Couldn't load these routines. Try again in a moment.",
        )}
      </p>
    );
  if (pending) return null;
  if (records.length === 0) return <PlanEmpty>{empty}</PlanEmpty>;
  return (
    <>
      {records.map((record) => (
        <RecordRow
          chat={chat}
          key={`${record.kind}:${record.id}`}
          progress={progress}
          record={record}
        />
      ))}
    </>
  );
}
