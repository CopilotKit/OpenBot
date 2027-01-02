import type {
  DrawnTaskReportKind,
  LinkedThread,
  TaskReportShape,
} from "@openbot/shared/orchestration";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useId } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { useKnownBot } from "@/components/agents/known-bots";
import { ArtifactCard } from "@/components/artifacts/artifact-card";
import { ComputerRequestCard } from "@/components/computer/redesign-computer";
import { ThreadAppCards } from "@/components/connector-cards";
import { IconChevronRight } from "@/components/icons";
import {
  type CardState,
  cardState,
  TaskCard,
  TaskReport,
  TaskTimes,
  ThreadLinks,
  useStateLabel,
} from "@/components/tasks/task-thread";
import { WorkItemMenu } from "@/components/tasks/work-item-menu";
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
import { jobComputerWait } from "@/lib/computers/browser-wait";
import { useComputerControl } from "@/lib/computers/use-control";
import { useRedesign } from "@/lib/deployment/queries";
import { useNow } from "@/lib/elapsed";
import {
  type BotTask,
  JOB_HELD_LABEL,
  jobEnded,
  jobEndedLabel,
  jobHeld,
  successLimitLabel,
  successLine,
  taskQueryOptions,
  taskThreadQueryOptions,
} from "@/lib/tasks/queries";
import { cn } from "@/lib/utils";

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
 *   done with it (the design's `manageTask`, "Manage {title}": `WorkItemMenu`);
 * - where the dock is on, the question a task waits on draws in the dock only, never here
 *   (`lib/requests/drawn-once.ts`, the one rule for waiting questions);
 * - a finished task's result carries what it made, as the app's artifact card (`MadeByTask`);
 * - the title leads into the task's thread, and its state is said where the design says it: the dots,
 *   the row's description, and the hint beside it (the design's `threadHint`: who works on it, and
 *   where it stands, with how long it has worked and when it last did something; and the goal it
 *   was handed out with, and the limit OpenBot holds it to, where the server kept one);
 * - stopped work is a quiet citation (16px orbs, 12.5px muted words, →), and so is a finished task
 *   in a Bot's list of threads; a hand-off's own row goes once its work succeeded, and the result's
 *   reply carries Inspect work in its tools instead (`retireOnSuccess`, `InspectWork`).
 *
 * The switch is read here, so every place that drew the card draws the row in the new design
 * (`HandOff`, `HandOffReport`, `HandOffLinks`), and today's design is untouched.
 */

/** Open work the person can act on: drawn live. Finished or stopped work is a citation. */
function isLive(state: CardState): boolean {
  return state !== "done" && state !== "stopped";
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

/**
 * Another Bot the work went to: one of the person's Bots it asked, else one of the Bot's own agents.
 * The Bot the person tagged is known from the hand-off itself (`helper`); any Bot the task reached on
 * its own, untagged or added to the person's Bots after the chat began, from the task as the server
 * reads it now (`with`), once the task has reached it (the design's "Add the collaborator to the live
 * work reference only when confirmed").
 */
function partnerOf(
  task: BotTask | undefined,
  helper: HandRowProps["helper"],
): { id: string; name: string } | undefined {
  return helper ?? task?.with ?? task?.agent ?? undefined;
}

/** The Bot that handed the work out, and the one it went to when it went to another. */
function Pair({
  task,
  helper,
  size,
}: {
  task: BotTask | undefined;
  helper: HandRowProps["helper"];
  size: number;
}) {
  const lead = useKnownBot(task?.agentId ?? "");
  const partner = partnerOf(task, helper);
  return (
    <span aria-hidden="true" className="isolate flex shrink-0 py-px">
      <Orb
        className="relative z-[2]"
        id={task?.agentId}
        name={lead?.name ?? ""}
        size={size}
      />
      {partner ? (
        <Orb
          className="relative z-[1] -ms-1.5"
          id={partner.id}
          name={partner.name}
          size={size}
        />
      ) : null}
    </span>
  );
}

/** Who works on it, in words: "Growth Analyst and Sales", or the one Bot. */
function useNames(
  task: BotTask | undefined,
  helper: HandRowProps["helper"],
): string {
  const lead = useKnownBot(task?.agentId ?? "");
  const names = [lead?.name, partnerOf(task, helper)?.name].filter(
    (name): name is string => Boolean(name),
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
  /**
   * Another of the person's Bots the work was handed to ("Work with @Knowledge to ..."), as the
   * hand-off said it (`DelegateResult.with`): its orb sits beside the Bot's, and it is named.
   */
  helper?: { id: string; name: string };
  /** Drawn as a citation whatever its state: a report's or a list's mention, not the hand-off. */
  citation?: boolean;
  /**
   * The work's own link under the reply that handed it out (or reached it with a follow-up or a
   * Stop): gone once the work succeeded, as the design says ("After success remove the persistent
   * work link"). Its result's reply then carries Inspect work in its tools (`InspectWork`). It stays
   * while the work is active, waiting, failed or stopped.
   */
  retireOnSuccess?: boolean;
  /**
   * Whether an ended job's row says how it ended beside its title (`jobEndedLabel`). Off only where
   * the row's own line under it already says it (the Stop card's rows).
   */
  endedWord?: boolean;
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
  helper,
  citation = false,
  retireOnSuccess = false,
  endedWord = true,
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
  const names = useNames(data, helper);
  const now = useNow(state === "working" ? 1_000 : 30_000, Boolean(data));
  const describedBy = useId();
  // A task this OpenBot has no such task for: no row, rather than one that says Working for ever.
  if (taskId && task.data === null) return null;
  // The work succeeded: its link goes, and Inspect work lives on its result's tools.
  if (retireOnSuccess && !refusal && state === "done") return null;
  const title = data?.title ?? given;
  const to = data?.channelId ?? channelId;
  /*
   * HELD BY THE PERSON (`jobHeld`): they took the job over, and it is theirs until they hand it back.
   * A quiet citation, as the design draws work a person took over, saying so, never "Stopped" and
   * never working. SEEN IN REAL USE: the row read "Stopped" for a job taken over.
   */
  const held = !refusal && Boolean(taskId) && jobHeld(data);
  const live = !citation && !refusal && !held && isLive(state);
  // How its job ended, by the one rule (`jobEnded`): said beside the title, as the design marks a
  // step that ended ("Stopped", "Couldn't finish" beside a step in a computer's history).
  const ended = refusal || !taskId ? null : jobEnded(data);
  const endedLabel = ended ? jobEndedLabel(data) : null;
  const caption = refusal
    ? refusal
    : held
      ? JOB_HELD_LABEL
      : state === "working" && !taskId
        ? "Starting…"
        : (endedLabel ?? labelOf(state));
  // What the job was handed out to achieve, and the limit OpenBot holds it to.
  const goal = refusal ? null : successLine(data);
  // A safety limit is never only in a hover: the row says it too, as its quiet meta words.
  const limit = refusal ? null : successLimitLabel(data);
  const described = [names, caption, goal].filter(Boolean).join(" · ");
  // Open work carries its menu (`WorkItemMenu`: Review request, Write a reply, Later, Take over,
  // Open subthread, Stop); finished work is a citation and has none.
  const menu = live && Boolean(taskId) && Boolean(to);
  const size = live ? 17 : 16;

  const inner = (
    <>
      <Pair helper={helper} size={size} task={data} />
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
      {limit ? (
        // Said once to a screen reader, in the row's description (`goal`).
        <span
          aria-hidden="true"
          className="shrink-0 whitespace-nowrap font-[485] text-driver-name leading-[18px]"
          data-slot="hand-row-limit"
        >
          {limit}
        </span>
      ) : null}
      {held ? (
        // Said once to a screen reader, in the row's description (`caption`).
        <span
          aria-hidden="true"
          className="shrink-0 whitespace-nowrap font-[430] text-11.5"
          data-slot="hand-row-held"
        >
          {JOB_HELD_LABEL}
        </span>
      ) : null}
      {endedWord && endedLabel ? (
        // Said once to a screen reader, in the row's description (`caption`).
        <span
          aria-hidden="true"
          className="shrink-0 whitespace-nowrap font-[430] text-11.5 tabular-nums"
          data-slot="hand-row-ended"
        >
          {endedLabel}
        </span>
      ) : null}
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
      data-job-ended={ended ?? undefined}
      data-job-held={held ? "" : undefined}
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
              // Its lines take the hint's own colour: the card's muted grey is unreadable on its fill.
              <span className="text-background/80 text-xs *:text-inherit">
                <TaskTimes now={now} state={state} task={data} />
              </span>
            ) : null}
            {goal ? (
              <span
                className="line-clamp-2 text-background/80 text-xs"
                data-slot="hand-row-goal"
                dir="auto"
              >
                {goal}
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
          <WorkItemMenu channelId={to} taskId={taskId} title={title} />
        ) : null}
      </div>
      {live && state === "needs" && data ? (
        <JobComputerWait botId={data.agentId} />
      ) : null}
      {children}
    </div>
  );
}

/**
 * A JOB WAITING ON THE PERSON AT ITS BOT'S COMPUTER, WHERE THE MAIN CHAT SHOWS THE JOB: the computer's card, as the
 * job's own conversation draws it (`ComputerRequestCard`), so the person can hand the computer back, or take it, from
 * where they asked for the work. Nothing while the computer has no request open. FOUND ON STAGING (1 Jan 2027): a
 * job's step waited for the person to hand the computer back, and the main chat said only "Needs you".
 */
function JobComputerWait({ botId }: { botId: string }) {
  const { control } = useComputerControl(botId);
  const wait = jobComputerWait(control?.request);
  if (!wait) return null;
  return (
    <ComputerRequestCard
      botId={botId}
      reason={wait.reason}
      toolCallId={wait.toolCallId}
    />
  );
}

/**
 * A Bot's hand-off, where the transcript draws it: the row in the new design, the card in today's.
 * The row goes once the work succeeded (`retireOnSuccess`); today's card stays as it was.
 */
export function HandOff(props: HandRowProps) {
  const redesign = useRedesign();
  return redesign ? (
    <HandRow retireOnSuccess {...props} />
  ) : (
    <TaskCard {...props} />
  );
}

/**
 * What a task said in the conversation that asked for it.
 *
 * Today's design frames the words in a card (`TaskReport`), inside the reply. The new design draws
 * each report as a reply of its own, in the incoming bubble like any other (the design's "Deliver
 * each materially new update in its own incoming bubble"), with the finished work's Inspect work in
 * its tools (`InspectWork`, job-report.tsx) and never a citation under it: so here it is the frame
 * AROUND the reply (`ReplyBubble` and its tools), with what the task made under it.
 */
export function HandOffReport({
  taskId,
  kind,
  words,
  underCard = false,
  shape = null,
  appCards = false,
  children,
}: {
  taskId: string;
  kind: DrawnTaskReportKind;
  words?: string;
  underCard?: boolean;
  /** What kind of report it is beyond its kind: a Stop's two moments, or a partial result. */
  shape?: TaskReportShape | null;
  /** This is the task's newest result, where its apps' cards are drawn (`resultsWithAppCards`). */
  appCards?: boolean;
  children: ReactNode;
}) {
  const redesign = useRedesign();
  const made = kind === "result" ? <MadeByTask taskId={taskId} /> : null;
  const cards =
    kind === "result" && appCards ? <TaskAppCards taskId={taskId} /> : null;
  if (!redesign)
    return (
      <>
        {cards}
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
    <div
      className="w-full"
      data-kind={kind}
      data-shape={shape ?? undefined}
      data-slot="task-report"
      data-task-id={taskId}
    >
      {cards}
      {children}
      {made}
    </div>
  );
}

/**
 * What a task's apps answered, as their cards, with its result where the person asked for the work.
 *
 * SEEN IN REAL USE: asked "is Saturday free?", the Bot handed the read to a task, whose calendar read
 * found three entries. Its result said them in bullets, and no calendar card was drawn where the
 * person asked: the task's steps are in its own thread, and this conversation held only the handing
 * out and the result. As ChatGPT and Claude draw what an agent found with the answer it gave, the
 * task's thread is read, and each app's answer drawn as the card it is in that thread, above the
 * words, once: at the task's newest result (`resultsWithAppCards`).
 */
function TaskAppCards({ taskId }: { taskId: string }) {
  const task = useQuery(taskQueryOptions(taskId)).data;
  const thread = useQuery({
    ...taskThreadQueryOptions({
      id: taskId,
      agentId: task?.agentId ?? "",
      threadId: task?.threadId ?? null,
      updatedAt: task?.updatedAt ?? "",
    }),
    enabled: Boolean(task?.threadId),
  });
  const messages =
    thread.data?.availability === "ready" ? thread.data.messages : null;
  return messages?.length ? <ThreadAppCards messages={messages} /> : null;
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
