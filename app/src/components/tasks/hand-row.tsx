import type {
  DrawnTaskReportKind,
  LinkedThread,
} from "@openbot/shared/orchestration";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useId, useState } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { useKnownBot } from "@/components/agents/known-bots";
import { ArtifactCard } from "@/components/artifacts/artifact-card";
import {
  IconChevronDown,
  IconChevronRight,
  IconMessage,
  IconPlayerStop,
} from "@/components/icons";
import {
  type CardState,
  cardState,
  TaskCard,
  TaskReport,
  TaskTimes,
  ThreadLinks,
  useStateLabel,
} from "@/components/tasks/task-thread";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { artifactQueryOptions } from "@/lib/artifacts/queries";
import {
  type ArtifactItem,
  conversationFilesQueryOptions,
} from "@/lib/channels/conversation-files";
import { useRedesign } from "@/lib/deployment/queries";
import { useNow } from "@/lib/elapsed";
import { type Failure, failureSaid } from "@/lib/load-failure";
import { stopTaskMutationOptions } from "@/lib/tasks/mutations";
import {
  type BotTask,
  TASK_STOPPED_LABEL,
  taskQueryOptions,
  taskStateLabel,
} from "@/lib/tasks/queries";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/*
 * WHERE A BOT HANDED WORK TO ANOTHER, IN EVERY TRANSCRIPT: ONE ROW.
 *
 * Today's design draws a hand-off as a boxed card (`TaskCard`), its report as a second card
 * (`TaskReport`) and a Bot's list of threads as a third (`ThreadLinks`). The new design draws the
 * work once, as the short row attached under the reply that handed it out (the prototype's
 * `orchestration.link`: `.liveTask`, `.liveThread`, `.threadCitation`):
 *
 * - both Bots' orbs (17px, the second tucked 6px under the first, each ringed in the page's colour),
 *   the task's title, the typing dots while it works, and on open work a ▾ that opens what can be
 *   done with it (the design's `manageTask`, "Manage {title}"): Open thread, and Stop;
 * - the title leads into the task's thread, and its state is said where the design says it: the dots,
 *   the row's description, and the hint beside it (the design's `threadHint`: who works on it, and
 *   where it stands, with how long it has worked and when it last did something);
 * - finished or stopped work is a quiet citation (16px orbs, 12.5px muted words, →).
 *
 * The switch is read here, so every place that drew the card draws the row in the new design
 * (`HandOff`, `HandOffReport`, `HandOffLinks`), and today's design is untouched.
 */

/** Open work the person can act on: drawn live. Finished or stopped work is a citation. */
function isLive(state: CardState): boolean {
  return state !== "done" && state !== "stopped";
}

/** What can still be stopped: working, or waiting on the person. */
function stoppable(state: CardState): boolean {
  return state === "working" || state === "needs";
}

/** One Bot's orb, from the reader's own record of it; neutral where there is none. */
function Orb({
  id,
  name,
  size,
  className,
}: {
  id: string | undefined;
  name: string;
  size: number;
  className?: string;
}) {
  const bot = useKnownBot(id ?? "");
  return (
    <span
      className={cn(
        "flex shrink-0 rounded-full ring-2 ring-background",
        className,
      )}
      data-slot="hand-row-orb"
    >
      <BotOrb
        finish={bot?.finish ?? null}
        name={bot?.name ?? name}
        seed={bot?.avatarSeed ?? null}
        size={size}
      />
    </span>
  );
}

/** The Bot that handed the work out, and the one it went to when it went to another. */
function Pair({ task, size }: { task: BotTask | undefined; size: number }) {
  const lead = useKnownBot(task?.agentId ?? "");
  return (
    <span aria-hidden="true" className="isolate flex shrink-0 py-px">
      <Orb
        className="relative z-[2]"
        id={task?.agentId}
        name={lead?.name ?? ""}
        size={size}
      />
      {task?.agent ? (
        <Orb
          className="relative z-[1] -ms-1.5"
          id={task.agent.id}
          name={task.agent.name}
          size={size}
        />
      ) : null}
    </span>
  );
}

/** Who works on it, in words: "Growth Analyst and Sales", or the one Bot. */
function useNames(task: BotTask | undefined): string {
  const lead = useKnownBot(task?.agentId ?? "");
  const names = [lead?.name, task?.agent?.name].filter((name): name is string =>
    Boolean(name),
  );
  return names.join(" and ");
}

/** The design's working mark: three small dots in the row's own colour. */
function WorkingDots() {
  return (
    <span
      aria-hidden="true"
      className="flex min-h-4 shrink-0 items-center gap-[2.5px]"
      data-slot="hand-row-working"
    >
      <span className="typing-dot size-[3px] rounded-full bg-current" />
      <span className="typing-dot size-[3px] rounded-full bg-current [animation-delay:-0.15s]" />
      <span className="typing-dot size-[3px] rounded-full bg-current [animation-delay:-0.3s]" />
    </span>
  );
}

export type HandRowProps = {
  /** Absent while the call is still on its way, or when it was refused. */
  taskId?: string;
  channelId?: string;
  title: string;
  brief?: string;
  /** Why no task was started, when the server said no. */
  refusal?: string;
  /** Drawn as a citation whatever its state: a report's or a list's mention, not the hand-off. */
  citation?: boolean;
  /** What sits directly under the row and belongs to it. */
  children?: ReactNode;
};

/**
 * The new design's hand-off row. Reads its task while it works, so it turns Needs you, Done or
 * Couldn't finish in place, and after a reload it shows where the task stands now.
 */
export function HandRow({
  taskId,
  channelId,
  title: given,
  brief,
  refusal,
  citation = false,
  children,
}: HandRowProps) {
  const task = useQuery({
    ...taskQueryOptions(taskId ?? ""),
    enabled: Boolean(taskId),
  });
  const data = task.data ?? undefined;
  const state: CardState = refusal
    ? "failed"
    : cardState(taskId ? data : undefined);
  const labelOf = useStateLabel();
  const names = useNames(data);
  const now = useNow(state === "working" ? 1_000 : 30_000, Boolean(data));
  const [stopError, setStopError] = useState<Failure | null>(null);
  const describedBy = useId();
  // A task this OpenBot has no such task for: no row, rather than one that says Working for ever.
  if (taskId && task.data === null) return null;
  const title = data?.title ?? given;
  const to = data?.channelId ?? channelId;
  const live = !citation && !refusal && isLive(state);
  const caption = refusal
    ? refusal
    : state === "working" && !taskId
      ? "Starting…"
      : state === "stopped_short" && data
        ? (taskStateLabel(data) ?? TASK_STOPPED_LABEL)
        : labelOf(state);
  const described = names ? `${names} · ${caption}` : caption;
  const menu = live && Boolean(taskId) && Boolean(to) && stoppable(state);
  const size = live ? 17 : 16;

  const inner = (
    <>
      <Pair size={size} task={data} />
      <span
        className={cn(
          "min-w-0 truncate",
          live
            ? "font-[505] text-13 leading-[19px]"
            : "font-[485] text-driver-name leading-[18px]",
        )}
        data-slot="hand-row-title"
        dir="auto"
      >
        {title}
      </span>
      {state === "working" && live ? <WorkingDots /> : null}
      {menu ? null : (
        <IconChevronRight
          aria-hidden
          className="-ms-0.5 size-[13px] shrink-0 transition-transform group-hover/ref:translate-x-0.5 motion-reduce:transition-none"
        />
      )}
      <span className="sr-only" id={describedBy}>
        {described}
      </span>
    </>
  );

  const rowClass = cn(
    "group/ref flex min-w-0 max-w-full items-center text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
    live
      ? "min-h-8 gap-2 rounded-md px-[7px] touch:min-h-11"
      : "min-h-[29px] gap-[7px] rounded-md py-1",
  );

  const ref = to ? (
    <Link
      aria-describedby={describedBy}
      className={rowClass}
      data-slot="hand-row-link"
      params={{ channelId: to }}
      to="/channel/$channelId"
    >
      {inner}
    </Link>
  ) : (
    <span aria-describedby={describedBy} className={rowClass}>
      {inner}
    </span>
  );

  return (
    <div
      className={cn("w-full", live ? "mt-[5px]" : "mt-1")}
      data-live={live ? "" : undefined}
      data-slot="hand-row"
      data-state={state}
      data-title={title}
    >
      <div
        className={cn(
          "flex w-fit min-w-0 max-w-full items-center rounded-md",
          live && "-ms-[7px] [&:has(:hover,:focus-visible)]:bg-accent",
        )}
      >
        <Tooltip>
          <TooltipTrigger render={ref} />
          <TooltipContent
            className="max-w-[min(350px,calc(100vw-24px))] flex-col items-start gap-0.5"
            side="right"
          >
            {names ? <span>{names}</span> : null}
            <strong className="font-[535]">{caption}</strong>
            {data ? (
              <span className="text-background/80 text-xs">
                <TaskTimes now={now} state={state} task={data} />
              </span>
            ) : null}
            {brief && state === "working" ? (
              <span className="line-clamp-2 text-background/80 text-xs">
                {brief}
              </span>
            ) : null}
          </TooltipContent>
        </Tooltip>
        {menu && taskId && to ? (
          <ManageTask
            channelId={to}
            onStopError={setStopError}
            taskId={taskId}
            title={title}
          />
        ) : null}
      </div>
      {stopError ? (
        <p className="mt-1 text-destructive text-xs" role="alert">
          {failureSaid(stopError)}
        </p>
      ) : null}
      {children}
    </div>
  );
}

/**
 * The ▾ beside open work: what can be done with it from here. Open thread, as the card's Go to thread
 * did, and Stop, the same stop as Stop in its thread; the row reads Stopped once the answer is back.
 */
function ManageTask({
  taskId,
  channelId,
  title,
  onStopError,
}: {
  taskId: string;
  channelId: string;
  title: string;
  onStopError: (failure: Failure | null) => void;
}) {
  const navigate = useNavigate();
  const stop = useMutation({
    ...stopTaskMutationOptions(queryClient),
    onMutate: () => onStopError(null),
    onError: (error) => onStopError(error),
  });
  const label = `Manage ${title}`;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={label}
        className="inline-grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring tap:size-11"
        data-slot="hand-row-manage"
        title={label}
      >
        <IconChevronDown aria-hidden className="size-3.5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent aria-label={title} align="start" sideOffset={5}>
        <DropdownMenuItem
          data-action="open"
          onClick={() =>
            void navigate({ params: { channelId }, to: "/channel/$channelId" })
          }
        >
          <IconMessage />
          <span>Open thread</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          data-action="stop"
          disabled={stop.isPending}
          onClick={() => stop.mutate(taskId)}
        >
          <IconPlayerStop />
          <span>{stop.isPending ? "Stopping…" : "Stop"}</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A Bot's hand-off, where the transcript draws it: the row in the new design, the card in today's. */
export function HandOff(props: HandRowProps) {
  const redesign = useRedesign();
  return redesign ? <HandRow {...props} /> : <TaskCard {...props} />;
}

/**
 * What a task said in the conversation that asked for it. In the new design the Bot's words stand
 * as it said them, with the task cited under them where its own row isn't directly above; today's
 * design frames them in a card (`TaskReport`).
 */
export function HandOffReport({
  taskId,
  kind,
  words,
  underCard = false,
  children,
}: {
  taskId: string;
  kind: DrawnTaskReportKind;
  words?: string;
  underCard?: boolean;
  children: ReactNode;
}) {
  const redesign = useRedesign();
  const made = kind === "result" ? <MadeByTask taskId={taskId} /> : null;
  if (!redesign)
    return (
      <>
        <TaskReport
          kind={kind}
          taskId={taskId}
          underCard={underCard}
          words={words}
        >
          {children}
        </TaskReport>
        {made}
      </>
    );
  return (
    <div className="w-full" data-kind={kind} data-slot="task-report">
      {children}
      {made}
      {underCard ? null : <HandRow citation taskId={taskId} title="Task" />}
    </div>
  );
}

/**
 * What a finished task made, shown where the person asked for the work, not only in the task's own
 * thread: each artifact the task's thread made, as the app's one artifact card. Read from the server's
 * list of what that thread made (its Files and links), so a reload draws the same. ChatGPT and Claude
 * show what an agent made in the conversation that asked; the design draws no other place for it.
 */
function MadeByTask({ taskId }: { taskId: string }) {
  const task = useQuery(taskQueryOptions(taskId));
  const thread = task.data?.channelId;
  const files = useInfiniteQuery({
    ...conversationFilesQueryOptions(thread ?? ""),
    enabled: Boolean(thread),
  });
  const artifacts = (files.data?.pages ?? [])
    .flatMap((page) => page.items)
    .filter((item): item is ArtifactItem =>
      Boolean(item.kind === "artifact" && item.artifact),
    );
  const seen = new Set<string>();
  const once = artifacts.filter((item) => {
    if (seen.has(item.artifact.artifactId)) return false;
    seen.add(item.artifact.artifactId);
    return true;
  });
  if (!once.length) return null;
  return (
    <div className="grid w-full gap-0" data-slot="task-made">
      {once.map((item) => (
        <MadeArtifact item={item} key={item.artifact.artifactId} />
      ))}
    </div>
  );
}

/** One artifact a task made, at the version it stands at now. */
function MadeArtifact({ item }: { item: ArtifactItem }) {
  const record = useQuery(artifactQueryOptions(item.artifact.artifactId));
  // Drawn once its version is known, or once the read says it can't be opened (the card says why).
  if (!record.data && !record.error) return null;
  return (
    <ArtifactCard
      artifact={{
        id: item.artifact.artifactId,
        title: record.data?.title ?? item.artifact.title,
        kind: item.artifact.kind,
        version: record.data?.currentVersion ?? 1,
      }}
    />
  );
}

/** The task threads a Bot found for the person: a stack of rows in the new design. */
export function HandOffLinks({ threads }: { threads: LinkedThread[] }) {
  const redesign = useRedesign();
  if (!redesign) return <ThreadLinks threads={threads} />;
  return (
    <div
      className="grid grid-cols-[minmax(0,1fr)] gap-[3px]"
      data-slot="hand-rows"
    >
      {threads.map((thread) => (
        <HandRow
          channelId={thread.channelId}
          key={thread.taskId}
          taskId={thread.taskId}
          title={thread.title}
        />
      ))}
    </div>
  );
}
