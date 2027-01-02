import { readBrief } from "@openbot/shared/orchestration";
import {
  type QueryClient,
  QueryClientContext,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import {
  onlyApp,
  stepsUnderWay,
  type TranscriptItem,
  useAppName,
  useReportsDesktopActivity,
  WorkAppIcons,
  WorkingNow,
  WorkStepIcons,
} from "@/components/channels/tool-activity";
import { ToolLine } from "@/components/channels/tool-line";
import {
  type ApprovalQueueData,
  type ApprovalRequest,
  approvalQueueOptions,
  conversationApprovalsQueryOptions,
} from "@/lib/approvals";
import { briefDuration, useSecondsSince } from "@/lib/elapsed";
import { FolderNamesContext } from "@/lib/folders/folder-steps";
import { researchRoleOfCall } from "@/lib/plugins/research-results";
import { subscribeToQueryCache } from "@/lib/query-cache-store";
import { useConversationJobs } from "@/lib/tasks/conversation-jobs";
import {
  type BotTask,
  jobHeld,
  subthreadJob,
  type TaskTurn,
  taskKeys,
  taskListQueryOptions,
  taskTurnsQueryOptions,
} from "@/lib/tasks/queries";
import { stepsIn, type TurnWork } from "./turn-work";

/*
 * The one row a turn's work folds into in a task's thread: "Worked for 2m", opening to every step
 * and every line the Bot said on the way. Drawn as the transcript's own folded lines are
 * (`ToolLine`), so it reads as one more thing the Bot did. While the turn runs it says how long it
 * has been working, and shimmers.
 *
 * How long is the server's: the time the turn's runs took, added up, never the time it waited on
 * the person (listTaskTurns). A turn the server has no record of yet says how many steps it took.
 */

const NOTHING_WAITING: ReadonlySet<string> = new Set();
const NOTHING_TO_LEAVE = () => undefined;

/**
 * The tool calls the person was asked about, by id: held for their approval (the approval inbox's
 * open requests, as the cards under a run's line read them, `PendingApprovals`), one whose
 * conversation could not be carried on after it was decided (`left`), and one the person answered.
 * Read from the inbox the conversation already keeps loaded and from the conversation's own list,
 * and followed as they change; with no query client, nothing waits.
 *
 * WHAT THE PERSON ANSWERED STAYS IN VIEW, LIVE AND AFTER A RELOAD. It folded into the turn's line
 * once decided, so the moment the person allowed six Slack posts at once every card left the
 * conversation, with no "Allowed once" line where they had been, and the line above said
 * "Reconnecting…" (seen in real use, PX-51, 12 Dec 2026). Opened again, the answers were behind
 * "Worked through 12 steps". The person's own answer is part of the conversation, as their message
 * is: Claude Code keeps a call the person allowed in its transcript with its result, and one they
 * refused with the refusal (as observed; the Agent SDK hands the refusal back as the call's answer,
 * code.claude.com/docs/en/agent-sdk/user-input, read 12 Dec 2026), and ChatGPT asks with an approval
 * card in the conversation, where the action was proposed (help.openai.com/en/articles/20001495).
 * Only the Bot's own steps fold.
 */
export function useWaitingToolCalls(
  client: QueryClient | undefined,
  threadId?: string,
): ReadonlySet<string> {
  const key = approvalQueueOptions().queryKey;
  const hereKey = threadId
    ? conversationApprovalsQueryOptions(threadId).queryKey
    : null;
  // Told after a render that changed the cache, not during it: see `subscribeToQueryCache`.
  const subscribe = useCallback(
    (change: () => void) =>
      client ? subscribeToQueryCache(client, change) : NOTHING_TO_LEAVE,
    [client],
  );
  const inbox = useSyncExternalStore(subscribe, () =>
    client?.getQueryData<ApprovalQueueData>(key),
  );
  const here = useSyncExternalStore(subscribe, () =>
    hereKey ? client?.getQueryData<ApprovalRequest[]>(hereKey) : undefined,
  );
  /*
   * An older conversation's answers can be past the inbox's last hundred: its own list is read too,
   * which a folded line no longer reads for it (its cards are drawn once it is opened).
   */
  useEffect(() => {
    if (client && threadId)
      void client.prefetchQuery(conversationApprovalsQueryOptions(threadId));
  }, [client, threadId]);
  return useMemo(() => {
    const ids = [...(inbox?.requests ?? []), ...(here ?? [])].flatMap(
      (request) =>
        (request.status === "pending" || request.left || request.decision) &&
        request.action.toolCallId
          ? [request.action.toolCallId]
          : [],
    );
    return ids.length ? new Set(ids) : NOTHING_WAITING;
  }, [inbox, here]);
}

/**
 * Whether a thread is a task's: its first message is a Bot's brief, or a task the person has read
 * runs in it. Read from what is already loaded; a thread drawn with no query client is a task's only
 * by its brief.
 */
export function isTaskThread(
  threadId: string | undefined,
  items: readonly TranscriptItem[],
  client: QueryClient | undefined,
): boolean {
  const first = items.find(
    (item) => item.kind === "text" && item.role === "user",
  );
  if (first?.kind === "text" && readBrief(first.text) !== null) return true;
  if (!threadId || !client) return false;
  return (
    client
      .getQueryData<BotTask[]>(taskKeys.list)
      ?.some((task) => task.threadId === threadId) ?? false
  );
}

/** A turn's runs are written down as it ends: read once then, and once more a moment after. */
const READ_AGAIN_MS = 2_000;

/** What the row says, and whether it is still moving. */
function label(
  work: TurnWork,
  running: boolean,
  seconds: number | undefined,
  turn: TaskTurn | undefined,
): string {
  if (running)
    return seconds === undefined
      ? "Working"
      : `Working for ${briefDuration(seconds)}`;
  if (turn) return `Worked for ${briefDuration(turn.workedSeconds)}`;
  const steps = stepsIn(work);
  return steps === 0
    ? "Worked on it"
    : `Worked through ${steps} ${steps === 1 ? "step" : "steps"}`;
}

export function WorkedFor({
  threadId,
  work,
  last,
  conversation = false,
  waiting,
  children,
}: {
  threadId: string | undefined;
  work: TurnWork;
  /** This is the thread's newest turn, the one a task that reads Working is working on. */
  last: boolean;
  /**
   * A conversation's turn, not a task's: while it runs, its line reads the Bot's latest thought, or
   * what its steps are doing, not how long it has been working.
   */
  conversation?: boolean;
  /**
   * A conversation's running turn whose Bot is waiting to ask its model again: the line says the
   * retry countdown ("Retrying in 8s · attempt 2/10", `retryingLine`) in place of its thought.
   */
  waiting?: string;
  /** The folded rows, drawn as they would be on their own. */
  children: ReactNode;
}) {
  const client = useContext(QueryClientContext);
  return client && threadId ? (
    <TimedWork last={last} threadId={threadId} work={work}>
      {children}
    </TimedWork>
  ) : (
    <WorkLine
      conversation={conversation}
      text={label(work, work.running, undefined, undefined)}
      work={work}
      running={work.running}
      {...(waiting !== undefined ? { waiting } : {})}
    >
      {children}
    </WorkLine>
  );
}

/**
 * What the Bot said last in a turn's work, said on its line while the turn runs: its newest
 * paragraph, in plain words (the marks markdown writes them with left out). Its words, or a line it
 * said about the work (a `progress` row), whichever came last.
 */
export function latestThought(work: TurnWork): string | undefined {
  for (let at = work.rows.length - 1; at >= 0; at -= 1) {
    const item = work.rows[at]?.item;
    const words =
      item?.kind === "progress"
        ? item.text
        : item?.kind === "text" && item.role === "assistant"
          ? item.text
          : undefined;
    if (words === undefined) continue;
    const paragraph = words
      .split(/\n\s*\n/)
      .map((part) => part.trim())
      .filter(Boolean)
      .at(-1);
    if (!paragraph) continue;
    return paragraph
      .replace(/^#+\s+|^\s*[-*+]\s+|^\s*\d+\.\s+/gm, "")
      .replace(/\*\*|__|`/g, "")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/\s+/g, " ")
      .trim();
  }
  return undefined;
}

function TimedWork({
  threadId,
  work,
  last,
  children,
}: {
  threadId: string;
  work: TurnWork;
  last: boolean;
  children: ReactNode;
}) {
  /*
   * The thread's newest turn, the only one that can be the job's work under way, reads the job as its
   * own read holds it, not as a row of the whole list (`useConversationJobs`). An older turn only
   * needs which job it was, for its runs, and the list says that.
   */
  const ownJobs = useConversationJobs({ threadId }, last);
  const listedTask = useQuery({
    ...taskListQueryOptions(),
    enabled: !last,
    select: (tasks) => tasks.find((one) => one.threadId === threadId),
  }).data;
  const task = last
    ? ownJobs?.length
      ? (subthreadJob(ownJobs).latest ?? undefined)
      : undefined
    : listedTask;
  /*
   * A job the person took over is held, not working: nothing runs until they hand it back
   * (`jobHeld`). Its status stays "working" for apps that predate held, so it is read from the job's
   * state. SEEN IN REAL USE: its turn's line read "Working" while the person held it.
   */
  const running =
    work.running ||
    (last && task?.status === "working" && !task.stoppedAt && !jobHeld(task));
  const since =
    running && task?.workingSince ? Date.parse(task.workingSince) : undefined;
  const seconds = useSecondsSince(
    since !== undefined && Number.isFinite(since) ? since : undefined,
  );
  // Read again soon while this turn runs, and again as it ends: its runs are written down then.
  const { data: turns } = useQuery({
    ...taskTurnsQueryOptions(task?.id ?? "", running),
    enabled: task !== undefined,
  });
  const turn = turns?.find((one) => one.askId === work.askId);
  const queryClient = useQueryClient();
  const taskId = task?.id;
  const wasRunning = useRef(running);
  useEffect(() => {
    const ended = wasRunning.current && !running;
    wasRunning.current = running;
    if (!ended || !taskId) return;
    const read = () =>
      void queryClient.invalidateQueries({ queryKey: taskKeys.turns(taskId) });
    read();
    const again = setTimeout(read, READ_AGAIN_MS);
    return () => clearTimeout(again);
  }, [running, taskId, queryClient]);
  return (
    <WorkLine
      text={label(
        work,
        running,
        since === undefined ? undefined : seconds,
        turn,
      )}
      work={work}
      running={running}
    >
      {children}
    </WorkLine>
  );
}

function WorkLine({
  text,
  work,
  running,
  conversation = false,
  waiting,
  children,
}: {
  text: string;
  work: TurnWork;
  running: boolean;
  conversation?: boolean;
  /** The retry countdown, said on the line while the Bot waits to ask its model again. */
  waiting?: string;
  children: ReactNode;
}) {
  /*
   * WHAT IS UNDER WAY, BENEATH THE FOLDED ROW. FOUND ON OPENBOT CLOUD, in a phone's browser: a Bot
   * gave each row of a table to a subtask, and for minutes the conversation showed "Working" and
   * nothing moving, which reads the same as a Bot that has stopped. While the turn runs, each step
   * under way shows beneath the folded row: the Bot's own, and each subtask with what it was asked,
   * the step it is on and how many it has taken. Opened, the rows inside say the same and more.
   */
  const folders = useContext(FolderNamesContext);
  const appName = useAppName();
  /*
   * In a conversation, nothing is drawn under the line: it says what the Bot is thinking or doing,
   * and a subtask is one of its rows, opened to see the steps it is taking. A line of a subtask's
   * progress under it read as one more thing to look at and could not be opened.
   */
  const underWay =
    running && !conversation
      ? stepsUnderWay(
          work.rows.map((row) => row.item),
          folders,
          appName,
        )
      : [];
  /*
   * WHILE A CONVERSATION'S TURN RUNS, ITS LINE READS WHAT THE BOT IS THINKING. Its latest words, as
   * it says them, shimmering, over as many lines as they take (up to three), beside the logos of the
   * apps it has used; before it has said anything, what its steps are doing ("Using Gmail…"), or
   * "Thinking" between them. Once it has answered, the line says what it did.
   */
  /*
   * WHILE THE BOT WAITS TO ASK ITS MODEL AGAIN, THE LINE COUNTS THE WAIT DOWN. Its thought was the
   * last thing it said before the call failed, and read as if it were still saying it.
   */
  const retrying = conversation && running ? waiting : undefined;
  const thought =
    conversation && running && !retrying ? latestThought(work) : undefined;
  const doing =
    conversation && running && !retrying && !thought
      ? stepsDoing(
          stepsUnderWay(
            work.rows.map((row) => row.item),
            folders,
            appName,
          ),
        )
      : undefined;
  const apps = work.rows.flatMap(({ item }) => {
    const tools =
      item.kind === "tools" ? item.steps : item.kind === "tool" ? [item] : [];
    return tools.flatMap(({ toolCall }) => {
      const name = toolCall.function.name;
      const [namespace, appId, action] = name.split("__");
      return namespace === "mcp" && appId && action && !researchRoleOfCall(name)
        ? [appId]
        : [];
    });
  });
  // The one app the line's logo shows, if it shows one: named on the line, not again on its rows.
  const app = onlyApp(work.rows.map((row) => row.item));
  /*
   * A WINDOWS COMPUTER'S STEP UNDER WAY OPENS THE COMPUTER PANEL FROM HERE, the line, as its row did
   * when the rows were drawn while the turn ran. They are drawn once the line is opened now, so the
   * line says it for them, folded or not (`useReportsDesktopActivity`).
   */
  useReportsDesktopActivity(
    running
      ? work.rows.flatMap(({ item }) =>
          item.kind === "tools"
            ? item.steps
            : item.kind === "tool"
              ? [item]
              : [],
        )
      : [],
    running,
  );
  return (
    <div data-slot="worked-for" data-running={running || undefined}>
      <ToolLine
        bare
        /*
         * A TURN'S ROWS ARE DRAWN ONCE ITS LINE IS OPENED, RUNNING OR DONE: a long turn runs to
         * thousands of steps (`useDrawnOnceOpened`). SEEN IN THE NIGHTLY SOAK, 6 to 9 December: drawn
         * beneath the folded line while the turn ran, every step it had taken was on the page out of
         * sight and drawn again at each of its events, 11,000 elements 18 minutes into a turn of
         * 1,700 steps, and the tab following it crashed. Folded, the line itself says what the Bot is
         * doing, and a step on the person's Windows computer is reported from it (above).
         */
        drawnWhenOpened
        icon={
          apps.length ? (
            <WorkAppIcons names={apps} />
          ) : (
            <WorkStepIcons items={work.rows.map((row) => row.item)} />
          )
        }
        /*
         * THE ONE APP, NAMED. "Worked through 2 steps" beside Google Calendar's logo said which app
         * only to someone who knew the logo, and its rows don't name it in words (`AppMark`). Where
         * the line's logo is one app's, the line names it beside the logo, before what was done, and
         * what was done carries on from the name, in lower case: "Google Calendar  worked through 2
         * steps". Every word the line can start with ("Worked", "Working") is an ordinary word.
         */
        label={
          retrying ??
          thought ??
          doing ??
          (app ? text.charAt(0).toLowerCase() + text.slice(1) : text)
        }
        {...(app && !retrying && !thought && !doing
          ? { lead: appName(app) }
          : {})}
        {...(thought ? { wraps: true } : {})}
        // Its thoughts and "Thinking" are said to a screen reader as they change.
        announce={conversation && running}
        running={running}
        openKey={work.id}
        live={underWay.length ? <WorkingNow steps={underWay} /> : undefined}
      >
        <div className="space-y-3 py-1 text-sm">{children}</div>
      </ToolLine>
    </div>
  );
}

/**
 * What a running turn's steps are doing, said on its line before the Bot has said anything: its app's
 * name ("Using Gmail…"), how many apps ("Using 3 apps…"), or the step itself; "Thinking" when none is
 * under way.
 */
function stepsDoing(
  underWay: readonly ReturnType<typeof stepsUnderWay>[number][],
): string {
  const [first] = underWay;
  if (!first) return "Thinking";
  const subtasks = underWay.filter((step) => step.kind === "subtask").length;
  if (subtasks)
    return subtasks === 1
      ? "Working on a subtask…"
      : `Working on ${subtasks} subtasks…`;
  const apps = [...new Set(underWay.map((step) => step.connector))];
  if (underWay.every((step) => step.kind === "connector"))
    return apps.length === 1
      ? `Using ${apps[0]}…`
      : `Using ${apps.length} connectors…`;
  return `${first.label}…`;
}
