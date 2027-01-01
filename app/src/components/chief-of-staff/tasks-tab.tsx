import { WorkButton } from "@/components/licence/work-button";
import type { ScheduleClock } from "@openbot/shared/scheduled-time";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import {
  Fragment,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  ApprovalDetails,
  QuestionAnswers,
  RequestAnswers,
  useWaitingById,
} from "@/components/approvals/waiting";
import { ChannelAvatar } from "@/components/channels/avatar";
import { stashFirstMessage } from "@/components/channels/transcript-messages";
import {
  IconArrowUpRight,
  IconChecklist,
  IconCircleCheck,
  IconLoader2,
  IconMessageQuestion,
  IconPlayerPause,
  IconRadar,
  IconRoute,
  IconShieldCheck,
  IconUsers,
  IconX,
} from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { BoardRow, MetaTag } from "@/components/needs-you/board-row";
import {
  ItemFeedback,
  useItemFeedback,
} from "@/components/suggestions/item-feedback";
import { OriginBots } from "@/components/suggestions/origin-bots";
import { PausedRunAnswer } from "@/components/tasks-list/paused-run-answer";
import { PlaceLink } from "@/components/tasks-list/place-link";
import { UnavailableBots } from "@/components/tasks-list/unavailable-bots";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import type { TaskListEntry } from "@/lib/api/generated/model";
import {
  type ChiefOfStaffAnswer,
  chiefOfStaffCoverageQueryOptions,
} from "@/lib/chief-of-staff/queries";
import { useItemConversations } from "@/lib/deployment/queries";
import { inBackground } from "@/lib/in-background";
import { openWaitDialog } from "@/lib/item-dialog";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { stopIfNeedsCard } from "@/lib/plan/queries";
import { resolveSuggestionMutationOptions, sourceSite } from "@/lib/proactive";
import { relativeTime } from "@/lib/relative-time";
import { usePersonClock } from "@/lib/schedule-clock";
import {
  resolveTaskMutationOptions,
  tryTaskAgainMutationOptions,
} from "@/lib/tasks/mutations";
import { groupTasksList } from "@/lib/tasks-list/groups";
import {
  answerPausedRunMutationOptions,
  keepTaskOpenMutationOptions,
} from "@/lib/tasks-list/mutations";
import {
  lookRunning,
  type PausedEntry,
  pausedEntry,
} from "@/lib/tasks-list/paused-run";
import { answeredOnItsRow, entryPlace } from "@/lib/tasks-list/place";
import { tasksListKeys, tasksListQueryOptions } from "@/lib/tasks-list/queries";
import { queryClient } from "@/query-client";
import { ProactivityOffNotice } from "./off-notice";
import {
  ChiefOfStaffFrame,
  clockTime,
  RoutineRunsAreOnRoutines,
  type useChiefOfStaff,
  useLookNow,
} from "./page-frame";

type Page = ReturnType<typeof useChiefOfStaff>;

/**
 * A notice above the list: 16px to the next notice, and 48px in all to the first section, a
 * section's own gap. The section's 48px top stacked on a notice's margin left 80px between them.
 */
const NOTICE = "mb-4 [&+section]:mt-8";
type Configured = NonNullable<ChiefOfStaffAnswer["chiefOfStaff"]>;

/**
 * The Tasks tab: everything the Chief of Staff and its Bots bring the person, as one list in three
 * parts, as Claude Duet's Tasks tab lists what needs you, what it is working on and what is done.
 * Read from the person's Tasks list (`listTaskListEntries`, api/openapi/tasks.yaml), which the server
 * ranks: the tab draws it in that order and never sorts it again.
 *
 * - NEEDS YOU: items a Bot raised, approvals, questions, cards a run is stopped on in a conversation
 *   (a run paused at its limit among them), tasks to review, answer or try again, and stalled
 *   hand-offs. Now entries first, marked Now: only those were pushed. Its count is the
 *   sidebar's: both count the Needs you group (`groupTasksList`).
 * - BEING HANDLED: what Bots are working on, and what each waits on.
 * - DONE: what was finished today, folded.
 */
export function ChiefOfStaffTasksTab() {
  return (
    <ChiefOfStaffFrame
      description="Everything your Bots raised: what needs you first, then what they're working on and what's done."
      lookNow
      title="All tasks"
    >
      {(page) => <ChiefOfStaffTasks page={page} />}
    </ChiefOfStaffFrame>
  );
}

/** The tab's list under the page's header: what the tab draws for the Chief of Staff it is given. */
export function ChiefOfStaffTasks({
  page,
}: {
  page: Pick<Page, "chiefOfStaff" | "off">;
}) {
  const list = useQuery(tasksListQueryOptions());
  // The row a link opened the list on (lib/tasks-list/place.ts `answer`): a paused run, opened.
  const { entry: focus } = useSearch({ strict: false }) as { entry?: string };
  const clock = usePersonClock();
  const coverage = useQuery({
    ...chiefOfStaffCoverageQueryOptions(),
    enabled: page.chiefOfStaff !== null,
  });
  const entries = list.data?.entries ?? [];
  // One rule for what needs the person (lib/tasks-list/groups.ts): the sections, their counts, the
  // tab's badge and the sidebar's count are all these groups, in the server's order.
  const {
    needsYou: needs,
    beingHandled: handled,
    done,
  } = groupTasksList(entries);
  const nothing = entries.length === 0;

  return (
    <>
      {/* Off is said first, whatever is listed: nothing new arrives while it is. */}
      <ProactivityOffNotice className={NOTICE} off={page.off} />
      {/* Items off the list because the person lost their Bot: which Bot, why, who to ask. */}
      <UnavailableBots bots={list.data?.unavailable ?? []} className={NOTICE} />
      {list.error ? (
        <p className="mb-6 text-destructive text-sm" role="alert">
          {loadFailure(
            list.error,
            "Couldn't load what needs you. Try again in a moment.",
          )}
        </p>
      ) : null}
      {list.isPending || list.error ? null : nothing ? (
        page.off ? null : (
          <TasksEmpty
            chief={page.chiefOfStaff}
            noBots={coverage.data !== undefined && coverage.data.length === 0}
          />
        )
      ) : (
        <>
          <PageSection
            count={needs.length}
            description="Decisions, approvals, questions, tasks to read and what your Bots found. What can't wait comes first, and only that is pushed to you."
            title="Needs you"
          >
            {needs.length > 0 ? (
              <EntryRows entries={needs} focus={focus} />
            ) : (
              <PageEmpty icon={IconCircleCheck} title="Nothing needs you">
                {lastLooked(page.chiefOfStaff, clock)}
              </PageEmpty>
            )}
          </PageSection>
          {handled.length > 0 ? (
            <PageSection
              count={handled.length}
              description="What your Bots are working on, and what each is waiting on."
              title="Being handled"
            >
              <EntryRows entries={handled} />
            </PageSection>
          ) : null}
          {done.length > 0 ? (
            <DoneSection count={done.length} entries={done} />
          ) : null}
        </>
      )}
    </>
  );
}

/** Rows with a rule between each, in the list's own order; `focus`, the one a link opened. */
function EntryRows({
  entries,
  focus,
}: {
  entries: TaskListEntry[];
  focus?: string | undefined;
}) {
  return (
    <PageRows>
      {entries.map((entry, index) => (
        <Fragment key={entry.id}>
          {index > 0 ? <Separator /> : null}
          <EntryRow entry={entry} focused={entry.id === focus} />
        </Fragment>
      ))}
    </PageRows>
  );
}

/** Done today, folded until asked, as a finished list is everywhere else in OpenBot. */
function DoneSection({
  entries,
  count,
}: {
  entries: TaskListEntry[];
  count: number;
}) {
  const [open, setOpen] = useState(false);
  return (
    <PageSection
      action={
        // Short on screen; to a screen reader it says which list it opens.
        <Button
          aria-expanded={open}
          aria-label={open ? "Hide done tasks" : "Show done tasks"}
          onClick={() => setOpen((shown) => !shown)}
          size="sm"
          variant="ghost"
        >
          {open ? "Hide" : "Show"}
        </Button>
      }
      count={count}
      description={
        <>
          What on this list was finished today. <RoutineRunsAreOnRoutines />
        </>
      }
      title="Done"
    >
      {open ? <EntryRows entries={entries} /> : null}
    </PageSection>
  );
}

/** What an entry asks of the person, as its badge says it. Unknown asks say nothing. */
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

/** What an entry being handled is on. Unknown values say nothing. */
const WAITING_WORDS: Record<string, string> = {
  working: "Working on it",
  app: "Waiting on a connector",
  bot: "Waiting on another Bot",
  approval: "Finishing the rest, approval set aside",
};

/**
 * What an entry that stops a Bot asks of the person, or null for one that doesn't: an approval, a
 * question, or a card a run is stopped on in a conversation (an approval card, a choice, a form, a run
 * paused at its limit), which asks for an approval or an answer as its `ask` says. Each is answered
 * where it was asked, so its row is tinted as waiting and its button opens that conversation.
 */
function stopsOn(entry: TaskListEntry): "approval" | "answer" | null {
  if (entry.kind === "approval") return "approval";
  if (entry.kind === "question") return "answer";
  if (entry.kind === "card")
    return entry.ask === "approval" ? "approval" : "answer";
  return null;
}

/** The icon on an entry's square, by what it is: the app's first letter for an item read in one. */
function entryIcon(entry: TaskListEntry): ReactNode {
  switch (entry.kind) {
    case "approval":
      return <IconShieldCheck />;
    case "question":
      return <IconMessageQuestion />;
    case "card":
      return stopsOn(entry) === "approval" ? (
        <IconShieldCheck />
      ) : (
        <IconMessageQuestion />
      );
    case "task":
      return <IconChecklist />;
    case "handoff":
      return <IconRoute />;
    default: {
      const initial = (entry.sourceApp ?? "").trim().charAt(0).toUpperCase();
      return initial ? (
        <span aria-hidden className="font-medium">
          {initial}
        </span>
      ) : (
        <IconRadar />
      );
    }
  }
}

/** Read the list again behind the screen once an answer to one of its entries lands. */
const settleList = () =>
  inBackground(queryClient.invalidateQueries({ queryKey: tasksListKeys.all }));

/**
 * One entry: its bottom line, why it is here, where it came from (the Bots, their orbs, the app) and
 * when, and the answers it takes. Approvals, questions and cards open where they are answered; a task opens
 * its conversation; an item takes Work on it, Useful / Not useful and dismiss, as everywhere a Bot's
 * find is shown. A task a Bot says looks finished asks the person, who alone marks it done.
 */
export function EntryRow({
  entry,
  compact = false,
  focused = false,
}: {
  entry: TaskListEntry;
  /**
   * In the Needs you panel (`NeedsYouPanel`): its title, Now, which Bot and when, and its one
   * answer with dismiss. What it says in full, its tags and Useful / Not useful are on All tasks.
   */
  compact?: boolean;
  /** The row a link opened the list on: a paused run's, opened to its card and scrolled to. */
  focused?: boolean;
}) {
  // Where the server offers it, something a Bot found opens on its own page.
  const itemPages = useItemConversations();
  /*
   * EVERY ROW IN THE SHEET OPENS THE SAME PANEL (Guido, 2026-12-21). Where something a Bot found opens
   * beside the sheet, so does what a Bot is stopped on: a question, an approval, a hand-off. The row is
   * its words alone, as a found item's is, and its answers are in the panel.
   */
  if (
    compact &&
    itemPages &&
    entry.state === "needs_you" &&
    (entry.kind === "question" ||
      entry.kind === "approval" ||
      entry.kind === "handoff")
  )
    return <WaitRow entry={entry} />;
  const paused = entry.state === "needs_you" ? pausedEntry(entry) : null;
  if (paused)
    return (
      <PausedEntryRow compact={compact} entry={paused} focused={focused} />
    );
  if (answeredOnItsRow(entry))
    return <AnswerHereRow compact={compact} entry={entry} focused={focused} />;
  // A Bot is stopped on the person's answer: the row is tinted as waiting.
  const stopped = entry.state === "needs_you" && stopsOn(entry) !== null;
  return (
    <div
      data-entry={entry.id}
      data-entry-kind={entry.kind}
      data-entry-state={entry.state}
      data-speed={entry.speed}
      data-stopped={stopped ? "" : undefined}
      data-slot="task-list-entry"
    >
      <BoardRow
        actions={<EntryActions compact={compact} entry={entry} />}
        actionsBeside={compact}
        // A Bot's find: Work on it and dismiss wait for the pointer. What a Bot is stopped on keeps its answer in sight.
        actionsOnHover={compact && entry.kind === "item"}
        detail={compact ? null : entry.detail}
        icon={compact ? <EntryBotOrb entry={entry} /> : entryIcon(entry)}
        quiet={compact}
        meta={compact ? compactMeta(entry) : entryMeta(entry)}
        // Its words open where it is answered or worked on, as everywhere it is listed.
        place={entryPlace(entry, { itemPages })}
        state={entry.state}
        title={entry.title}
        waiting={stopped}
      />
    </div>
  );
}

/** In the sheet, something a Bot is stopped on: its words open it in the panel (`openWaitDialog`). */
function WaitRow({ entry }: { entry: TaskListEntry }) {
  return (
    <div
      data-entry={entry.id}
      data-entry-kind={entry.kind}
      data-entry-state={entry.state}
      data-speed={entry.speed}
      data-stopped=""
      data-slot="task-list-entry"
    >
      <BoardRow
        icon={<EntryBotOrb entry={entry} />}
        meta={compactMeta(entry)}
        onSelect={() => openWaitDialog(entry)}
        quiet
        state={entry.state}
        title={entry.title}
        waiting
      />
    </div>
  );
}

/**
 * A run nobody was watching, paused at its limit, waiting on the person to say whether it goes on: a
 * scheduled check or a Chief of Staff's look with no conversation to open, or a routine, goal or task
 * that has one. As the leaders have a paused task opened to answer it (Claude Code's scheduled tasks,
 * Cursor, ChatGPT's tasks), Answer opens the run's own card under the row, the card its conversation
 * draws, where Keep going and Stop here are (`PausedRunAnswer`). The row names what it was doing it
 * for (the check's focus, the routine's title), since its title is only the card's heading.
 */
function PausedEntryRow({
  entry,
  compact = false,
  focused = false,
}: {
  entry: PausedEntry;
  /** In the Needs you sheet: Answer on the right, as every row there has its answers. */
  compact?: boolean;
  /** A link opened the list on it (`entryPlace`'s `answer`): open, and in view. */
  focused?: boolean;
}) {
  const [open, setOpen] = useState(focused);
  const answering = useMutation(answerPausedRunMutationOptions(queryClient));
  const panel = useId();
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focused) row.current?.scrollIntoView?.({ block: "center" });
  }, [focused]);
  const toggle = () => setOpen((shown) => !shown);
  const host = entry.pausedRun.host.title?.trim();
  return (
    <div
      ref={row}
      data-entry={entry.id}
      data-entry-kind={entry.kind}
      data-entry-state={entry.state}
      data-paused-run={entry.pausedRun.id}
      data-speed={entry.speed}
      data-stopped=""
      data-slot="task-list-entry"
    >
      <BoardRow
        actions={
          <Button
            aria-controls={open ? panel : undefined}
            aria-expanded={open}
            aria-label={`Answer: ${entry.title}`}
            onClick={toggle}
            size="sm"
            variant="outline"
          >
            Answer
          </Button>
        }
        actionsBeside={compact}
        // Open, its card says how far it got, so the row doesn't say it twice.
        detail={open || compact ? null : entry.detail}
        icon={compact ? <EntryBotOrb entry={entry} /> : <IconPlayerPause />}
        quiet={compact}
        meta={
          compact
            ? compactMeta(entry)
            : entryMeta(
                entry,
                host ? (
                  <span className="min-w-0 truncate" key="host">
                    {host}
                  </span>
                ) : null,
              )
        }
        more={
          <div id={panel}>
            <PausedRunAnswer answering={answering} entry={entry} />
          </div>
        }
        onSelect={toggle}
        open={open}
        state={entry.state}
        title={entry.title}
        waiting
      />
    </div>
  );
}

/**
 * Something waiting on the person with no conversation to open and no page (`answeredOnItsRow`): a
 * Bot asked in a run of its own (a routine, a check-in, a run on another Bot's behalf, a conversation
 * since gone), so it is answered here, on its row, with the answers every other place gives it.
 *
 * - An approval: Review opens under the row what it would do and where, whole, and its answers
 *   (Allow, Deny and the standing ones; for a hand-off, Don't do it and I did it myself), the ones the
 *   Needs you board on a Bot's page and the approval card in a conversation give it.
 * - A question: Answer opens the box to answer in, and ✕ puts it down, as on the board.
 * - A stalled hand-off: Open goes to its Bot's Activity, where it is picked up.
 *
 * Found from a person's report (21 Dec 2026): two approvals sat in Needs you with no control at all.
 */
function AnswerHereRow({
  entry,
  compact = false,
  focused = false,
}: {
  entry: TaskListEntry;
  compact?: boolean;
  /** A link opened the list on it (`entryPlace`'s `answer`): open, and in view. */
  focused?: boolean;
}) {
  const [open, setOpen] = useState(focused);
  const panel = useId();
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focused) row.current?.scrollIntoView?.({ block: "center" });
  }, [focused]);
  const waiting = useWaitingById();
  const request =
    entry.kind === "approval" ? waiting.request(entry.sourceId) : undefined;
  const question =
    entry.kind === "question" ? waiting.question(entry.sourceId) : undefined;
  // Answered somewhere else since the list was read: the list reads itself again, and the row goes.
  const gone =
    entry.kind !== "handoff" &&
    !waiting.loading &&
    !waiting.failure &&
    !request &&
    !question;
  useEffect(() => {
    if (gone) settleList();
  }, [gone]);
  const toggle = () => setOpen((shown) => !shown);
  const bot = entryBot(entry);
  const failed = waiting.failure ? (
    <span className="text-destructive" key="failed" role="alert">
      {failureSaid(waiting.failure.error)}
    </span>
  ) : null;

  let actions: ReactNode = null;
  let more: ReactNode;
  if (entry.kind === "handoff")
    actions = bot ? (
      <Button
        aria-label={`Open: ${entry.title}`}
        render={
          <Link params={{ agentId: bot.id }} to="/bots/$agentId/activity" />
        }
        size="sm"
        variant="outline"
      >
        Open
      </Button>
    ) : null;
  else if (entry.kind === "question")
    actions = question ? (
      <QuestionAnswers
        label={`Answer: ${entry.title}`}
        onAnswered={settleList}
        question={question}
        variant="outline"
      />
    ) : null;
  else {
    actions = (
      <Button
        aria-controls={open ? panel : undefined}
        aria-expanded={open}
        aria-label={`Review: ${entry.title}`}
        onClick={toggle}
        size="sm"
        variant="outline"
      >
        Review
      </Button>
    );
    more = request ? (
      <div className="flex flex-col gap-2" id={panel}>
        {/* Why it asks, which the sheet's short row leaves out. */}
        {compact && entry.detail ? (
          <p className="text-muted-foreground text-sm">{entry.detail}</p>
        ) : null}
        <ApprovalDetails action={request.action} />
        <div className="flex flex-wrap items-center gap-1.5">
          <RequestAnswers onAnswered={settleList} request={request} />
        </div>
      </div>
    ) : (
      <div id={panel} />
    );
  }

  return (
    <div
      ref={row}
      data-entry={entry.id}
      data-entry-kind={entry.kind}
      data-entry-state={entry.state}
      data-speed={entry.speed}
      data-stopped=""
      data-slot="task-list-entry"
    >
      <BoardRow
        actions={actions}
        actionsBeside={compact}
        // Why it asks: on All tasks under the title, in the sheet at the top of what opens.
        detail={compact ? null : entry.detail}
        icon={compact ? <EntryBotOrb entry={entry} /> : entryIcon(entry)}
        meta={[...(compact ? compactMeta(entry) : entryMeta(entry)), failed]}
        more={more}
        onSelect={more ? toggle : undefined}
        open={open}
        quiet={compact}
        state={entry.state}
        title={entry.title}
        waiting
      />
    </div>
  );
}

/**
 * An entry's quiet line of where and when: Now, what it asks, what it waits on, the app, the Bots and
 * when, with `after` (what a paused run was doing) after what it asks. When is when it last changed,
 * the time the list is ordered by (`updatedAt`), so the times read in the rows' order: shown when it
 * was raised, Needs you read 6h, 13h, 2h, 6h down the list (dogfooding, 19 Dec 2026).
 */
function entryMeta(entry: TaskListEntry, after?: ReactNode): ReactNode[] {
  const holder = entry.bots[0];
  const from = entry.bots.filter((bot) => bot.role === "origin");
  const site = entry.link ? sourceSite(entry.link) : null;
  const ask = ASK_WORDS[entry.ask];
  const waiting = entry.waitingOn ? WAITING_WORDS[entry.waitingOn] : undefined;
  return [
    entry.state === "needs_you" && entry.speed === "now" ? (
      <Badge key="now" variant="warning">
        Now
      </Badge>
    ) : null,
    entry.state === "needs_you" && ask ? (
      <MetaTag key="ask">{ask}</MetaTag>
    ) : null,
    after ?? null,
    entry.state === "being_handled" && waiting ? (
      <span key="waiting">{waiting}</span>
    ) : null,
    entry.sourceApp ? <MetaTag key="app">{entry.sourceApp}</MetaTag> : null,
    holder ? <span key="holder">{holder.name}</span> : null,
    from.length > 0 ? <OriginBots bots={from} key="from" /> : null,
    <span key="when">
      {entry.doneAt
        ? `Done ${relativeTime(entry.doneAt)}`
        : relativeTime(entry.updatedAt)}
    </span>,
    entry.link ? (
      <a
        className="inline-flex items-center gap-0.5 hover:text-foreground"
        href={entry.link}
        key="open"
        rel="noreferrer"
        target="_blank"
      >
        {site ? `Open ${site}` : "Open"}
        <IconArrowUpRight aria-hidden className="size-3" />
      </a>
    ) : null,
  ];
}

/** The Bot an entry came from, or the one holding it: the compact row's orb and name. */
function entryBot(entry: TaskListEntry) {
  return entry.bots.find((one) => one.role === "origin") ?? entry.bots[0];
}

/** In the Needs you sheet, the row starts with its Bot's orb, not a kind's icon: who it is from. */
function EntryBotOrb({ entry }: { entry: TaskListEntry }) {
  const bot = entryBot(entry);
  return bot ? (
    <span aria-hidden="true">
      <ChannelAvatar participantIds={[bot.id]} size={20} />
    </span>
  ) : null;
}

/** The compact row's line: Now, the Bot it came from (or holds it) and when it last changed. */
function compactMeta(entry: TaskListEntry): ReactNode[] {
  const bot = entryBot(entry);
  return [
    entry.speed === "now" ? (
      <Badge key="now" variant="warning">
        Now
      </Badge>
    ) : null,
    bot ? <span key="bot">{bot.name}</span> : null,
    <span key="when">{relativeTime(entry.updatedAt)}</span>,
  ];
}

/**
 * Open, to the conversation where the entry is answered or worked on (`entryPlace`), through the one
 * link every surface draws it with (`PlaceLink`), so Review lands on the approval's card. Nothing when
 * it has none: an item's source is its "Open gmail.com" beside it, and a paused run opens on its row.
 */
function OpenButton({ entry, label }: { entry: TaskListEntry; label: string }) {
  const place = entryPlace(entry);
  if (place?.kind !== "conversation") return null;
  return (
    <Button
      aria-label={`${label}: ${entry.title}`}
      render={<PlaceLink place={place} />}
      size="sm"
      variant="outline"
    >
      {label}
    </Button>
  );
}

/** The answers an entry takes, by what it is and where it stands. */
function EntryActions({
  entry,
  compact,
}: {
  entry: TaskListEntry;
  compact: boolean;
}) {
  if (entry.kind === "item" && entry.state === "needs_you")
    return <ItemActions compact={compact} entry={entry} />;
  if (entry.kind === "task" && entry.state === "needs_you")
    return <TaskActions entry={entry} />;
  if (entry.state !== "needs_you")
    return <OpenButton entry={entry} label="Open" />;
  const stops = stopsOn(entry);
  return (
    <OpenButton
      entry={entry}
      label={
        stops === "approval" ? "Review" : stops === "answer" ? "Answer" : "Open"
      }
    />
  );
}

/**
 * An item a Bot raised: Work on it hands it to the Bot in a conversation of its own, Useful
 * and Not useful teach the Bot, and dismiss hides it for 30 days, as on every screen that shows one.
 */
function ItemActions({
  entry,
  compact,
}: {
  entry: TaskListEntry;
  compact: boolean;
}) {
  const navigate = useNavigate();
  const holder = entry.bots[0];
  const act = useMutation({
    ...resolveSuggestionMutationOptions(queryClient, {
      openConversation: ({ id, message, started }) => {
        if (!started) stashFirstMessage(id, message);
        void navigate({ to: "/channel/$channelId", params: { channelId: id } });
      },
    }),
    onSettled: settleList,
  });
  const give = useItemFeedback();
  /*
   * ONE WAY IN. Where the item opens in its dialog, its words are how it is worked on: the dialog
   * shows what the Bot found and what it suggests, and a reply there starts the work. A Work on it
   * beside them did something else, which read as two ways in (Guido, 2026-12-21).
   */
  const opensInDialog = useItemConversations() && entry.state === "needs_you";
  const pressed = act.isPending ? act.variables.action : null;
  const error =
    act.error ??
    (give.error && give.variables?.feedback.verdict === "useful"
      ? give.error
      : null);
  return (
    <>
      {opensInDialog ? null : (
        <WorkButton
          disabled={act.isPending}
          onClick={() => {
            // Bots can't run until a card is added: the dialog says why, in place of a run.
            if (stopIfNeedsCard()) return;
            act.mutate({ id: entry.sourceId, action: "start" });
          }}
          size="sm"
          variant="outline"
        >
          {pressed === "start" ? "Starting…" : "Work on it"}
        </WorkButton>
      )}
      {holder && !compact ? (
        <ItemFeedback
          disabled={act.isPending}
          give={give}
          // The rating the list read from the server, so a reload shows it as it was given.
          suggestion={{
            id: entry.sourceId,
            botId: holder.id,
            feedback: entry.feedback ?? null,
          }}
        />
      ) : null}
      <Button
        aria-label={`Dismiss ${entry.title}`}
        disabled={act.isPending}
        onClick={() => act.mutate({ id: entry.sourceId, action: "dismiss" })}
        size="icon-sm"
        variant="ghost"
      >
        <IconX />
      </Button>
      {error ? (
        <span className="text-destructive text-xs" role="alert">
          {failureSaid(error)}
        </span>
      ) : null}
    </>
  );
}

/**
 * A task that needs the person. Said to look finished by its Bot: Mark done or Not yet, since only
 * the person marks a task done. One that couldn't finish: Try again. Anything else opens it.
 */
function TaskActions({ entry }: { entry: TaskListEntry }) {
  const resolve = useMutation({
    ...resolveTaskMutationOptions(queryClient),
    onSettled: settleList,
  });
  const keep = useMutation(keepTaskOpenMutationOptions(queryClient));
  const retry = useMutation({
    ...tryTaskAgainMutationOptions(queryClient),
    onSettled: settleList,
  });
  const busy = resolve.isPending || keep.isPending || retry.isPending;
  const error = resolve.error ?? keep.error ?? retry.error;
  return (
    <>
      {entry.looksDone ? (
        <>
          <Button
            disabled={busy}
            onClick={() => resolve.mutate({ id: entry.sourceId, done: true })}
            size="sm"
            variant="outline"
          >
            {resolve.isPending ? "Marking…" : "Mark done"}
          </Button>
          <Button
            disabled={busy}
            onClick={() => keep.mutate(entry.sourceId)}
            size="sm"
            variant="ghost"
          >
            Not yet
          </Button>
        </>
      ) : entry.ask === "retry" ? (
        <Button
          disabled={busy}
          onClick={() => retry.mutate(entry.sourceId)}
          size="sm"
          variant="outline"
        >
          {retry.isPending ? "Starting…" : "Try again"}
        </Button>
      ) : null}
      <OpenButton entry={entry} label="Open" />
      {error ? (
        <span className="text-destructive text-xs" role="alert">
          {failureSaid(error)}
        </span>
      ) : null}
    </>
  );
}

/** "Last looked 10:02 AM.", on the person's own clock, or that it hasn't yet. */
function lastLooked(chief: Configured | null, clock: ScheduleClock) {
  const run = chief?.lastRun;
  return run
    ? `Last looked ${clockTime(run.startedAt, clock)}.`
    : "It hasn't looked yet.";
}

/**
 * The tab with nothing on it, for why: no Bots for it to look across; its first look still running
 * (watch it in Chat); or nothing needs the person, with when it last looked and Look now.
 */
function TasksEmpty({
  chief,
  noBots,
}: {
  chief: Configured | null;
  noBots: boolean;
}) {
  const look = useLookNow(chief);
  const clock = usePersonClock();
  if (noBots)
    return (
      <PageEmpty
        action={
          <Button
            render={<Link search={{ new: true }} to="/bots" />}
            size="sm"
            variant="outline"
          >
            New Bot
          </Button>
        }
        icon={IconUsers}
        title="Your Chief of Staff looks across your Bots"
      >
        Make a Bot, or start using one shared with you, and it joins here.
      </PageEmpty>
    );
  // A look paused at its limit is not a first look under way: it waits on the person. One that
  // never looked and isn't looking now waits for its own page, its schedule or Look now: opening
  // this list starts none, so it says it hasn't looked yet, with Look now.
  const first = chief && lookRunning(chief.lastRun);
  if (first)
    return (
      <div data-empty="first-look">
        <PageEmpty
          action={
            <Button
              render={<Link to="/chief-of-staff" />}
              size="sm"
              variant="outline"
            >
              Watch it look
            </Button>
          }
          icon={SpinningLoader}
          title="Taking its first look"
        >
          It's reading what your Bots found. What needs you shows here when it's
          done.
        </PageEmpty>
      </div>
    );
  return (
    <div data-empty="nothing">
      <PageEmpty
        action={
          chief ? (
            // Its answer is a toast, as the header's is (`useLookNow`): nothing here moves. A look it
            // queued reads as working until it ends, then says what it found.
            <Button
              aria-busy={look.isPending || look.looking}
              disabled={look.isPending || look.looking}
              onClick={() => look.press()}
              size="sm"
              variant="outline"
            >
              {look.isPending
                ? "Starting…"
                : look.looking
                  ? "Looking…"
                  : "Look now"}
            </Button>
          ) : null
        }
        icon={IconCircleCheck}
        title="Nothing needs you"
      >
        {lastLooked(chief, clock)}
      </PageEmpty>
    </div>
  );
}

/** The loader, turning, for the first look's empty state. */
function SpinningLoader({ className }: { className?: string }) {
  return <IconLoader2 className={`${className ?? ""} animate-spin`} />;
}
