import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, Navigate, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef } from "react";
import {
  FindingFailure,
  ItemWorkFailure,
} from "@/components/channels/finding-origin";
import { stashFirstMessage } from "@/components/channels/transcript-messages";
import { IconArrowLeft, IconSettings } from "@/components/icons";
import {
  FindingSource,
  useMarkOpened,
} from "@/components/inbox/finding-source";
import { ReplyPiece } from "@/components/inbox/reply-piece";
import { InboxRowLead } from "@/components/inbox/row-lead";
import { HeadSearchButton } from "@/components/navigation/head-search-button";
import {
  ItemFeedback,
  useItemFeedback,
} from "@/components/suggestions/item-feedback";
import { agentListQueryOptions } from "@/lib/agents/queries";
import type { CheckInItem } from "@/lib/api/generated/model";
import {
  checkInItemKeys,
  checkInItemQueryOptions,
} from "@/lib/check-in-items/queries";
import { useListedBot } from "@/lib/chief-of-staff/coordinator";
import { finishAttributes } from "@/lib/finish";
import { useBackTo } from "@/lib/history-trail";
import { inBackground } from "@/lib/in-background";
import { inboxTitle, rowWhen } from "@/lib/inbox/model";
import { restoreFindingMutationOptions } from "@/lib/inbox/mutations";
import {
  inboxCountQueryOptions,
  inboxOffersQueryOptions,
} from "@/lib/inbox/queries";
import { failureSaid } from "@/lib/load-failure";
import { BotMarkdown } from "@/lib/markdown";
import { stopIfNeedsCard } from "@/lib/plan/queries";
import {
  changeProactiveSettingMutationOptions,
  type ItemConversation,
  proactiveSettingsQueryOptions,
  replyToItemMutationOptions,
  resolveSuggestionMutationOptions,
  workConversation,
} from "@/lib/proactive";
import {
  type BotTask,
  failureSentence,
  jobHeld,
  stoppedByYou,
  TASK_DONE_LABEL,
  TASK_STOPPED,
  TASK_STOPPED_LABEL,
  TASK_STOPPED_SHORT,
  taskListQueryOptions,
  taskQueryOptions,
  taskStateLabel,
} from "@/lib/tasks/queries";
import { queryClient } from "@/query-client";

/**
 * A FINDING, ON A PAGE OF ITS OWN IN INBOX: who found it and when, what it is, where it came from,
 * the replies its Bot suggests, a box to reply in, Work on it, Dismiss and Stop checking (the check
 * that found it), and Useful / Not useful.
 *
 * Opening it reads and starts nothing. Only the person's own press starts work: Work on it, a
 * suggestion or a reply, each checked first against the plan (`stopIfNeedsCard`), so a person who
 * can't run Bots is told why instead of a run. Dismiss leaves the page where it is, with Restore.
 */
/** What a finding's lead reads of it, as its Inbox row's does: a finding waiting on the person. */
const FINDING = { kind: "item", state: "needs_you" } as const;

export function FindingPage({ itemId }: { itemId: string }) {
  const navigate = useNavigate();
  const read = useQuery(checkInItemQueryOptions(itemId));
  const roster = useQuery(agentListQueryOptions());
  const listed = useListedBot();
  // The person's day, from the list Inbox already read: what "today" means beside the time.
  const day = useQuery(inboxCountQueryOptions()).data?.day;
  const item = read.data;
  /*
   * The task Work on it made of it, where the item doesn't name one (`task`: a server from before
   * names none): the person's own task list, by the task's link to its finding, as its subthread
   * finds it (`useFindingTask`). Seen in real use: the finding said "This is done." while the
   * Bot worked on it in a subthread the page never led to.
   */
  const unnamed = item?.status === "started" && !item.task;
  const fromList = useQuery({
    ...taskListQueryOptions(),
    enabled: unnamed,
    select: (tasks) =>
      tasks.find(
        (task) =>
          task.suggestionId === itemId &&
          task.origin === "check_in" &&
          task.channelId !== null,
      ) ?? null,
  });
  const link: NonNullable<CheckInItem["task"]> | null =
    item?.task ??
    (fromList.data?.channelId
      ? { id: fromList.data.id, conversationId: fromList.data.channelId }
      : null);
  const title = useRef<HTMLHeadingElement>(null);
  // Opened, for the Bot's Findings list: the first time this page shows it.
  useMarkOpened(item);

  useEffect(() => {
    const before = document.title;
    document.title = inboxTitle(item?.title ?? "Finding");
    return () => {
      document.title = before;
    };
  }, [item?.title]);

  const open = (conversation: ItemConversation, words?: string) => {
    if (!conversation.started && words)
      stashFirstMessage(conversation.id, words);
    void navigate({
      to: "/channel/$channelId",
      params: { channelId: conversation.id },
      replace: true,
    });
  };
  const work = useMutation(
    resolveSuggestionMutationOptions(queryClient, {
      openConversation: (conversation) =>
        open(conversation, conversation.message),
    }),
  );
  const reply = useMutation(replyToItemMutationOptions(queryClient));
  const restore = useMutation(restoreFindingMutationOptions(queryClient));
  // Restore finding needs the server's Inbox: an older one keeps a dismissed finding hidden.
  const offers = useQuery(inboxOffersQueryOptions()).data;
  const give = useItemFeedback();
  const sending = useRef(false);
  // The proactive check that found it, from the person's list of them, for Stop checking.
  const checks = useQuery({
    ...proactiveSettingsQueryOptions(),
    enabled: Boolean(item?.checkInId),
  });
  const checkIn = checks.data?.find((one) => one.id === item?.checkInId);
  const stop = useMutation(changeProactiveSettingMutationOptions(queryClient));

  if (read.error)
    return (
      <Frame>
        <p className="inbox-note" role="alert">
          {failureSaid(read.error)}
        </p>
      </Frame>
    );
  // Nothing is named until the rule's answer and the Bot list are in, so no name shows for a moment
  // before another replaces it: not the coordinator's stored name before "Checks across Bots" (its
  // state is read after the page's first content), not "Your Bot" before the Bot's own. A read that
  // fails counts as in.
  if (!item || !listed.ready || roster.isPending) return <Frame />;
  // Started where it became no task: its conversation is the work itself, so it opens there.
  if (item.status === "started" && !link && item.conversationId)
    return (
      <Navigate
        params={{ channelId: item.conversationId }}
        replace
        to="/channel/$channelId"
      />
    );

  const botId = item.replyBotId ?? item.botId;
  const named = roster.data?.find((one) => one.id === botId);
  const ownName =
    named?.name ??
    item.originBots?.find((one) => one.id === botId)?.name ??
    "Your Bot";
  // What the coordinator's Bot found is from the checks across Bots in the new design, with no Bot
  // drawn (the one rule every list reads).
  const botName = listed.from(botId, ownName);
  const fromChecks = botName !== ownName;
  const bot = fromChecks ? undefined : named;
  const seed = bot?.avatarSeed ?? null;
  const isOpen = item.status === "open";
  const busy = work.isPending || reply.isPending || sending.current;

  const send = (text: string) => {
    const words = text.trim();
    if (!words || sending.current || stopIfNeedsCard()) return;
    sending.current = true;
    reply.mutate(
      { id: item.id, reply: words },
      {
        onSuccess: (done) => {
          const opened = workConversation(done);
          if (opened) open(opened, words);
        },
        onSettled: () => {
          sending.current = false;
        },
      },
    );
  };

  const dismissed = item.status === "dismissed";
  const restoreFinding = () =>
    restore.mutate(item.id, {
      onSettled: () =>
        inBackground(
          queryClient.invalidateQueries({ queryKey: checkInItemKeys.all }),
        ),
    });

  return (
    <Frame botId={item.botId}>
      <article
        {...(seed === null ? {} : finishAttributes(seed, bot?.finish))}
        aria-labelledby="inbox-finding-title"
        className="inbox-finding"
      >
        <div className="inbox-finding-lead">
          {/* The Bot's orb in its saved finish, from the roster (neutral where the Bot isn't one the
              person has), or the mark of the checks across Bots: as its row in the Inbox leads. */}
          <InboxRowLead
            bot={{
              id: botId,
              name: botName,
              avatarSeed: seed,
              finish: bot?.finish ?? null,
            }}
            checks={fromChecks}
            entry={FINDING}
            pending={!listed.ready}
            size={28}
          />
          <span className="inbox-finding-who">
            <b>{botName}</b>
            <em>
              {[
                item.foundBy,
                rowWhen({ doneAt: null, updatedAt: item.createdAt }, day),
              ]
                .filter(Boolean)
                .join(" · ")}
            </em>
          </span>
        </div>
        <h3 id="inbox-finding-title" ref={title} tabIndex={-1}>
          {item.title}
        </h3>
        <div className="inbox-finding-body">
          <BotMarkdown>{item.detail}</BotMarkdown>
        </div>
        {/* What it was found in, then the app: a preview of what the Bot read, or the source. */}
        <FindingSource item={item} />
        {isOpen ? (
          <>
            {/*
             * Back for review because its work couldn't finish (the turn Work on it started in its own
             * conversation failed): why, Try again (Work on it once more, in that conversation), and
             * the way there. Never "done" (seen in real use).
             */}
            {item.workFailure ? (
              <div className="inbox-finding-work" data-finding-work="failed">
                <ItemWorkFailure
                  failure={item.workFailure}
                  tryAgain={{
                    pending:
                      work.isPending && work.variables.action === "start",
                    error: null,
                    run: () => work.mutate({ id: item.id, action: "start" }),
                  }}
                />
                {item.workFailure.conversationId ? (
                  <div className="inbox-finding-buttons">
                    <Link
                      className="inbox-act"
                      params={{ channelId: item.workFailure.conversationId }}
                      to="/channel/$channelId"
                    >
                      Open conversation
                    </Link>
                  </div>
                ) : null}
              </div>
            ) : null}
            <ReplyPiece
              botName={botName}
              choices={item.nextSteps}
              disabled={busy}
              kept={reply.error ? reply.variables?.reply : undefined}
              onSend={send}
            />
            <div className="inbox-finding-buttons">
              {/* Where its work couldn't finish, Try again above is Work on it: offered once. */}
              {item.workFailure ? null : (
                <button
                  className="inbox-act"
                  data-primary=""
                  disabled={busy}
                  onClick={() => {
                    if (stopIfNeedsCard()) return;
                    work.mutate({ id: item.id, action: "start" });
                  }}
                  type="button"
                >
                  {work.isPending && work.variables.action === "start"
                    ? "Starting…"
                    : "Work on it"}
                </button>
              )}
              <button
                className="inbox-act"
                disabled={busy}
                onClick={() => work.mutate({ id: item.id, action: "dismiss" })}
                type="button"
              >
                Dismiss
              </button>
              {/*
               * Stop checking turns off the proactive check that found it, for a find the person
               * wants no more of at all, as today's row offers it in its menu. The design's finding
               * has no menu, so it sits beside Dismiss, its sibling.
               */}
              {checkIn?.enabled ? (
                <button
                  className="inbox-act"
                  data-finding-act="stop-checking"
                  disabled={busy || stop.isPending}
                  onClick={() =>
                    stop.mutate({
                      setting: checkIn,
                      change: { kind: "toggle" },
                    })
                  }
                  type="button"
                >
                  {checkIn.subject
                    ? `Stop checking ${checkIn.subject}`
                    : "Stop this proactive check"}
                </button>
              ) : null}
            </div>
            {/* biome-ignore lint/a11y/useSemanticElements: a named pair of answer buttons, not a form's fieldset. */}
            <div
              aria-label="Was this useful?"
              className="inbox-finding-feedback"
              role="group"
            >
              <ItemFeedback
                give={give}
                inWords
                suggestion={{
                  id: item.id,
                  botId: item.botId,
                  feedback: item.feedback ?? null,
                }}
              />
            </div>
          </>
        ) : item.status === "started" && link ? (
          <FindingWork botName={botName} task={link} />
        ) : unnamed && fromList.isPending ? null : (
          <Ended
            dismissed={dismissed}
            item={item}
            {...(offers?.inbox ? { onRestore: restoreFinding } : {})}
            restoring={restore.isPending}
          />
        )}
        {(work.error ?? reply.error ?? restore.error ?? stop.error) ? (
          <p className="inbox-note" role="alert">
            {failureSaid(
              work.error ?? reply.error ?? restore.error ?? stop.error,
            )}
          </p>
        ) : null}
      </article>
    </Frame>
  );
}

/** A started finding whose work can't be read any more (its conversation deleted, a server from before). */
const STARTED_WORDS = "You started work on this.";

/**
 * A STARTED FINDING, AS ITS TASK STANDS: read from the task itself (getTask), kept live while it
 * works, with the way to the conversation where the work goes on. "Done" only once the task is; one
 * that couldn't finish says so, why, and Try again, the same alert its conversation shows
 * (`FindingFailure`). Never "This is done." for work still going or failed (seen in real use).
 */
function FindingWork({
  task: link,
  botName,
}: {
  task: NonNullable<CheckInItem["task"]>;
  botName: string;
}) {
  const read = useQuery(taskQueryOptions(link.id));
  const task = read.data;
  const said = task
    ? workSaid(task, botName)
    : read.isPending
      ? null
      : STARTED_WORDS;
  return (
    <div
      className="inbox-finding-work"
      data-finding-work={task?.status ?? ""}
      data-job-held={task && jobHeld(task) ? "" : undefined}
    >
      {task ? <FindingFailure task={task} /> : null}
      {said ? (
        <p className="inbox-note" role="status">
          {said}
        </p>
      ) : null}
      <div className="inbox-finding-buttons">
        <Link
          className="inbox-act"
          data-primary=""
          params={{ channelId: link.conversationId }}
          to="/channel/$channelId"
        >
          Open conversation
        </Link>
      </div>
    </div>
  );
}

/** What a started finding says of its task, or null where its alert says it all (`FindingFailure`). */
function workSaid(task: BotTask, botName: string): string | null {
  if (stoppedByYou(task)) return TASK_STOPPED;
  // Taken over by the person: theirs, never the Bot at work (`jobHeld`), though its status says working.
  if (jobHeld(task)) return `You took this over from ${botName}.`;
  switch (task.status) {
    case "failed":
      return null;
    case "working":
      return `${botName} is working on this.`;
    case "needs_input":
      return `${botName} needs your answer to go on.`;
    case "ready_for_review":
      return `${botName} has answered. Check it in the conversation.`;
    case "resolved":
      return `${TASK_DONE_LABEL}.`;
    case "stopped":
      return `${taskStateLabel(task) ?? TASK_STOPPED_LABEL}. ${task.failure ? failureSentence(task.failure) : TASK_STOPPED_SHORT}`;
    default:
      return STARTED_WORDS;
  }
}

function Ended({
  item,
  dismissed,
  onRestore,
  restoring,
}: {
  item: CheckInItem;
  dismissed: boolean;
  onRestore?: () => void;
  restoring: boolean;
}) {
  return (
    <div className="inbox-finding-buttons">
      <p className="inbox-note" role="status">
        {dismissed
          ? "You dismissed this."
          : item.status === "superseded"
            ? "Its Bot cleared this. It no longer needs you."
            : // Started, with no task or conversation left to say how it went: never "done".
              STARTED_WORDS}
      </p>
      {dismissed && onRestore ? (
        <button
          className="inbox-act"
          disabled={restoring}
          onClick={onRestore}
          type="button"
        >
          Restore finding
        </button>
      ) : null}
    </div>
  );
}

/**
 * The page round a finding: Back to Inbox, the page's title, the sheet, and (once its Bot is known)
 * a way to that Bot's proactive checks, as the design's gear: where to change what it looks for.
 */
function Frame({
  children,
  botId,
}: {
  children?: ReactNode;
  botId?: string | undefined;
}) {
  // Back as every page's Back goes: through the history when Inbox is the page before, so it comes
  // back as it was left (its tab, its place); to Inbox otherwise.
  const backTo = useBackTo({ to: "/inbox" });
  const listed = useListedBot();
  // A region of the frame's one main landmark (redesign-shell/frame.tsx), never a main of its own.
  return (
    <section
      aria-labelledby="inbox-title"
      className="inbox-page"
      data-finding=""
      data-inbox-page=""
    >
      <div className="inbox-bar">
        <Link
          aria-label="Back to Inbox"
          className="inbox-glyph"
          data-page-back=""
          onClick={backTo}
          to="/inbox"
        >
          <IconArrowLeft aria-hidden="true" />
        </Link>
        {/* Search at the bar's end, as the design's finding page has it (inbox.css). */}
        <HeadSearchButton />
      </div>
      <header className="inbox-heading">
        <h1 id="inbox-title" tabIndex={-1}>
          Finding
        </h1>
        {/* The gear at the heading's end, as the design's finding page has it. */}
        <span className="inbox-heading-space" />
        {botId && !listed.shows(botId) ? (
          // The coordinator's Bot is no Bot a person opens in the new design: its checks are set in
          // Settings > Notifications > Checks across Bots.
          <Link
            aria-label="Proactive checks"
            className="inbox-glyph"
            to="/settings/notifications/checks"
          >
            <IconSettings aria-hidden="true" />
          </Link>
        ) : botId ? (
          <Link
            aria-label="Proactive checks"
            className="inbox-glyph"
            params={{ agentId: botId }}
            to="/bots/$agentId/proactivity"
          >
            <IconSettings aria-hidden="true" />
          </Link>
        ) : null}
      </header>
      <div className="inbox-body">{children}</div>
    </section>
  );
}
