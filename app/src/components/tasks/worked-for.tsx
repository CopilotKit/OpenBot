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
  BareStepMark,
  FoldGrid,
  foldGrid,
  foldRereads,
  onlyApp,
  stepDetailsIn,
  stepsUnderWay,
  type TranscriptItem,
  underWayLabel,
  useAppName,
  WorkAppIcons,
  WorkingNow,
} from "@/components/channels/tool-activity";
import { ToolLine } from "@/components/channels/tool-line";
import { type ApprovalQueueData, approvalQueueOptions } from "@/lib/approvals";
import { briefDuration, useSecondsSince } from "@/lib/elapsed";
import { FolderNamesContext } from "@/lib/folders/folder-steps";
import { researchRoleOfCall } from "@/lib/plugins/research-results";
import { subscribeToQueryCache } from "@/lib/query-cache-store";
import {
  type BotTask,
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
 * The tool calls held for the person's approval, by id: the approval inbox's open requests, as the
 * cards under a run's line read them (`PendingApprovals`). Read from the inbox the conversation
 * already keeps loaded, and followed as it changes; with no query client, nothing waits.
 */
export function useWaitingToolCalls(
  client: QueryClient | undefined,
): ReadonlySet<string> {
  const key = approvalQueueOptions().queryKey;
  // Told after a render that changed the cache, not during it: see `subscribeToQueryCache`.
  const subscribe = useCallback(
    (change: () => void) =>
      client ? subscribeToQueryCache(client, change) : NOTHING_TO_LEAVE,
    [client],
  );
  const inbox = useSyncExternalStore(subscribe, () =>
    client?.getQueryData<ApprovalQueueData>(key),
  );
  return useMemo(() => {
    const ids = (inbox?.requests ?? []).flatMap((request) =>
      (request.status === "pending" || request.left) &&
      request.action.toolCallId
        ? [request.action.toolCallId]
        : [],
    );
    return ids.length ? new Set(ids) : NOTHING_WAITING;
  }, [inbox]);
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
  children,
}: {
  threadId: string | undefined;
  work: TurnWork;
  /** This is the thread's newest turn, the one a task that reads Working is working on. */
  last: boolean;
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
      text={label(work, work.running, undefined, undefined)}
      work={work}
      running={work.running}
    >
      {children}
    </WorkLine>
  );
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
  const { data: task } = useQuery({
    ...taskListQueryOptions(),
    select: (tasks) => tasks.find((one) => one.threadId === threadId),
  });
  const running =
    work.running || (last && task?.status === "working" && !task.stoppedAt);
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
  children,
}: {
  text: string;
  work: TurnWork;
  running: boolean;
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
  const underWay = running
    ? stepsUnderWay(
        work.rows.map((row) => row.item),
        folders,
        appName,
      )
    : [];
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
  return (
    <div data-slot="worked-for" data-running={running || undefined}>
      <ToolLine
        bare
        /*
         * A finished turn's rows are drawn once it is opened: a long turn's run to thousands of
         * steps (`useDrawnOnceOpened`). Not while it runs: a step under way reports to the computer
         * panel from its row (`useReportsDesktopActivity`), folded or not.
         */
        drawnWhenOpened={!running}
        icon={apps.length ? <WorkAppIcons names={apps} /> : undefined}
        // After the app's name, what was done goes on the sentence: "Google Calendar  worked for 2m".
        label={app ? text.charAt(0).toLowerCase() + text.slice(1) : text}
        /*
         * THE ONE APP, NAMED. "Worked through 2 steps" beside Google Calendar's logo said which app
         * only to someone who knew the logo; its rows don't name it (`LineShowsApp`). Where the
         * line's logo is one app's, the line names it beside the logo, before what was done:
         * "Google Calendar  Worked through 2 steps".
         */
        {...(app ? { lead: appName(app) } : {})}
        running={running}
        openKey={work.id}
        live={underWay.length ? <WorkingNow steps={underWay} /> : undefined}
      >
        <div className="space-y-3 py-1 text-sm">{children}</div>
      </ToolLine>
    </div>
  );
}

/** The apps a turn's steps were on, in the order it first used them, for the line's logos. */
function appsOf(work: TurnWork): string[] {
  return work.rows.flatMap(({ item }) => {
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
}

/**
 * A conversation turn's one line, from the moment the person sends to long after the answer
 * (`foldTurnWork`'s "conversation" scope draws it under their message).
 *
 * ONE LINE, AND ONLY ITS WORDS AND MARK CHANGE. Filmed from a real run, the turn used to be a
 * "Thinking" paragraph, then a line per step in two styles, then "Thinking" again between steps, then
 * a "Worked through 2 steps" line rebuilt above the Bot's words once it ended. Now one line says, in
 * one place: "Thinking", "Looking for a tool…", "Using Google Calendar…", and once the answer
 * starts, "Google Calendar  worked through 2 steps". Its mark is the step's under way, none while
 * the Bot thinks, and once it is done, the apps it used. The chevron's
 * room is kept from the first frame, so nothing moves when there comes to be something to open.
 */
export function TurnLine({
  work,
  busy,
  reconnecting = false,
  children,
}: {
  work: TurnWork;
  /** The Bot is working on the conversation now: a stopped turn is in flight but not moving. */
  busy: boolean;
  /** The Bot is waiting to try its model again: said in place of "Thinking". */
  reconnecting?: boolean;
  /** The folded rows, drawn as they would be on their own. */
  children: ReactNode;
}) {
  const folders = useContext(FolderNamesContext);
  const appName = useAppName();
  const items = work.rows.map((row) => row.item);
  const live = work.running && busy;
  const underWay = live ? stepsUnderWay(items, folders, appName) : [];
  // The last step taken, for the line's mark while the Bot thinks after it.
  const details = stepDetailsIn(folders, live, appName);
  const last = items
    .flatMap((item) =>
      item.kind === "tools"
        ? foldRereads(item.steps.map(details))
        : item.kind === "tool"
          ? [details(item)]
          : [],
    )
    .at(-1);
  const apps = appsOf(work);
  const app = onlyApp(items);
  const steps = stepsIn(work);
  const thinking = live && !underWay.length && !work.answered;
  /*
   * WHAT IT HAS DONE SO FAR, WHILE THE BOT IS TALKING. Its words after a step may be the answer or
   * only a remark before the next step, and nobody knows which until a step starts or the run ends.
   * The line says what it has done ("Google Calendar  Worked through 2 steps"), shimmering while the
   * run goes on: if the words were the answer, the run's end only stills it; if a step follows, the
   * line says that step. Said as done and still, it read as finished, and then started again.
   */
  const done = !underWay.length && (!live || work.answered);
  const said = underWay.length
    ? underWayLabel(underWay)
    : thinking
      ? reconnecting
        ? "Reconnecting…"
        : "Thinking"
      : steps === 0
        ? "Worked on it"
        : `Worked through ${steps} ${steps === 1 ? "step" : "steps"}`;
  // After the app's name, what was done goes on the sentence: "Google Calendar  worked through 2
  // steps". With no app named, it starts it: "Worked through 4 steps".
  const lead = done && app ? appName(app) : undefined;
  const label = lead ? said.charAt(0).toLowerCase() + said.slice(1) : said;
  const grid = foldGrid(items, folders, appName);
  /*
   * "THINKING" IS THE WORD ALONE, AS IT IS UNDER A MESSAGE. A sparkle beside it, and then the last
   * step's logo beside it between steps, put a picture by a state that has none. The mark's room is
   * kept, empty, so the words stay where a step's will be and nothing moves when one starts.
   */
  const mark = thinking ? (
    <span aria-hidden className="block size-4" />
  ) : underWay[0] ? (
    <BareStepMark step={underWay[0]} />
  ) : done && apps.length ? (
    <WorkAppIcons names={apps} />
  ) : last ? (
    <BareStepMark step={last} />
  ) : (
    <span aria-hidden className="block size-4" />
  );
  // Subtasks run for minutes: each one under way says how far along it is, beneath the line.
  const subtasks = underWay.filter((step) => step.kind === "subtask");
  return (
    <div data-slot="worked-for" data-running={live || undefined}>
      <ToolLine
        bare
        chevronRoom
        // Drawn once opened when it is over; while it runs, a step under way reports from its row.
        drawnWhenOpened={!live}
        icon={mark}
        label={label}
        {...(lead ? { lead } : {})}
        running={live}
        // Thinking shimmers as it does under a message: across the line, not on its one word.
        wide={thinking}
        status={live}
        openKey={work.id}
        live={subtasks.length ? <WorkingNow steps={subtasks} /> : undefined}
      >
        {work.rows.length ? (
          /*
           * ONE GAP BETWEEN EVERYTHING IN THE LINE. Rows of one run sat 8px apart, a run and the
           * Bot's words between runs 16px, so "Looked for a tool" stood off from the steps under it
           * as if it were something else. Every row and every line said on the way is 8px from the
           * next.
           */
          <div className="space-y-2 py-1 text-sm">
            <FoldGrid.Provider value={grid}>{children}</FoldGrid.Provider>
          </div>
        ) : undefined}
      </ToolLine>
    </div>
  );
}
