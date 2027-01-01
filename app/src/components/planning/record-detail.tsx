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
import { GoalTriggerStarts } from "@/components/plan-admin/goal-trigger-starts";
import { useSidePanel } from "@/components/redesign-shell/side-panel/side-panel";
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
import { agentListQueryOptions } from "@/lib/agents/queries";
import { deleteQuestion } from "@/lib/delete-question";
import { stopIfReadOnly } from "@/lib/licence/read-only";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { stopIfNeedsCard } from "@/lib/plan/queries";
import {
  goalMeasure,
  measureFilled,
  measureLine,
  type PlanRecord,
  recordFact,
  recordOn,
  recordRunning,
  recordTitle,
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
import { conversationOpens, type RoutineRecord } from "@/lib/routines/queries";
import { runSourceLabel } from "@/lib/routines/run-source";
import { type RunTone, runStatusWords } from "@/lib/routines/words";
import { queryClient } from "@/query-client";
import { usePlanRecords } from "./records-view";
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
 * conversation, a routine's runs, and Delete, which asks first. Every press is the same write the
 * Routines pages make. Edit opens the full page's fields: a routine's Edit screen, a goal's page.
 *
 * Read from the same lists as the panel's rows, so the row and the view are one record.
 */
export function RecordDetail({
  kind,
  id,
}: {
  kind: "routine" | "goal";
  id: string;
  chat: string | null;
}) {
  const { records, pending, error } = usePlanRecords();
  const bots = useQuery(agentListQueryOptions());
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
        <RoutineActions record={record} title={title} />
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
}: {
  record: RoutineRow;
  title: string;
}) {
  const { routine } = record;
  const setEnabled = useMutation(setRoutineEnabledMutationOptions(queryClient));
  const runNow = useMutation(runRoutineNowMutationOptions(queryClient));
  const remove = useMutation(deleteRoutineMutationOptions(queryClient));
  const on = recordOn(record);
  const failed = setEnabled.error ?? runNow.error;
  return (
    <>
      <div className="plan-buttons">
        <RunNow
          on={on}
          onRun={() => runNow.mutate(routine.id)}
          pending={runNow.isPending}
          running={recordRunning(record)}
        />
        <Button
          className="plan-act"
          render={
            <Link
              params={{ routineId: routine.id }}
              to="/routines/schedules/$routineId/edit"
            />
          }
          size="sm"
          variant="ghost"
        >
          <IconPencil aria-hidden />
          Edit
        </Button>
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
          render={
            <Link params={{ goalId: goal.id }} to="/routines/goals/$goalId" />
          }
          size="sm"
          variant="ghost"
        >
          <IconPencil aria-hidden />
          Edit
        </Button>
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
      <GoalTriggerStarts goal={goal} />
      <ConversationRow channelId={goal.conversationId} title={title} />
      <Said error={act.error}>{null}</Said>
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
      {runs.data.map((run) => {
        const said = runStatusWords(run.status, run.stopReason);
        const Mark = said ? RUN_MARKS[said.tone] : IconClock;
        const title = [said?.text, runSourceLabel(run.source)]
          .filter(Boolean)
          .join(" · ");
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
            <RowWords
              meta={run.error ?? relativeTime(run.startedAt)}
              title={title}
            />
            {opens ? (
              <IconArrowUpRight aria-hidden className="plan-row-end" />
            ) : null}
          </>
        );
        return opens ? (
          <Link
            className="plan-row"
            data-run-status={run.status}
            key={run.id}
            params={{ channelId: routine.conversation.id }}
            to="/channel/$channelId"
          >
            {words}
          </Link>
        ) : (
          <div className="plan-row" data-run-status={run.status} key={run.id}>
            {words}
          </div>
        );
      })}
      {runs.hasNextPage ? (
        <div className="plan-buttons">
          <MoreRuns runs={runs} />
        </div>
      ) : null}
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
