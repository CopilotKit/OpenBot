import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ComponentType, Fragment } from "react";
import {
  IconAlertTriangle,
  IconChecklist,
  IconCircleCheck,
  IconCircleDashed,
  IconFileCheck,
  IconHandStop,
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
import { agentListQueryOptions } from "@/lib/agents/queries";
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
  isRequestRead,
  REQUEST_ACTIONS,
  RequestStanding,
  RequestsReadCard,
  requestOf,
} from "./manage-tasks-list-requests";
import { NothingListed, OrgChangeBody } from "./organization-card-parts";
import type { SettingsToolCardProps } from "./registry";
import { SettingsReadCard } from "./settings-read-card";

/**
 * `manage_tasks_list`, drawn: the person's Tasks list, and what its rows' buttons do, done by asking
 * a Bot. A read is the list in its three parts, as the Tasks tab lists them. A change is its before
 * and after, then the task as its own row now reads it: the row's icon and dot, its status in the
 * row's words, the row's line under it (that a stop keeps what was done, why it couldn't finish) and
 * Open to its conversation. Reopen, Try again and Stop are the row's own buttons (task-row.tsx).
 * The requests the Bots wait on (read, put off, brought back) are drawn by
 * manage-tasks-list-requests.tsx, as the decision dock shows them.
 *
 * Everything comes from the tool's structured answer, so the card reads the same live and after a
 * reload. Stacked for the chat column: one section under another, full width.
 */

type IconLike = ComponentType<{ className?: string }>;

/** Each action's mark on the card's tile, and what it asks for before it has an answer. */
const ACTIONS: Record<string, { icon: IconLike; asked: string }> = {
  read: { icon: IconChecklist, asked: "Tasks list" },
  stop: { icon: IconPlayerStop, asked: "Stop a task" },
  retry: { icon: IconReload, asked: "Try a task again" },
  reopen: { icon: IconCircleDashed, asked: "Reopen a task" },
  mark_done: { icon: IconCircleCheck, asked: "Mark a task done" },
  keep_open: { icon: IconCircleDashed, asked: "Keep a task open" },
  say_looks_done: { icon: IconFileCheck, asked: "Say a task looks done" },
};

const LIST_TITLE = "Tasks list";
const TASKS_SCREEN = [{ label: "Tasks", path: TASKS_TAB }] as const;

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
};

/** One entry on the list, as the tool reads it out. */
type Entry = {
  id: string;
  kind: string;
  state: string;
  speed: string;
  title: string;
  ask: string;
  bots: string[];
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
  if (action === "read")
    return (
      <TasksReadCard
        output={output}
        state={state}
        {...(reason ? { reason } : {})}
      />
    );
  if (isRequestRead(action))
    return (
      <RequestsReadCard
        output={output}
        state={state}
        {...(reason ? { reason } : {})}
      />
    );
  const look = ACTIONS[action] ??
    REQUEST_ACTIONS[action] ?? { icon: IconChecklist, asked: LIST_TITLE };
  const change = changeViewOf(output);
  const task = taskOf(output?.task);
  const request = requestOf(output?.request);
  const done = state === "done";
  return (
    <AdminChangeCard
      caption={LIST_TITLE}
      footer={
        done && change ? (
          <OrgChangeBody
            after={
              task ? (
                <TaskStanding task={task} />
              ) : request ? (
                <RequestStanding request={request} />
              ) : null
            }
            change={change}
            icon={IconChecklist}
            made
            screens={TASKS_SCREEN}
          />
        ) : done ? (
          <ScreenLinks screens={TASKS_SCREEN} />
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
  const roster = useQuery(agentListQueryOptions());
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

/** What an entry asks of the person, as the Tasks tab's badge says it. Unknown asks say nothing. */
const ASK_WORDS: Record<string, string> = {
  decision: "Decision",
  action: "Action",
  information: "For information",
  approval: "Approve",
  question: "Answer",
  review: "Review",
  input: "Give input",
  retry: "Try again",
};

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

const PARTS = [
  { state: "needs_you", title: "Needs you", count: "needsYou" },
  { state: "being_handled", title: "Being handled", count: "beingHandled" },
  { state: "done", title: "Done", count: "done" },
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
      link={{ to: TASKS_TAB, label: "Open Tasks" }}
      state={state}
      title={LIST_TITLE}
      {...(reason ? { reason } : {})}
    >
      {total === 0 ? (
        <NothingListed>Nothing on your Tasks list.</NothingListed>
      ) : (
        PARTS.map((part) => {
          const rows = entries.filter((one) => one.state === part.state);
          const count = counts ? counts[part.count] : rows.length;
          if (count === 0) return null;
          const more = Math.max(0, count - Math.min(rows.length, SHOWN));
          return (
            <section aria-label={part.title} key={part.state}>
              <CardLabel>
                {part.title} <span className="tabular-nums">{count}</span>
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
                      And {more} more on your Tasks list.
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
  const ask = entry.state === "needs_you" ? ASK_WORDS[entry.ask] : undefined;
  const meta = [ask, entry.bots[0]].filter(Boolean).join(" · ");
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
