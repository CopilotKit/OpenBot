import { Link } from "@tanstack/react-router";
import { type ComponentType, Fragment } from "react";
import {
  IconAlertTriangle,
  IconArchive,
  IconChecklist,
  IconCircleCheck,
  IconCircleDashed,
  IconClock,
  IconCornerDownRight,
  IconFileCheck,
  IconHandStop,
  IconInbox,
  IconMessageQuestion,
  IconPlayerStop,
  IconProgress,
  IconRadar,
  IconReload,
  IconRoute,
  IconShieldCheck,
} from "@/components/icons";
import {
  STOPPED_BY_OPENBOT_ICON,
  STOPPED_BY_YOU_ICON,
} from "@/components/tasks/stop-icons";
import { TASKS_TAB } from "@/components/tasks-list/parts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { useNamedBotList } from "@/lib/chief-of-staff/coordinator";
import { tryingAgainWords } from "@/lib/inbox/model";
import { ASK_WORDS } from "@/lib/inbox/words";
import {
  couldNotFinish,
  failureSentence,
  TASK_STOPPED,
  TASK_STOPPED_SHORT,
} from "@/lib/tasks/queries";
import { cn } from "@/lib/utils";
import {
  AdminChangeCard,
  CardLabel,
  CardRows,
  ScreenLinks,
} from "./admin-card-parts";
import { type ChangeView, changeViewOf } from "./admin-tool-results";
import {
  changeLinesFrom,
  EntryStanding,
  entryNowOf,
  entryPlace,
  HistoryReadCard,
  OpenEntryCard,
  RequestStanding,
  RequestsReadCard,
  requestNowOf,
  useListScreen,
  usePlaceWords,
} from "./inbox-card-parts";
import { NothingListed, OrgChangeBody } from "./organization-card-parts";
import type { SettingsToolCardProps } from "./registry";
import { SettingsReadCard } from "./settings-read-card";

/**
 * `manage_tasks_list`, drawn: the person's Tasks list, and what its rows' buttons do, done by asking
 * a Bot. A read is the list in its three parts, as the Tasks tab lists them. A change is its before
 * and after, then the task as its own row now reads it: the row's icon and dot, its status in the
 * row's words, the row's line under it (that a stop keeps what was done, why it couldn't finish) and
 * Open to its conversation. Reopen, Try again and Stop are the row's own buttons (task-row.tsx).
 *
 * Everything comes from the tool's structured answer, so the card reads the same live and after a
 * reload. Stacked for the chat column: one section under another, full width.
 */

type IconLike = ComponentType<{ className?: string }>;

/** Each action's mark on the card's tile, and what it asks for before it has an answer. */
const ACTIONS: Record<string, { icon: IconLike; asked: string }> = {
  read: { icon: IconChecklist, asked: "Tasks list" },
  stop: { icon: IconPlayerStop, asked: "Stop a task" },
  redirect: { icon: IconCornerDownRight, asked: "Redirect a task" },
  retry: { icon: IconReload, asked: "Try a task again" },
  reopen: { icon: IconCircleDashed, asked: "Reopen a task" },
  mark_done: { icon: IconCircleCheck, asked: "Mark a task done" },
  keep_open: { icon: IconCircleDashed, asked: "Keep a task open" },
  say_looks_done: { icon: IconFileCheck, asked: "Say a task looks done" },
  dismiss: { icon: IconArchive, asked: "Dismiss from review" },
  restore: { icon: IconInbox, asked: "Bring back to review" },
  put_off_request: { icon: IconClock, asked: "Save for Later" },
  bring_back_request: { icon: IconInbox, asked: "Bring back from Later" },
};

const LIST_TITLE = "Tasks list";

/* ------------------------------------------------------------------------------------------------
 * The tool's answer, read tolerantly: a field this app doesn't know is ignored.
 * --------------------------------------------------------------------------------------------- */

/** Where a task stands, in the few states its row tells apart (the server's `standing`). */
type Standing =
  | "done"
  | "open"
  | "working"
  | "needs_input"
  | "ready_for_review"
  | "couldnt_finish"
  | "stopped";

/** A task as its row reads it after Reopen, Try again or Stop. */
type TaskNow = {
  id: string;
  title: string;
  status: string;
  standing: Standing;
  botId: string;
  conversationId: string;
  failure: string | null;
  reconnect: Reconnect | null;
};

/**
 * The app a task stopped on because the person's account for it is signed out, as the server says
 * it (`reconnect`), for Reconnect. Null on everything else, and from a server from before.
 */
type Reconnect = { appId: string; name: string };

/** One entry on the list, as the tool reads it out. */
type Entry = {
  id: string;
  kind: string;
  state: string;
  speed: string;
  title: string;
  ask: string;
  bots: string[];
  reconnect: Reconnect | null;
  /** In progress, waiting out a failure that passes: when it tries again. Null otherwise. */
  tryingAgainAt: string | null;
};

type Counts = { needsYou: number; beingHandled: number; done: number };

const STANDINGS = new Set<string>([
  "done",
  "open",
  "working",
  "needs_input",
  "ready_for_review",
  "couldnt_finish",
  "stopped",
]);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string =>
  typeof value === "string" ? value : "";
const reconnectOf = (value: unknown): Reconnect | null =>
  isObject(value) &&
  typeof value.appId === "string" &&
  typeof value.name === "string"
    ? { appId: value.appId, name: value.name }
    : null;

function taskOf(value: unknown): TaskNow | null {
  if (!isObject(value) || typeof value.id !== "string") return null;
  const standing = text(value.standing);
  if (!STANDINGS.has(standing)) return null;
  return {
    id: value.id,
    title: text(value.title),
    status: text(value.status),
    standing: standing as Standing,
    botId: text(value.botId),
    conversationId: text(value.conversationId),
    failure: typeof value.failure === "string" ? value.failure : null,
    reconnect: reconnectOf(value.reconnect),
  };
}

function entriesOf(value: unknown): Entry[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isObject).flatMap((one) =>
    typeof one.id === "string"
      ? [
          {
            id: one.id,
            kind: text(one.kind),
            state: text(one.state),
            speed: text(one.speed),
            title: text(one.title),
            ask: text(one.ask),
            bots: Array.isArray(one.bots)
              ? one.bots.filter((bot): bot is string => typeof bot === "string")
              : [],
            reconnect: reconnectOf(one.reconnect),
            tryingAgainAt:
              typeof one.tryingAgainAt === "string" ? one.tryingAgainAt : null,
          },
        ]
      : [],
  );
}

function countsOf(value: unknown): Counts | null {
  if (!isObject(value)) return null;
  const count = (key: string) =>
    typeof value[key] === "number" ? (value[key] as number) : 0;
  return {
    needsYou: count("needsYou"),
    beingHandled: count("beingHandled"),
    done: count("done"),
  };
}

/* ------------------------------------------------------------------------------------------------
 * The card
 * --------------------------------------------------------------------------------------------- */

export function ManageTasksListCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const action = text(args.action);
  const read = { output, state, ...(reason ? { reason } : {}) };
  if (action === "read") return <TasksReadCard {...read} />;
  if (action === "read_requests") return <RequestsReadCard {...read} />;
  if (action === "read_history")
    return <HistoryReadCard view={text(args.view)} {...read} />;
  if (action === "open") return <OpenEntryCard {...read} />;
  return (
    <TasksChangeCard
      action={action}
      entryId={text(args.entryId)}
      output={output}
      state={state}
      {...(reason ? { reason } : {})}
    />
  );
}

/**
 * A change, done: its before and after, then what it changed as its own row now reads it (a task, an
 * entry in Inbox, or a request), and the list it is on.
 */
function TasksChangeCard({
  action,
  entryId,
  output,
  state,
  reason,
}: {
  action: string;
  entryId: string;
  output: Record<string, unknown> | null;
  state: SettingsToolCardProps["state"];
  reason?: string;
}) {
  const words = usePlaceWords();
  const look = ACTIONS[action] ?? { icon: IconChecklist, asked: LIST_TITLE };
  const task = taskOf(output?.task);
  const entry = entryNowOf(output?.entry);
  const request = requestNowOf(output?.request);
  // Inbox on the entry's own row while it is still listed; a dismissed one is no longer there.
  const listed = entry && entryPlace(entry) !== "dismissed" ? entry.id : "";
  const screen = useListScreen(listed || (entryId && !entry ? entryId : ""));
  const view = changeViewOf(output);
  const change = view && {
    ...view,
    changes:
      view.changes.length > 0
        ? view.changes
        : changeLinesFrom(
            output,
            entry?.title ?? request?.subject ?? "",
            words,
          ),
  };
  const done = state === "done";
  const after = task ? (
    <TaskStanding task={task} />
  ) : entry ? (
    <EntryStanding entry={entry} />
  ) : request ? (
    <RequestStanding request={request} />
  ) : null;
  return (
    <AdminChangeCard
      caption={screen.path === TASKS_TAB ? LIST_TITLE : screen.label}
      footer={
        done && change ? (
          <OrgChangeBody
            after={after}
            change={change}
            icon={look.icon}
            made
            screens={[screen]}
          />
        ) : done ? (
          <ScreenLinks screens={[screen]} />
        ) : null
      }
      icon={look.icon}
      message={reason}
      state={state}
      title={change?.summary ?? look.asked}
    />
  );
}

/**
 * What the approval card shows while it waits: the change in a sentence, and the task with where it
 * stands now and where it would stand, in its row's words.
 */
export function ManageTasksListApproval({ change }: { change: unknown }) {
  const view: ChangeView | undefined = changeViewOf(change);
  if (!view) return null;
  return (
    <OrgChangeBody change={view} headline icon={IconChecklist} made={false} />
  );
}

/* ------------------------------------------------------------------------------------------------
 * The task as its row reads it now
 * --------------------------------------------------------------------------------------------- */

/** The row's icon and dot for each standing (task-row.tsx's `look`). */
function lookOf(task: TaskNow): { Icon: IconLike; dot?: string } {
  switch (task.standing) {
    case "stopped":
      // The person's stop is quiet; one OpenBot stopped waits on a reply.
      return task.status === "stopped"
        ? { Icon: STOPPED_BY_OPENBOT_ICON, dot: "bg-warning" }
        : { Icon: STOPPED_BY_YOU_ICON, dot: "bg-muted-foreground" };
    case "couldnt_finish":
      return { Icon: IconAlertTriangle, dot: "bg-destructive" };
    case "working":
      return { Icon: IconProgress, dot: "animate-pulse bg-success" };
    case "needs_input":
      return { Icon: IconHandStop, dot: "bg-warning" };
    case "ready_for_review":
      return { Icon: IconFileCheck, dot: "bg-warning" };
    case "done":
      return { Icon: IconCircleCheck };
    default:
      return { Icon: IconCircleDashed };
  }
}

/** The status in the row's words. */
const STANDING_WORDS: Record<Standing, string> = {
  done: "Done",
  open: "Open",
  working: "Working",
  needs_input: "Needs input",
  ready_for_review: "Ready for review",
  couldnt_finish: "Couldn't finish",
  stopped: "Stopped",
};

/** The row's line under its status (task-row.tsx's `nextLine`). */
function lineOf(task: TaskNow): string | null {
  if (task.reconnect && task.standing === "needs_input")
    return `${task.reconnect.name} is offline. Reconnect it and this task carries on.`;
  if (task.standing === "stopped")
    return task.status === "stopped"
      ? task.failure
        ? failureSentence(task.failure)
        : TASK_STOPPED_SHORT
      : TASK_STOPPED;
  if (task.standing === "couldnt_finish") return couldNotFinish(task.failure);
  if (task.standing === "working") return "Just started.";
  return null;
}

function TaskStanding({ task }: { task: TaskNow }) {
  // Named by the one rule: never the coordinator's own name.
  const roster = useNamedBotList();
  const bot = roster.data?.find((one) => one.id === task.botId)?.name;
  const { Icon, dot } = lookOf(task);
  const line = lineOf(task);
  return (
    <div data-task-now={task.id}>
      <CardLabel>Where it stands</CardLabel>
      <CardRows>
        <Item data-task-state={task.standing} size="sm">
          <ItemMedia className="relative" variant="icon">
            <Icon />
            {dot ? (
              <span
                aria-hidden="true"
                className={cn(
                  "absolute -top-0.5 -right-0.5 size-2 rounded-full ring-2 ring-card",
                  dot,
                )}
              />
            ) : null}
          </ItemMedia>
          <ItemContent className="min-w-0">
            <ItemTitle className="line-clamp-none [overflow-wrap:anywhere]">
              {task.title}
            </ItemTitle>
            <ItemDescription>
              {[STANDING_WORDS[task.standing], bot].filter(Boolean).join(" · ")}
            </ItemDescription>
            {line ? (
              <ItemDescription className="line-clamp-none text-foreground">
                {line}
              </ItemDescription>
            ) : null}
          </ItemContent>
          {task.conversationId ? (
            <ItemActions>
              <Button
                render={
                  <Link
                    params={{ channelId: task.conversationId }}
                    to="/channel/$channelId"
                  />
                }
                size="sm"
                variant="outline"
              >
                Open
              </Button>
            </ItemActions>
          ) : null}
        </Item>
      </CardRows>
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * The list
 * --------------------------------------------------------------------------------------------- */

/** The mark on an entry's square, by what it is, as the Tasks tab draws it. */
const KIND_ICONS: Record<string, IconLike> = {
  approval: IconShieldCheck,
  question: IconMessageQuestion,
  card: IconMessageQuestion,
  task: IconChecklist,
  handoff: IconRoute,
};

/** At most this many rows a part; the rest are on the Tasks tab. */
const SHOWN = 5;

/** The list's three parts, named as the list in use names them (`usePlaceWords`). */
const PARTS = [
  { state: "needs_you", place: "review", count: "needsYou" },
  { state: "being_handled", place: "progress", count: "beingHandled" },
  { state: "done", place: "done", count: "done" },
] as const;

function TasksReadCard({
  output,
  state,
  reason,
}: {
  output: Record<string, unknown> | null;
  state: SettingsToolCardProps["state"];
  reason?: string;
}) {
  const screen = useListScreen();
  const words = usePlaceWords();
  const entries = entriesOf(output?.entries);
  const counts = countsOf(output?.counts);
  const total = counts
    ? counts.needsYou + counts.beingHandled + counts.done
    : entries.length;
  return (
    <SettingsReadCard
      caption={
        counts
          ? counts.needsYou === 0
            ? "Nothing needs you"
            : `${counts.needsYou} ${counts.needsYou === 1 ? "needs" : "need"} you`
          : undefined
      }
      icon={IconChecklist}
      link={{ to: screen.path, label: `Open ${screen.label}` }}
      state={state}
      title={LIST_TITLE}
      {...(reason ? { reason } : {})}
    >
      {total === 0 ? (
        <NothingListed>Nothing in {screen.label}.</NothingListed>
      ) : (
        PARTS.map((part) => {
          const rows = entries.filter((one) => one.state === part.state);
          const count = counts ? counts[part.count] : rows.length;
          if (count === 0) return null;
          const more = Math.max(0, count - Math.min(rows.length, SHOWN));
          return (
            <section aria-label={words[part.place]} key={part.state}>
              <CardLabel>
                {words[part.place]}{" "}
                <span className="tabular-nums">{count}</span>
              </CardLabel>
              <CardRows>
                {rows.slice(0, SHOWN).map((entry, index) => (
                  <Fragment key={entry.id}>
                    {index > 0 ? <Separator /> : null}
                    <EntryRow entry={entry} />
                  </Fragment>
                ))}
                {more > 0 ? (
                  <>
                    {rows.length > 0 ? <Separator /> : null}
                    <p className="px-3 py-2.5 text-muted-foreground text-xs">
                      And {more} more in {screen.label}.
                    </p>
                  </>
                ) : null}
              </CardRows>
            </section>
          );
        })
      )}
    </SettingsReadCard>
  );
}

function EntryRow({ entry }: { entry: Entry }) {
  const Icon = KIND_ICONS[entry.kind] ?? IconRadar;
  const waits = entry.state === "needs_you";
  // A task stopped on an app signed out asks for Reconnect, and says which app is offline.
  const ask = !waits
    ? undefined
    : entry.reconnect
      ? "Reconnect"
      : ASK_WORDS[entry.ask];
  const offline =
    waits && entry.reconnect ? `${entry.reconnect.name} is offline` : undefined;
  // In progress and waiting out a failure that passes: when it tries again, as Inbox's row says.
  const again =
    entry.state === "being_handled"
      ? tryingAgainWords(entry.tryingAgainAt)
      : undefined;
  const meta = [ask, offline, again, entry.bots[0]].filter(Boolean).join(" · ");
  return (
    <Item data-entry={entry.id} data-entry-state={entry.state} size="sm">
      <ItemMedia variant="icon">
        <Icon />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle
          className={cn(
            "line-clamp-2 w-auto [overflow-wrap:anywhere]",
            entry.state === "done" && "text-muted-foreground",
          )}
        >
          {entry.title}
        </ItemTitle>
        {meta ? <ItemDescription>{meta}</ItemDescription> : null}
      </ItemContent>
      {entry.state === "needs_you" && entry.speed === "now" ? (
        <ItemActions>
          <Badge variant="warning">Now</Badge>
        </ItemActions>
      ) : null}
    </Item>
  );
}
