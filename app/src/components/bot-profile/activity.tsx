import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, useState } from "react";
import { useBotLooking } from "@/components/bot-proactivity/use-bot-looking";
import {
  IconArrowsExchange,
  type IconBell,
  IconCalendarRepeat,
  IconChecks,
  IconChevronDown,
  IconChevronRight,
  IconClock,
  IconClockPlay,
  IconHelpCircle,
  IconHistory,
  IconListDetails,
  IconTargetArrow,
} from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import {
  SettingRow,
  useCheckInsBlocked,
} from "@/components/suggestions/proactive-panel";
import { TaskRow } from "@/components/tasks/task-row";
import { TASKS_TAB } from "@/components/tasks-list/parts";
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
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import {
  type ActivityEntry,
  type ActivityGroup,
  groupActivity,
  isRoutine,
} from "@/lib/bot-lifecycle/activity-groups";
import {
  cancelFollowUpMutationOptions,
  stopHandoffMutationOptions,
} from "@/lib/bot-lifecycle/mutations";
import {
  type ActivityItem,
  type ActivityKind,
  type BotActivity,
  botCompletedActivityPagesQueryOptions,
} from "@/lib/bot-lifecycle/queries";
import { stoppedLabel } from "@/lib/bot-proactivity/looking";
import { conversationTitle } from "@/lib/channels/label";
import { channelListQueryOptions } from "@/lib/channels/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { useReadOnly } from "@/lib/licence/read-only";
import { OFF_WHILE_READ_ONLY } from "@/lib/licence/read-only-words";
import { loadFailure } from "@/lib/load-failure";
import { checkInPause, proactiveSettingsQueryOptions } from "@/lib/proactive";
import { relativeTime } from "@/lib/relative-time";
import { routinesQueryOptions } from "@/lib/routines/queries";
import { scheduleWords } from "@/lib/routines/words";
import { useListWords } from "@/lib/inbox/design-words";
import { readSettled } from "@/lib/settled-read";
import { orderTasks } from "@/lib/tasks/groups";
import { taskListQueryOptions } from "@/lib/tasks/queries";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { useBotActivity } from "./use-bot-reads";

const ICONS: Record<ActivityKind, typeof IconBell> = {
  routine: IconCalendarRepeat,
  responsibility: IconTargetArrow,
  handoff: IconArrowsExchange,
  approval: IconChecks,
  question: IconHelpCircle,
  follow_up: IconClockPlay,
};

const KIND_LABEL: Record<ActivityKind, string> = {
  routine: "Routine",
  responsibility: "Goal",
  handoff: "Delegated task",
  approval: "Approval",
  question: "Question",
  follow_up: "Follow-up",
};

/**
 * Where an item opens: its conversation when it has one, otherwise the screen that owns its kind. A
 * run paused at its limit with no conversation (a scheduled check, a Chief of Staff's look) opens the
 * Tasks list, where its card is answered.
 */
function linkFor(item: ActivityItem, agentId: string) {
  if (item.channelId)
    return (
      <Link to="/channel/$channelId" params={{ channelId: item.channelId }} />
    );
  if (item.pausedRunId) return <Link to={TASKS_TAB as never} />;
  switch (item.kind) {
    case "approval":
    case "question":
      return <Link params={{ agentId }} to="/bots/$agentId" />;
    case "responsibility":
      return <Link params={{ agentId }} to="/bots/$agentId/routines" />;
    case "routine":
      return <Link params={{ agentId }} to="/bots/$agentId/routines" />;
    default:
      return null;
  }
}

export function ActivityRow({
  agentId,
  item,
  live = false,
  schedule,
}: {
  agentId: string;
  item: ActivityItem;
  /** Under way now: a pulsing dot on its icon, the warning colour when it is waiting on the person. */
  live?: boolean;
  /**
   * When a lined-up routine or goal runs, in words ("Every weekday at 9:00"). Said in place of its
   * status and due time: a routine read "due · 2 weeks ago", which said neither when it runs nor
   * that it runs again.
   */
  schedule?: string | null;
}) {
  const stop = useMutation(stopHandoffMutationOptions(queryClient));
  const cancel = useMutation(cancelFollowUpMutationOptions(queryClient));
  const Icon = ICONS[item.kind];
  const link = linkFor(item, agentId);
  const when = relativeTime(item.at);
  const upcoming = Date.parse(item.at) > Date.now();
  // Lined up, and nothing starts by itself: it says so in place of when, whatever time is held.
  const held = useReadOnly();
  const words = useListWords();
  // A routine or goal in the Routines page's words (`routine-row.tsx`): Running now, or On and when.
  const recurring = item.kind === "routine" || item.kind === "responsibility";
  const line =
    recurring && item.status === "running" && !item.needsYou
      ? [KIND_LABEL[item.kind], "Running now", item.detail]
      : schedule
        ? [
            KIND_LABEL[item.kind],
            held ? OFF_WHILE_READ_ONLY : "On",
            schedule,
            upcoming && !held ? `next ${when}` : null,
          ]
        : item.status === "due" && when && !item.needsYou
          ? // A one-off lined up for a time: when it is due, or that it was, in one phrase.
            [
              KIND_LABEL[item.kind],
              held
                ? OFF_WHILE_READ_ONLY
                : upcoming
                  ? `due ${when}`
                  : `was due ${when}`,
              item.detail,
            ]
          : [
              KIND_LABEL[item.kind],
              item.needsYou ? words.input.toLowerCase() : item.status,
              when || null,
              item.detail,
            ];
  const control = item.stoppable ? (
    <Button
      disabled={stop.isPending}
      onClick={() => stop.mutate({ agentId, id: item.id })}
      size="sm"
      variant="outline"
    >
      {stop.isPending ? "Stopping…" : "Stop"}
    </Button>
  ) : item.cancellable ? (
    <Button
      disabled={cancel.isPending}
      onClick={() => cancel.mutate({ agentId, id: item.id })}
      size="sm"
      variant="outline"
    >
      {cancel.isPending ? "Cancelling…" : "Cancel"}
    </Button>
  ) : null;
  const content = (
    <>
      <ItemMedia className="relative" variant="icon">
        <Icon />
        {live ? (
          <span
            aria-hidden="true"
            className={cn(
              "absolute -top-0.5 -right-0.5 size-2 animate-pulse rounded-full ring-2 ring-card",
              item.needsYou ? "bg-warning" : "bg-success",
            )}
          />
        ) : null}
      </ItemMedia>
      {/* One line, cut with an ellipsis; the whole title shows on hover. */}
      <ItemContent className="min-w-0">
        <ItemTitle className="block w-auto truncate" title={item.title}>
          {item.title}
        </ItemTitle>
        <ItemDescription>{line.filter(Boolean).join(" · ")}</ItemDescription>
      </ItemContent>
    </>
  );
  /*
   * A row with a Stop or Cancel keeps the row itself unlinked, so the button is not nested inside a
   * link; the conversation is still one click away through the title's own link.
   */
  if (control)
    return (
      <Item size="sm">
        {content}
        <ItemActions>
          {link ? (
            <Button render={link} size="sm" variant="outline">
              Open
            </Button>
          ) : null}
          {control}
        </ItemActions>
      </Item>
    );
  return link ? (
    <Item render={link} size="sm">
      {content}
    </Item>
  ) : (
    <Item size="sm">{content}</Item>
  );
}

/**
 * A Bot's activity in the groups its Activity page lists: its own activity, its tasks in their live
 * state, its routines and its check-ins, put together by `groupActivity`. The Activity page draws
 * these groups and the Bot page's row to it counts them, so the two never disagree.
 */
function useActivityGroups(
  agentId: string,
  boardAbove = false,
  /** Finished work read past the activity's newest with Show more, newest first. */
  moreFinished: readonly ActivityItem[] = [],
) {
  const activity = useBotActivity(agentId);
  const taskList = useQuery(taskListQueryOptions());
  const channels = useInfiniteQuery(channelListQueryOptions());
  // What the Routines page reads, to count its rows as it draws them (`routinesSummary`).
  const routines = useQuery(routinesQueryOptions());
  const checkIns = useQuery(proactiveSettingsQueryOptions());
  const channel = (channelId: string) =>
    channels.data?.find((candidate) => candidate.id === channelId);
  const goalRoutineIds = new Set(
    (routines.data?.routines ?? [])
      .filter((routine) => routine.goalId)
      .map((routine) => routine.id),
  );
  /*
   * When each lined-up routine runs, in words, by the activity's id for it: a routine by its own
   * schedule, a goal by the schedules of the routines that run it that are on.
   */
  const scheduleOf = (item: ActivityItem): string | null => {
    const all = routines.data?.routines ?? [];
    const [prefix, id] = [
      item.id.slice(0, item.id.indexOf(":")),
      item.id.slice(item.id.indexOf(":") + 1),
    ];
    if (item.kind === "routine" && prefix === "routine") {
      const routine = all.find((candidate) => candidate.id === id);
      return routine ? scheduleWords(routine) : null;
    }
    if (item.kind === "responsibility" && prefix === "responsibility") {
      const runs = all.filter(
        (routine) => routine.goalId === id && routine.enabled,
      );
      return runs.length
        ? runs.map((routine) => scheduleWords(routine)).join(", ")
        : null;
    }
    return null;
  };
  const ownCheckIns = (checkIns.data ?? []).filter(
    (checkIn) => checkIn.botId === agentId && checkIn.enabled,
  );
  const groups = activity.data
    ? groupActivity({
        activity: withMoreFinished(activity.data, moreFinished),
        tasks: orderTasks(
          (taskList.data ?? []).filter((task) => task.agentId === agentId),
          (channelId) => channel(channelId)?.busy === true,
          Date.now(),
        ),
        checkIns: ownCheckIns,
        goalRoutineIds,
        boardAbove,
      })
    : [];
  return {
    activity,
    taskList,
    channel,
    goalRoutineIds,
    ownCheckIns,
    groups,
    scheduleOf,
    pending: !readSettled(activity) || !readSettled(taskList),
  };
}

/** The activity with the finished work read past its newest added after it, each item once. */
function withMoreFinished(
  activity: BotActivity,
  moreFinished: readonly ActivityItem[],
): BotActivity {
  if (moreFinished.length === 0) return activity;
  const listed = new Set(activity.completed.map((item) => item.id));
  return {
    ...activity,
    completed: [
      ...activity.completed,
      ...moreFinished.filter((item) => !listed.has(item.id)),
    ],
  };
}

/**
 * The finished work past the newest the activity holds, read a page at a time when the person asks
 * for it with Show more. `offered` is whether there is any: the activity's `completedNextCursor` is
 * a cursor only when there is more, and an OpenBot from before it sends none, so nothing is offered.
 */
function useMoreFinished(agentId: string, after: string | null | undefined) {
  const [asked, setAsked] = useState(false);
  const pages = useInfiniteQuery({
    ...botCompletedActivityPagesQueryOptions(agentId, after ?? ""),
    enabled: asked && typeof after === "string",
  });
  const items = asked
    ? (pages.data?.pages.flatMap((page) => page.completed) ?? [])
    : [];
  return {
    items,
    // Still offered after a page failed, so the person can try again.
    offered:
      typeof after === "string" &&
      (!asked || pages.isPending || pages.hasNextPage || pages.isError),
    loading:
      asked &&
      (pages.isPending || pages.isFetchingNextPage || pages.isRefetching),
    error: asked ? pages.error : null,
    showMore: () => {
      if (!asked) setAsked(true);
      else if (!pages.data) void pages.refetch();
      else void pages.fetchNextPage();
    },
  };
}

/**
 * The row to a Bot's activity, inside "For you". Starts with a separator, because it follows the
 * card's other rows. The Bot's routines have their own section under For you (`BotRoutinesSummary`),
 * so this row is the way to everything else it did and is doing.
 */
export function BotActivityRow({ agentId }: { agentId: string }) {
  const { activity, groups, pending } = useActivityGroups(agentId);
  if (pending) return null;
  return (
    <>
      <Separator />
      <AllActivityItem
        activity={activity.data}
        agentId={agentId}
        error={activity.error}
        groups={groups}
        title="Activity"
      />
    </>
  );
}

function AllActivityItem({
  activity,
  agentId,
  error,
  groups,
  title,
}: {
  activity: BotActivity | undefined;
  agentId: string;
  /** Why the activity couldn't be read, when it couldn't. */
  error?: unknown;
  /** What the Activity page lists, which the summary counts. */
  groups: readonly ActivityGroup[];
  title: string;
}) {
  const readOnly = useReadOnly();
  return (
    <Item
      render={<Link params={{ agentId }} to="/bots/$agentId/activity" />}
      size="sm"
    >
      <ItemContent>
        <ItemTitle>{title}</ItemTitle>
        <ItemDescription>
          {activity
            ? activitySummary(activity, groups, readOnly)
            : loadFailure(error, "Couldn't load this Bot's activity.")}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <IconChevronRight className="size-4 text-muted-foreground" />
      </ItemActions>
    </Item>
  );
}

/**
 * The Bot page's one line about its activity: what is running, what is lined up and which goals
 * wait to be asked. Finished work is only counted when there is nothing else to say. A goal that
 * runs only when asked is never "scheduled": it was, and a Bot with one routine read "2 scheduled".
 *
 * Counted from what the Activity page lists (`groups`, its tasks included), so the row never says
 * there is nothing while the page it opens lists something. FOUND LIVE: it said "No tasks, routines
 * or goals yet" over an Activity page with a finished task under Done, because it counted only the
 * Bot's own activity. Without `groups`, the Bot's own activity alone.
 */
export function activitySummary(
  activity: BotActivity,
  groups: readonly ActivityGroup[] = groupActivity({ activity, tasks: [] }),
  readOnly = false,
): string {
  const onDemand = activity.onDemand?.length ?? 0;
  const count = (id: ActivityGroup["id"]) =>
    groups.find((group) => group.id === id)?.entries.length ?? 0;
  const inProgress = count("needs_you") + count("working");
  const parts = [
    inProgress ? `${inProgress} in progress` : null,
    activity.scheduled.length ? `${activity.scheduled.length} scheduled` : null,
    onDemand ? `${onDemand} on demand` : null,
    activity.scheduled.length && readOnly ? OFF_WHILE_READ_ONLY : null,
  ].filter(Boolean);
  if (parts.length) return parts.join(" · ");
  return groups.length
    ? "Nothing running or scheduled"
    : "No tasks, routines or goals yet";
}

/**
 * What the row to the Bot's Routines says: how many of its routines are lined up, and how many wait
 * to be asked. It counts only what the Routines page lists, as that page lists it: a routine that
 * runs a goal is one of the goal's starts (`goalRoutineIds`), not a second row, and each check-in
 * that is on is lined up too (`checkIns`).
 *
 * FOUND IN REVIEW: a goal and the routine that runs it counted as "2 scheduled", and check-ins not
 * at all, while the Routines page showed one row for the goal and one for the check-in.
 */
export function routinesSummary(
  activity: BotActivity,
  routinesPage: {
    /** The routines the Routines page draws under a goal (`goalId`). */
    goalRoutineIds: ReadonlySet<string>;
    /** How many of the Bot's check-ins are on. */
    checkIns: number;
  } = { goalRoutineIds: new Set(), checkIns: 0 },
  readOnly = false,
): string {
  const scheduled =
    activity.scheduled.filter(
      (item) =>
        isRoutine(item) &&
        !(
          item.kind === "routine" &&
          routinesPage.goalRoutineIds.has(item.id.slice("routine:".length))
        ),
    ).length + routinesPage.checkIns;
  const onDemand = (activity.onDemand ?? []).filter(isRoutine).length;
  const parts = [
    scheduled ? `${scheduled} scheduled` : null,
    onDemand ? `${onDemand} on demand` : null,
    scheduled && readOnly ? OFF_WHILE_READ_ONLY : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : "No routines yet.";
}

/**
 * The row for one entry: a task in its own conversation, with the way back to the conversation that
 * asked for it; a check-in as the Routines list draws it; anything else as this page always has.
 */
function EntryRow({
  agentId,
  blocked,
  botName,
  entry,
  scheduleOf,
  settled,
  titleOf,
}: {
  agentId: string;
  blocked: string | null;
  botName: string;
  entry: ActivityEntry;
  /** When a lined-up routine or goal runs, in words, or null. */
  scheduleOf: (item: ActivityItem) => string | null;
  /** Under Done: a task there asks for nothing. */
  settled: boolean;
  /** What a conversation is called, or null when the list has not reached it. */
  titleOf: (channelId: string) => string | null;
}) {
  if (entry.kind === "task") {
    const origin = entry.listed.task.originChannelId;
    return (
      <TaskRow
        askedIn={
          origin ? { channelId: origin, title: titleOf(origin) } : undefined
        }
        listed={entry.listed}
        settled={settled}
      />
    );
  }
  if (entry.kind === "check_in")
    return (
      <SettingRow
        agentId={agentId}
        blocked={blocked}
        botName={botName}
        label="Proactive"
        setting={entry.checkIn}
        showBot={false}
      />
    );
  return (
    <ActivityRow
      agentId={agentId}
      item={entry.item}
      live={entry.live}
      schedule={scheduleOf(entry.item)}
    />
  );
}

/**
 * Everything this Bot is doing for the person, grouped by where it stands: what needs them first,
 * then what is working, what is lined up, what is done, what failed, and what recurs. A group with
 * nothing in it is not drawn (`groupActivity`).
 *
 * It lists the conversations the Bot opened to do a piece of work in, which stay out of the
 * conversation list, each with a link back to the conversation that asked for it. Routines, goals
 * and check-ins are under Recurring, which ends on a row to the Bot's Routines, where they are
 * changed.
 */
/** Nothing listed yet, under a heading of its own where the page around it has other sections. */
function EmptyActivity({ title }: { title: string | undefined }) {
  const empty = (
    <PageEmpty icon={IconHistory} title="No activity yet">
      Tasks, routines and proactive checks show up here once this Bot starts
      them.
    </PageEmpty>
  );
  return title ? <PageSection title={title}>{empty}</PageSection> : empty;
}

export function BotActivitySections({
  agentId,
  boardAbove = false,
  emptyTitle,
}: {
  agentId: string;
  /** The Needs you board sits above, so tasks and what the Bot asked are not listed twice. */
  boardAbove?: boolean;
  /**
   * A heading for the empty state, where it follows other sections (Bot admin's Activity tab, under
   * the audit log) and would otherwise read as part of the one above.
   */
  emptyTitle?: string;
}) {
  const more = useMoreFinished(
    agentId,
    useBotActivity(agentId).data?.completedNextCursor,
  );
  const {
    activity,
    taskList,
    channel,
    goalRoutineIds,
    ownCheckIns,
    groups,
    pending,
    scheduleOf,
  } = useActivityGroups(agentId, boardAbove, more.items);
  // The kinds of waiting work the person opened past their newest few (`foldedByKind`).
  const [unfolded, setUnfolded] = useState<string[]>([]);
  const words = useListWords();
  // Show more goes under the last group of finished work, where older finished work lands.
  const lastFinished = groups
    .filter((group) => FINISHED_GROUPS.has(group.id))
    .at(-1)?.id;
  const bots = useQuery(agentListQueryOptions());
  // Its check rows say it doesn't look while it doesn't: off for all, paused, or read-only.
  const offForAll = useCheckInsBlocked();
  const looking = useBotLooking(agentId);
  const readOnly = useReadOnly();
  const blocked = looking ? stoppedLabel(looking) : offForAll;
  if (pending || activity.isPending) return null;
  if (activity.error)
    return (
      <PageSection title="Activity">
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure(
            activity.error,
            "Couldn't load this Bot's activity. Try again in a moment.",
          )}
        </p>
      </PageSection>
    );
  const titleOf = (channelId: string) => {
    const found = channel(channelId);
    return (found && conversationTitle(found)) || null;
  };
  return (
    <>
      {/* The tasks failing to load leaves the rest listed, and says which part is missing. */}
      {taskList.error ? (
        <p className="text-destructive text-sm" role="alert">
          {loadFailure(
            taskList.error,
            "Couldn't load this Bot's tasks. Try again in a moment.",
          )}
        </p>
      ) : null}
      {groups.length === 0 && !taskList.error ? (
        <EmptyActivity title={emptyTitle} />
      ) : null}
      {groups.map((group) => (
        <PageSection
          key={group.id}
          title={group.id === "needs_you" ? words.review : group.title}
        >
          <PageRows>
            {/*
             * What waits on the person comes in kinds (approvals, questions, tasks, stalled
             * hand-offs), and a Bot can pile up a hundred of one. Each kind shows its newest few,
             * with the rest of it a click away, as Needs you does (`NeedsYouRows`).
             */}
            {(group.id === "needs_you"
              ? foldedByKind(group.entries, unfolded)
              : group.entries.map((entry) => ({ entry }) as FoldedRow)
            ).map((row, index) => (
              <Fragment key={"entry" in row ? row.entry.key : row.key}>
                {index > 0 ? <Separator /> : null}
                {"entry" in row ? (
                  <EntryRow
                    agentId={agentId}
                    blocked={blocked}
                    botName={
                      bots.data?.find((bot) => bot.id === agentId)?.name ??
                      "This Bot"
                    }
                    entry={row.entry}
                    scheduleOf={scheduleOf}
                    settled={group.id === "done"}
                    titleOf={titleOf}
                  />
                ) : (
                  <ShowMoreOfKind
                    count={row.hidden}
                    onShow={() => setUnfolded((open) => [...open, row.kind])}
                  />
                )}
              </Fragment>
            ))}
            {/* The Bot's routines are changed on one page, its Routines. This row goes there. */}
            {group.id === "recurring" ? (
              <>
                <Separator />
                <Item
                  render={
                    <Link params={{ agentId }} to="/bots/$agentId/routines" />
                  }
                  size="sm"
                >
                  <ItemMedia variant="icon">
                    <IconClock />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>Routines</ItemTitle>
                    <ItemDescription>
                      {routinesSummary(
                        activity.data,
                        {
                          goalRoutineIds,
                          // One whose Bot's Proactivity paused isn't lined up to run.
                          checkIns: ownCheckIns.filter(
                            (checkIn) => !checkInPause(checkIn),
                          ).length,
                        },
                        readOnly,
                      )}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <IconChevronRight className="size-4 text-muted-foreground" />
                  </ItemActions>
                </Item>
              </>
            ) : null}
          </PageRows>
          {group.id === lastFinished ? (
            <MoreFinished
              error={more.error}
              loading={more.loading}
              offered={more.offered}
              onShowMore={more.showMore}
            />
          ) : null}
        </PageSection>
      ))}
      <BotActionsSection agentId={agentId} />
    </>
  );
}

/** How many of one kind of waiting work show before the rest of that kind folds away. */
const WAITING_SHOWN = 3;

/** A row of a group: an entry, or the row that opens the rest of one kind. */
type FoldedRow =
  | { entry: ActivityEntry }
  | { key: string; kind: string; hidden: number };

/** The kind a waiting entry is folded with: a task, or an item's own kind. */
function waitingKind(entry: ActivityEntry): string {
  return entry.kind === "item" ? entry.item.kind : entry.kind;
}

/**
 * What waits on the person, kind by kind, in the order each kind's newest arrived: each kind's
 * newest {@link WAITING_SHOWN}, then a row for the rest of that kind, unless the person opened it
 * (`unfolded`). Nothing is dropped: every entry is behind its kind's row.
 */
export function foldedByKind(
  entries: readonly ActivityEntry[],
  unfolded: readonly string[],
): FoldedRow[] {
  const kinds = new Map<string, ActivityEntry[]>();
  for (const entry of entries) {
    const kind = waitingKind(entry);
    kinds.set(kind, [...(kinds.get(kind) ?? []), entry]);
  }
  return [...kinds].flatMap(([kind, ofKind]): FoldedRow[] => {
    const open = unfolded.includes(kind) || ofKind.length <= WAITING_SHOWN;
    const shown = open ? ofKind : ofKind.slice(0, WAITING_SHOWN);
    return [
      ...shown.map((entry) => ({ entry })),
      ...(open
        ? []
        : [
            {
              key: `more:${kind}`,
              kind,
              hidden: ofKind.length - WAITING_SHOWN,
            },
          ]),
    ];
  });
}

/** The row that opens the rest of one kind, in the words and look of Needs you's. */
function ShowMoreOfKind({
  count,
  onShow,
}: {
  count: number;
  onShow: () => void;
}) {
  return (
    <Item onClick={onShow} render={<button type="button" />} size="sm">
      <ItemContent>
        <ItemTitle className="text-muted-foreground">
          Show {count} more
        </ItemTitle>
      </ItemContent>
      <ItemActions>
        <IconChevronDown className="size-4 text-muted-foreground" />
      </ItemActions>
    </Item>
  );
}

/** The groups finished work is listed in: older finished work lands in one of these. */
const FINISHED_GROUPS: ReadonlySet<ActivityGroup["id"]> = new Set([
  "done",
  "stopped",
  "failed",
]);

/**
 * Show more, under the finished work: only while the server says there is more, as on Admin's
 * People and Teams, and what went wrong when a page couldn't be read.
 */
function MoreFinished({
  error,
  loading,
  offered,
  onShowMore,
}: {
  error: unknown;
  loading: boolean;
  offered: boolean;
  onShowMore: () => void;
}) {
  return (
    <>
      {offered ? (
        <Button
          className="mt-4"
          disabled={loading}
          onClick={onShowMore}
          size="sm"
          variant="outline"
        >
          {loading ? "Loading…" : "Show more"}
        </Button>
      ) : null}
      {error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure(
            error,
            "Couldn't load more of this Bot's finished work. Try again in a moment.",
          )}
        </p>
      ) : null}
    </>
  );
}

/**
 * Where this Bot's actions are: the audit trail, narrowed to it.
 *
 * The lists above are tasks, routines and goals. A file saved, a page opened or an app called in a
 * conversation is none of those, so a Bot could work all day and this page said nothing had
 * finished. Those actions are recorded once, in the trail, with whether each was allowed, blocked
 * or did not happen; this links there rather than keeping a second copy here. Only for someone who
 * can open the trail: Settings › Activity in the personal edition, Admin › Audit for an admin.
 */
function BotActionsSection({ agentId }: { agentId: string }) {
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const admin = isOrganizationAdmin(
    useQuery(currentUserQueryOptions()).data?.role,
  );
  if (!personal && !admin) return null;
  return (
    <PageSection title="Actions">
      <PageRows>
        <Item
          render={
            personal ? (
              <Link search={{ bot: agentId }} to="/settings/activity" />
            ) : (
              <Link search={{ bot: agentId }} to="/admin/audit" />
            )
          }
          size="sm"
        >
          <ItemMedia variant="icon">
            <IconListDetails />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>Every action this Bot took</ItemTitle>
            <ItemDescription>
              See the files, pages and connectors it used, and which were
              allowed, blocked or didn't happen.
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <IconChevronRight className="size-4 text-muted-foreground" />
          </ItemActions>
        </Item>
      </PageRows>
    </PageSection>
  );
}
