import { stopJobsCount } from "@openbot/shared/tool-name";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, type ReactNode } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { useKnownBot } from "@/components/agents/known-bots";
import { useApprovalOfCall } from "@/components/approvals/requests-here";
import { IconPlayerStop } from "@/components/icons";
import { HandRow } from "@/components/tasks/hand-row";
import { cardState } from "@/components/tasks/task-thread";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { useRedesign } from "@/lib/deployment/queries";
import {
  type BotTask,
  jobStateOf,
  TASK_DONE_LABEL,
  TASK_FAILED_LABEL,
  TASK_STOPPED_LABEL,
  taskQueryOptions,
} from "@/lib/tasks/queries";
import {
  AdminChangeCard,
  BeforeAfter,
  CardLabel,
  CardRows,
} from "./admin-card-parts";
import { changeViewOf } from "./admin-tool-results";
import type { SettingsToolCardProps } from "./registry";

/**
 * `stop_jobs`, drawn: "stop everything" asked of a Bot. The Bot names the jobs this conversation
 * handed out that are still going, and the person is asked once for the whole set (the new design's
 * orchestrator rule: "For 'stop everything', the Bot lists the active jobs it can stop in this chat.
 * It asks once for that set. Later jobs, other Bots and future schedules stay separate.").
 *
 * The approval card lists the set, one row a job: its title, its Bot's orb, and where it stands now
 * against Stopped. Each row reads its job live, so a job that finishes while the card waits says so;
 * the server's words for each job stand in until that read answers. Once allowed, the chat card lists
 * the same rows, each as this stop left it, each a way into the job's subthread, under the sentence
 * the server wrote for the set. Drawn from the tool's structured output and the live job reads alone,
 * so a reload draws the same.
 *
 * The rows are the new design's hand-off rows (`HandRow`, the prototype's `orchestration.link`):
 * stopped work is a quiet citation there. Today's design draws them as the settings cards' rows.
 * Stacked for the chat column, one job under another.
 */

/** Where a job stands, in the job's own words (`TaskJobState`). */
type JobState =
  | "accepted"
  | "at_work"
  | "waiting_for_you"
  | "succeeded"
  | "failed"
  | "stopped";

const JOB_STATES = new Set<string>([
  "accepted",
  "at_work",
  "waiting_for_you",
  "succeeded",
  "failed",
  "stopped",
]);

/** Where a job stands, as the approval card's rows say it (the server's words for the same). */
const STATE_WORDS: Record<JobState, string> = {
  accepted: "Queued",
  at_work: "Working",
  waiting_for_you: "Waiting for you",
  succeeded: TASK_DONE_LABEL,
  failed: TASK_FAILED_LABEL,
  stopped: TASK_STOPPED_LABEL,
};

/** A job that had already ended when the stop reached it, in words. */
const OVER_WORDS: Record<JobState, string> = {
  ...STATE_WORDS,
  succeeded: "Already done",
  stopped: "Already stopped",
};

/** A job that can still be stopped: it hasn't ended. */
const stoppable = (state: JobState): boolean =>
  state === "accepted" || state === "at_work" || state === "waiting_for_you";

/** What this stop did to one job, once allowed. */
type Outcome = "stopped" | "already_over";

/** One job of the set, as a row draws it. */
type JobRow = {
  taskId: string;
  title: string;
  /** Its subthread, where the server said it. */
  channelId?: string;
  /** Where it stood when the server last said, for before the live read answers. */
  said?: JobState;
  outcome?: Outcome;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string =>
  typeof value === "string" ? value : "";
const stateOf = (value: unknown): JobState | undefined =>
  typeof value === "string" && JOB_STATES.has(value)
    ? (value as JobState)
    : undefined;

/** The jobs in the tool's answer, read tolerantly: a field this app doesn't know is ignored. */
function jobsOf(value: unknown): JobRow[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isObject).flatMap((job): JobRow[] => {
    if (typeof job.taskId !== "string" || !job.taskId) return [];
    const said = stateOf(job.state);
    const outcome =
      job.outcome === "stopped" || job.outcome === "already_over"
        ? job.outcome
        : undefined;
    return [
      {
        taskId: job.taskId,
        title: text(job.title),
        ...(text(job.conversationId)
          ? { channelId: text(job.conversationId) }
          : {}),
        ...(said ? { said } : {}),
        ...(outcome ? { outcome } : {}),
      },
    ];
  });
}

/**
 * The set an approval asks about: the jobs its preview keys by id (`before`, in the order the server
 * read them, the order of its `changes`), each titled by its row in `changes`. Only those: never the
 * ids the call named, which hold the jobs that had already ended, stopped by nobody (the count every
 * surface gives, `stopJobsCount`).
 */
function waitingRowsOf(change: unknown): JobRow[] {
  const preview = isObject(change) ? change : {};
  const before = isObject(preview.before) ? preview.before : {};
  const lines = Array.isArray(preview.changes)
    ? preview.changes.filter(isObject)
    : [];
  return Object.keys(before).map((taskId, at) => {
    const said = stateOf(before[taskId]);
    return {
      taskId,
      title: text(lines[at]?.label),
      ...(said ? { said } : {}),
    };
  });
}

/** Where a job stands now, from its live record: the job state its server says, else its status. */
function liveStateOf(task: BotTask | null | undefined): JobState | undefined {
  if (!task) return undefined;
  const job = jobStateOf(task);
  // Taken over by the person: not ended, so it reads as under way here, as the server's card says.
  if (job === "held") return "at_work";
  if (job) return job;
  switch (cardState(task)) {
    case "working":
      return "at_work";
    case "needs":
      return "waiting_for_you";
    case "done":
      return "succeeded";
    case "failed":
      return "failed";
    default:
      return "stopped";
  }
}

/* ------------------------------------------------------------------------------------------------
 * One job's row
 * --------------------------------------------------------------------------------------------- */

/** A row's job, read live, and where it stands now. */
function useJob(row: JobRow) {
  const task = useQuery({
    ...taskQueryOptions(row.taskId),
    enabled: Boolean(row.taskId),
  });
  const now = liveStateOf(task.data) ?? row.said;
  return { task: task.data ?? undefined, now };
}

/** What a row says under its title: where its job stands against Stopped, or how it ended. */
function StandingLine({
  row,
  now,
  made,
}: {
  row: JobRow;
  now: JobState | undefined;
  made: boolean;
}) {
  if (made) {
    /*
     * Where the job stands now, from its own record: Stopped once the stop has landed on it, live
     * and after a reload, never a word the card wrote down while the job was still going. A job that
     * had already ended when the stop reached it says so. Until its record is read, what the server
     * recorded for this stop stands in.
     */
    const said =
      row.outcome === "already_over" && row.said
        ? OVER_WORDS[row.said]
        : now
          ? STATE_WORDS[now]
          : row.outcome === "stopped"
            ? STATE_WORDS.stopped
            : row.said
              ? STATE_WORDS[row.said]
              : null;
    return said ? (
      <span
        className="text-muted-foreground text-xs"
        data-slot="stop-job-standing"
        data-state={now ?? row.outcome ?? row.said}
      >
        {said}
      </span>
    ) : null;
  }
  // Waiting: a job that ended while the card waits is told as over, never as one it will stop.
  if (now && !stoppable(now))
    return (
      <span className="text-muted-foreground text-xs">{OVER_WORDS[now]}</span>
    );
  return (
    <span className="text-xs">
      <BeforeAfter
        line={{
          label: row.title,
          before: now ? STATE_WORDS[now] : null,
          after: STATE_WORDS.stopped,
        }}
      />
    </span>
  );
}

/** The new design's row: the hand-off row, quiet, with where the job stands under its title. */
function HandJobRow({ row, made }: { row: JobRow; made: boolean }) {
  const { task, now } = useJob(row);
  const title = task?.title ?? row.title;
  return (
    <div
      data-stop-job={row.taskId}
      data-stop-job-state={made ? (row.outcome ?? row.said) : now}
    >
      <HandRow
        citation
        endedWord={false}
        taskId={row.taskId}
        title={title}
        {...(row.channelId ? { channelId: row.channelId } : {})}
      >
        {/* Under the title, past the 16px orb and the row's 7px gap. */}
        <div className="ps-[23px]">
          <StandingLine made={made} now={now} row={row} />
        </div>
      </HandRow>
    </div>
  );
}

/** The job's Bot's orb, in its saved finish; neutral until its record is in. */
function JobBotOrb({ task }: { task: BotTask | undefined }) {
  const bot = useKnownBot(task?.agentId ?? "");
  return (
    <BotOrb
      finish={bot?.finish ?? null}
      name={bot?.name ?? ""}
      seed={bot?.avatarSeed ?? null}
      size={24}
    />
  );
}

/** Today's row: the settings cards' row, with the Bot's orb and Open to the job's subthread. */
function ItemJobRow({ row, made }: { row: JobRow; made: boolean }) {
  const { task, now } = useJob(row);
  const title = task?.title ?? row.title;
  const channelId = task?.channelId ?? row.channelId;
  return (
    <Item
      data-stop-job={row.taskId}
      data-stop-job-state={made ? (row.outcome ?? row.said) : now}
      size="sm"
    >
      <ItemMedia>
        <JobBotOrb task={task} />
      </ItemMedia>
      <ItemContent className="min-w-0 gap-1">
        <ItemTitle className="line-clamp-2 w-auto [overflow-wrap:anywhere]">
          {title}
        </ItemTitle>
        <StandingLine made={made} now={now} row={row} />
      </ItemContent>
      {made && channelId ? (
        <ItemActions>
          <Button
            aria-label={`Open ${title}`}
            render={<Link params={{ channelId }} to="/channel/$channelId" />}
            size="sm"
            variant="outline"
          >
            Open
          </Button>
        </ItemActions>
      ) : null}
    </Item>
  );
}

/** The set, one job under another, in the design in use. */
function JobRows({
  rows,
  made,
  label,
}: {
  rows: readonly JobRow[];
  made: boolean;
  label: string;
}) {
  const redesign = useRedesign();
  let body: ReactNode;
  if (redesign)
    body = (
      <div
        className="grid grid-cols-[minmax(0,1fr)] gap-[3px]"
        data-slot="hand-rows"
      >
        {rows.map((row) => (
          <HandJobRow key={row.taskId} made={made} row={row} />
        ))}
      </div>
    );
  else
    body = (
      <CardRows>
        {rows.map((row, index) => (
          <Fragment key={row.taskId}>
            {index > 0 ? <Separator /> : null}
            <ItemJobRow made={made} row={row} />
          </Fragment>
        ))}
      </CardRows>
    );
  return (
    <section aria-label={label} data-stop-jobs={made ? "made" : "waiting"}>
      <CardLabel>{label}</CardLabel>
      {body}
    </section>
  );
}

/* ------------------------------------------------------------------------------------------------
 * The approval body and the chat card
 * --------------------------------------------------------------------------------------------- */

/** What the approval card shows while it waits: the set in a sentence, then each job as it stands. */
export function StopJobsApproval({ change }: { change: unknown }) {
  const view = changeViewOf(change);
  if (!view) return null;
  const rows = waitingRowsOf(change);
  return (
    <div className="space-y-3">
      <p className="font-medium text-sm [overflow-wrap:anywhere]">
        {view.summary}
      </p>
      {rows.length > 0 ? (
        <JobRows label="What it would stop" made={false} rows={rows} />
      ) : null}
    </div>
  );
}

/**
 * What the card asks before the server's answer says it in a sentence: how many jobs the server
 * counted for the person's approval (`stopJobsCount`), never how many the Bot named. With no count
 * (nothing asked yet, or nothing was running to stop), no number.
 */
function askedTitle(count: number | undefined): string {
  if (count === 1) return "Stop a job";
  return count && count > 1 ? `Stop ${count} jobs` : "Stop jobs";
}

/** The chat card: the set asked about, then, once allowed, each job as this stop left it. */
export function StopJobsCard({
  output,
  state,
  reason,
  place,
}: SettingsToolCardProps) {
  const view = changeViewOf(output);
  const jobs = jobsOf(output?.jobs);
  const done = state === "done";
  /*
   * THE STEP LINE COUNTS WHAT THE CARD COUNTS. FOUND ON BUILD 362: three jobs named, one already
   * finished, the card, rows and receipt said 2 and this line said "Stop 3 jobs · Changing" above
   * them, and "Stop 3 jobs · Not changed" with nothing running at all. It counted the ids the Bot
   * named. It reads the server's count from the approval this call asked for, live and after a
   * reload, from the same lists the approval card is drawn from.
   */
  const asked = useApprovalOfCall(place?.toolCallId);
  return (
    <AdminChangeCard
      caption="Jobs in this conversation"
      footer={
        done && jobs.length > 0 ? (
          <JobRows label="What it stopped" made rows={jobs} />
        ) : null
      }
      icon={IconPlayerStop}
      message={reason}
      state={state}
      title={view?.summary ?? askedTitle(stopJobsCount(asked?.action.target))}
    />
  );
}
