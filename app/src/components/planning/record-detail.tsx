import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import {
  IconAlertTriangle,
  IconArrowUpRight,
  IconCircleCheck,
  IconClock,
  IconLoader2,
  IconMessageCircle,
  IconPencil,
  IconTrash,
} from "@/components/icons";
import { WorkButton } from "@/components/licence/work-button";
import { useSidePanel } from "@/components/redesign-shell/side-panel/side-panel";
import { useGoalRuns } from "@/components/responsibilities/use-goal-reads";
import { MoreRuns } from "@/components/routines/routine-runs";
import { useRoutineRuns } from "@/components/routines/use-routine-runs";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import type { RunStopReason } from "@/lib/api/generated/model";
import { useNamedBotList } from "@/lib/chief-of-staff/coordinator";
import { deleteQuestion } from "@/lib/delete-question";
import { stopIfReadOnly, useReadOnly } from "@/lib/licence/read-only";
import { OFF_WHILE_READ_ONLY } from "@/lib/licence/read-only-words";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { stopIfNeedsCard } from "@/lib/plan/queries";
import { goalStartsNote } from "@/lib/planning/goal-rules";
import {
  goalMeasure,
  measureFilled,
  measureLine,
  type PlanRecord,
  recordFact,
  recordOn,
  recordRunning,
  recordTitle,
  recordWaiting,
} from "@/lib/planning/records";
import { relativeTime } from "@/lib/relative-time";
import {
  deleteResponsibilityMutationOptions,
  responsibilityActionMutationOptions,
} from "@/lib/responsibilities";
import { routineDoes } from "@/lib/routines/merged";
import {
  deleteRoutineMutationOptions,
  runRoutineNowMutationOptions,
  setRoutineEnabledMutationOptions,
} from "@/lib/routines/mutations";
import {
  conversationOpens,
  type RoutineRecord,
  routinesQueryOptions,
} from "@/lib/routines/queries";
import { runSourceLabel } from "@/lib/routines/run-source";
import { type RunTone, runStatusWords } from "@/lib/routines/words";
import { queryClient } from "@/query-client";
import {
  GoalStartsAdd,
  GoalTriggerStarts,
  useGoalOtherStarts,
} from "./goal-starts-slot";
import { ReviewRun, usePlanRecords } from "./records-view";
import { EditGoalDialog, EditRoutineDialog } from "./routine-dialogs";
import {
  AfterList,
  GoalMeter,
  PlanEmpty,
  PlanLine,
  RowChevron,
  RowWords,
} from "./rows";

/*
 * ONE ROUTINE'S OR GOAL'S VIEW IN THE PANEL: its title, its Bot and its one fact, what it does word for
 * word, Run now and Edit (Complete too, for a goal), its switch (Routine on, Goal on), its
 * conversation, a goal's starts, its runs, and Delete, which asks first. Every press is the same write
 * the Routines pages make. Edit opens the Edit routine form, or a goal's page's Details, in a dialog
 * over the panel.
 *
 * Read from the same lists as the panel's rows, so the row and the view are one record.
 */
export function RecordDetail({
  kind,
  id,
  edit = false,
}: {
  kind: "routine" | "goal";
  id: string;
  chat: string | null;
  /** Open a routine's Edit form over it at once: its Edit address (`/routines/schedules/<id>/edit`). */
  edit?: boolean;
}) {
  const { records, pending, error } = usePlanRecords();
  // Named by the one rule: the coordinator's Bot is the checks across Bots in the new design.
  const bots = useNamedBotList();
  const record = records.find((one) => one.kind === kind && one.id === id);
  if (error)
    return (
      <p className="plan-empty" role="alert">
        {loadFailure(
          error,
          "Couldn't load this routine. Try again in a moment.",
        )}
      </p>
    );
  if (pending) return null;
  if (!record)
    return (
      <p className="plan-empty">
        {kind === "goal"
          ? "This goal was deleted."
          : "This routine was deleted."}
      </p>
    );
  const title = recordTitle(record);
  const botName = bots.data?.find((bot) => bot.id === record.botId)?.name;
  const does =
    record.kind === "goal"
      ? record.goal.instruction
      : routineDoes(record.routine);
  return (
    <div className="plan-page" data-plan-view={`${kind}-detail`}>
      <h2 className="plan-title">{title}</h2>
      <p className="plan-intro">
        {[botName, recordFact(record)].filter(Boolean).join(" · ")}
      </p>
      {does && does !== title ? (
        <p className="plan-instruction">{does}</p>
      ) : null}
      {record.kind === "goal" && record.goal.successCriteria.trim() ? (
        <p className="plan-intro">Done when {record.goal.successCriteria}</p>
      ) : null}
      <GoalProgress record={record} />
      {record.kind === "routine" ? (
        <RoutineActions edit={edit} record={record} title={title} />
      ) : (
        <GoalActions record={record} title={title} />
      )}
    </div>
  );
}

type RoutineRow = Extract<PlanRecord, { kind: "routine" }>;
type GoalRow = Extract<PlanRecord, { kind: "goal" }>;

/** Run now: off while it runs, and while it is switched off. */
function RunNow({
  running,
  on,
  pending,
  onRun,
}: {
  running: boolean;
  on: boolean;
  pending: boolean;
  onRun: () => void;
}) {
  return (
    <WorkButton
      className="plan-act"
      disabled={!on || running || pending}
      onClick={() => {
        if (stopIfNeedsCard()) return;
        onRun();
      }}
      size="sm"
      variant="ghost"
    >
      {running || pending ? (
        <>
          <IconLoader2 aria-hidden className="animate-spin" />
          {pending ? "Starting…" : "Running…"}
        </>
      ) : (
        "Run now"
      )}
    </WorkButton>
  );
}

/** The switch, as a row: its name, what being on means, and the switch. */
function OnRow({
  id,
  label,
  on,
  busy,
  said,
  onChange,
}: {
  id: string;
  label: string;
  on: boolean;
  busy: boolean;
  said: string;
  onChange: (on: boolean) => void;
}) {
  return (
    <div className="plan-row plan-switch">
      <span className="plan-row-words">
        <b>
          <label htmlFor={id}>{label}</label>
        </b>
        <em id={`${id}-said`}>{said}</em>
      </span>
      <Switch
        aria-describedby={`${id}-said`}
        checked={on}
        disabled={busy}
        id={id}
        onCheckedChange={(next) => {
          // Turning it off is always open; on, it would start work that can't run.
          if (next && stopIfReadOnly()) return;
          onChange(next);
        }}
      />
    </div>
  );
}

/** Its conversation, a row that opens it. */
function ConversationRow({
  channelId,
  title,
}: {
  channelId: string;
  title: string;
}) {
  return (
    <Link className="plan-row" params={{ channelId }} to="/channel/$channelId">
      <IconMessageCircle aria-hidden className="plan-row-icon" />
      <RowWords meta={title} title="Open conversation" />
      <RowChevron />
    </Link>
  );
}

function RoutineActions({
  record,
  title,
  edit,
}: {
  record: RoutineRow;
  title: string;
  /** Edit open from the start. */
  edit: boolean;
}) {
  const { routine } = record;
  const setEnabled = useMutation(setRoutineEnabledMutationOptions(queryClient));
  const runNow = useMutation(runRoutineNowMutationOptions(queryClient));
  const remove = useMutation(deleteRoutineMutationOptions(queryClient));
  const on = recordOn(record);
  const failed = setEnabled.error ?? runNow.error;
  const [editing, setEditing] = useState(edit);
  // A run that waits on the person: Review run opens its question, in place of Run now (the design's).
  const waits = recordWaiting(record);
  return (
    <>
      <div className="plan-buttons">
        {waits?.conversationId ? (
          <ReviewRun channelId={waits.conversationId} name={title} />
        ) : (
          <RunNow
            on={on}
            onRun={() => runNow.mutate(routine.id)}
            pending={runNow.isPending}
            running={recordRunning(record)}
          />
        )}
        <Button
          className="plan-act"
          onClick={() => setEditing(true)}
          size="sm"
          variant="ghost"
        >
          <IconPencil aria-hidden />
          Edit
        </Button>
        <EditRoutineDialog
          onOpenChange={setEditing}
          open={editing}
          routine={routine}
        />
      </div>
      <OnRow
        busy={setEnabled.isPending}
        id={`plan-on-${routine.id}`}
        label="Routine on"
        on={on}
        onChange={(enabled) => setEnabled.mutate({ id: routine.id, enabled })}
        said={
          on
            ? "Future runs follow this schedule."
            : "Paused. Nothing starts it until you turn it on."
        }
      />
      {conversationOpens(routine) ? (
        <ConversationRow
          channelId={routine.conversation.id}
          title={routine.conversation.title ?? "Untitled conversation"}
        />
      ) : null}
      <Said error={failed}>
        {runNow.isSuccess ? "Started. It shows under Runs." : null}
      </Said>
      <PlanLine label="Runs" />
      <RunRows routine={routine} />
      <DeleteRecord
        name={title}
        noun="routine"
        remove={remove}
        removeId={routine.id}
      />
    </>
  );
}

function GoalActions({ record, title }: { record: GoalRow; title: string }) {
  const { goal } = record;
  const act = useMutation(responsibilityActionMutationOptions(queryClient));
  const remove = useMutation(deleteResponsibilityMutationOptions(queryClient));
  const completed = goal.status === "completed";
  const on = recordOn(record);
  const [editing, setEditing] = useState(false);
  return (
    <>
      <div className="plan-buttons">
        {completed ? null : (
          <RunNow
            on={on}
            onRun={() => act.mutate({ id: goal.id, action: "run" })}
            pending={act.isPending && act.variables?.action === "run"}
            running={recordRunning(record)}
          />
        )}
        {completed ? null : (
          <Button
            className="plan-act"
            disabled={act.isPending}
            onClick={() => act.mutate({ id: goal.id, action: "complete" })}
            size="sm"
            variant="ghost"
          >
            <IconCircleCheck aria-hidden />
            Complete
          </Button>
        )}
        <Button
          className="plan-act"
          onClick={() => setEditing(true)}
          size="sm"
          variant="ghost"
        >
          <IconPencil aria-hidden />
          Edit
        </Button>
        <EditGoalDialog goal={goal} onOpenChange={setEditing} open={editing} />
      </div>
      {completed ? null : (
        <OnRow
          busy={act.isPending}
          id={`plan-on-${goal.id}`}
          label="Goal on"
          on={on}
          onChange={(enabled) =>
            act.mutate({ id: goal.id, action: enabled ? "resume" : "pause" })
          }
          said={
            on
              ? "Its Bot works toward it when it starts."
              : "Paused. Nothing starts it until you turn it on."
          }
        />
      )}
      <ConversationRow channelId={goal.conversationId} title={title} />
      <Said error={act.error}>{null}</Said>
      <GoalStarts goal={goal} />
      <PlanLine label="Runs" />
      <GoalRunRows goal={goal} />
      <DeleteRecord
        name={title}
        noun="goal"
        remove={remove}
        removeId={goal.id}
      />
    </>
  );
}

/**
 * A goal's progress: its numbers over a bar where the server sends them (`goalMeasure`), else the
 * Bot's own words for it, with no bar.
 */
function GoalProgress({ record }: { record: PlanRecord }) {
  if (record.kind !== "goal") return null;
  const words = record.goal.progress.trim();
  const measure =
    record.goal.status === "active" ? goalMeasure(record.goal) : null;
  if (!measure) return words ? <p className="plan-intro">{words}</p> : null;
  return (
    <div className="plan-progress">
      <p className="plan-intro">{measureLine(measure)}</p>
      <GoalMeter filled={measureFilled(measure)} />
      {words ? <p className="plan-intro">{words}</p> : null}
    </div>
  );
}

/** How a run's row starts, by what its status means (`runStatusWords`). */
const RUN_MARKS: Record<RunTone, typeof IconClock> = {
  queued: IconClock,
  running: IconLoader2,
  success: IconCircleCheck,
  failure: IconAlertTriangle,
  attention: IconAlertTriangle,
  waiting: IconClock,
};

/**
 * A routine's runs, newest first, as rows: how it went and what started it, over when. Each opens the
 * conversation it ran in. Older runs on Show more, as the routine's page reads them.
 */
function RunRows({ routine }: { routine: RoutineRecord }) {
  const runs = useRoutineRuns(routine.id);
  if (runs.isPending) return null;
  if (runs.error)
    return (
      <p className="plan-reason" role="alert">
        {failureSaid(runs.error)}
      </p>
    );
  if (!runs.data?.length) return <PlanEmpty>No runs yet.</PlanEmpty>;
  const opens = conversationOpens(routine);
  return (
    <>
      {runs.data.map((run) => (
        <RunRow
          channelId={opens ? routine.conversation.id : null}
          key={run.id}
          meta={run.error ?? relativeTime(run.startedAt)}
          source={runSourceLabel(run.source)}
          status={run.status}
          stopReason={run.stopReason}
        />
      ))}
      {runs.hasNextPage ? (
        <div className="plan-buttons">
          <MoreRuns runs={runs} />
        </div>
      ) : null}
    </>
  );
}

/**
 * A goal's runs, newest first, as a routine's are: how it went, over when and, where it didn't go
 * well, why. Each opens the goal's conversation. Older runs on Show more.
 */
function GoalRunRows({ goal }: { goal: GoalRow["goal"] }) {
  const runs = useGoalRuns(goal.id);
  if (runs.isPending) return null;
  if (runs.error)
    return (
      <p className="plan-reason" role="alert">
        {failureSaid(runs.error)}
      </p>
    );
  if (!runs.data.length) return <PlanEmpty>No runs yet.</PlanEmpty>;
  return (
    <>
      {runs.data.map((run) => (
        <RunRow
          channelId={goal.conversationId}
          key={run.id}
          meta={[relativeTime(run.startedAt ?? run.createdAt), run.error]
            .filter(Boolean)
            .join(" · ")}
          status={run.status}
          stopReason={run.stopReason}
        />
      ))}
      {runs.hasNextPage ? (
        <div className="plan-buttons">
          <MoreRuns runs={runs} />
        </div>
      ) : null}
    </>
  );
}

/** One run's row: its mark, how it went (and what started it), over `meta`; a link to its conversation. */
function RunRow({
  status,
  stopReason,
  source,
  meta,
  channelId,
}: {
  status: string;
  stopReason?: RunStopReason | null;
  source?: string;
  meta: string;
  /** The conversation it ran in, or null where that can't be opened. */
  channelId: string | null;
}) {
  const said = runStatusWords(status, stopReason);
  const Mark = said ? RUN_MARKS[said.tone] : IconClock;
  const title = [said?.text, source].filter(Boolean).join(" · ");
  const words = (
    <>
      <Mark
        aria-hidden
        className={
          said?.tone === "running"
            ? "plan-row-icon animate-spin"
            : "plan-row-icon"
        }
      />
      <RowWords meta={meta} title={title} />
      {channelId ? (
        <IconArrowUpRight aria-hidden className="plan-row-end" />
      ) : null}
    </>
  );
  return channelId ? (
    <Link
      className="plan-row"
      data-run-status={status}
      params={{ channelId }}
      to="/channel/$channelId"
    >
      {words}
    </Link>
  ) : (
    <div className="plan-row" data-run-status={status}>
      {words}
    </div>
  );
}

/**
 * A goal's starts (.pStartLabel): its schedules, each a row with its switch, as the goal's page lists
 * them (`GoalSchedules`), then what else starts it (`GoalTriggerStarts`). The switch is the same write
 * the goal's page makes. A completed goal's schedules keep their rows and lose their switch's use.
 */
function GoalStarts({ goal }: { goal: GoalRow["goal"] }) {
  const routines = useQuery(routinesQueryOptions());
  const setEnabled = useMutation(setRoutineEnabledMutationOptions(queryClient));
  const readOnly = useReadOnly();
  const schedules = (routines.data?.routines ?? []).filter(
    (routine) => routine.goalId === goal.id,
  );
  const completed = goal.status === "completed";
  const paused = goal.status === "paused";
  // Any start at all: a schedule, an app event or a trigger. Unknown until each of those is read.
  const others = useGoalOtherStarts(goal);
  const has =
    schedules.length > 0 || others === true
      ? true
      : routines.isSuccess && others === false
        ? false
        : undefined;
  const { shown, note: intro } = goalStartsNote(goal.status, has);
  if (!shown) return null;
  return (
    <>
      <PlanLine action={<GoalStartsAdd goal={goal} />} label="Starts" />
      {intro ? <p className="plan-intro">{intro}</p> : null}
      {routines.error ? (
        <p className="plan-reason" role="alert">
          {loadFailure(
            routines.error,
            "Couldn't load this goal's schedules. Try again in a moment.",
          )}
        </p>
      ) : null}
      {schedules.map((routine) => (
        <OnRow
          busy={
            completed ||
            (setEnabled.isPending && setEnabled.variables?.id === routine.id)
          }
          id={`plan-schedule-${routine.id}`}
          key={routine.id}
          label={routine.schedule}
          on={routine.enabled}
          onChange={(enabled) => setEnabled.mutate({ id: routine.id, enabled })}
          said={
            completed
              ? "The goal is completed, so this schedule won't start it again."
              : !routine.enabled
                ? "Off. This schedule won't start it."
                : paused
                  ? `Starts it again when you resume it · ${routine.timezone}`
                  : readOnly
                    ? `${OFF_WHILE_READ_ONLY} · ${routine.timezone}`
                    : `Starts it on a schedule · ${routine.timezone}`
          }
        />
      ))}
      <GoalTriggerStarts goal={goal} />
      <Said error={setEnabled.error}>{null}</Said>
    </>
  );
}

/** What a press said: its failure, in red, or what it started. */
function Said({
  error,
  children,
}: {
  error: Error | null;
  children: ReactNode;
}) {
  if (error)
    return (
      <p className="plan-reason" role="alert">
        {failureSaid(error)}
      </p>
    );
  return children ? (
    <p className="plan-reason" role="status">
      {children}
    </p>
  ) : null;
}

/** Delete, after the list: it asks first, then goes back to where the view was opened from. */
function DeleteRecord({
  noun,
  name,
  remove,
  removeId,
}: {
  noun: "routine" | "goal";
  name: string;
  remove: {
    mutate: (id: string, options: { onSuccess: () => void }) => void;
    isPending: boolean;
    error: Error | null;
    reset: () => void;
  };
  removeId: string;
}) {
  const panel = useSidePanel();
  const [confirming, setConfirming] = useState(false);
  return (
    <AfterList>
      <Button
        className="plan-act plan-delete"
        onClick={() => {
          remove.reset();
          setConfirming(true);
        }}
        size="sm"
        variant="ghost"
      >
        <IconTrash aria-hidden />
        Delete {noun}
      </Button>
      <Dialog onOpenChange={setConfirming} open={confirming}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {deleteQuestion(name, `Delete this ${noun}?`)}
            </DialogTitle>
            <DialogDescription>
              This {noun} stops for good. You can't undo this.
            </DialogDescription>
          </DialogHeader>
          {remove.error ? (
            <p className="plan-reason" role="alert">
              {failureSaid(remove.error)}
            </p>
          ) : null}
          <DialogFooter className="mt-4">
            <Button
              onClick={() => setConfirming(false)}
              size="sm"
              type="button"
              variant="outline"
            >
              Cancel
            </Button>
            <Button
              disabled={remove.isPending}
              onClick={() =>
                remove.mutate(removeId, {
                  onSuccess: () => {
                    setConfirming(false);
                    panel.back();
                  },
                })
              }
              size="sm"
              type="button"
              variant="destructive"
            >
              {remove.isPending ? "Deleting…" : `Delete ${noun}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AfterList>
  );
}
