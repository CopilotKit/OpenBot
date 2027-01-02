import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  type KeyboardEvent,
  type MouseEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  ApprovalDetails,
  RequestAnswers,
  useWaitingById,
} from "@/components/approvals/waiting";
import {
  IconArrowUp,
  IconChecklist,
  IconChevronRight,
  IconCircleCheck,
  IconInbox,
  IconLoader2,
  IconMessage,
  IconPlayerPause,
  IconRadar,
  IconRefresh,
  IconShieldCheck,
} from "@/components/icons";
import { WorkButton } from "@/components/licence/work-button";
import { useSidePanel } from "@/components/redesign-shell/side-panel/side-panel";
import { PausedRunAnswer } from "@/components/tasks-list/paused-run-answer";
import { HELD_BY_YOU_ICON } from "@/components/tasks/stop-icons";
import { PlaceLink } from "@/components/tasks-list/place-link";
import { Button } from "@/components/ui/button";
import type { TaskListEntry } from "@/lib/api/generated/model";
import { answerPersonQuestionMutationOptions } from "@/lib/approvals";
import { answerLine } from "@/lib/channels/unsent";
import { useItemConversations } from "@/lib/deployment/queries";
import { inBackground } from "@/lib/in-background";
import { isPlainClick } from "@/lib/link-clicks";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { stopIfNeedsCard } from "@/lib/plan/queries";
import {
  botTaskGroups,
  type RowAnswer,
  rowAnswer,
  rowIcon,
  rowStatus,
  stacked,
} from "@/lib/planning/bot-tasks";
import {
  setDoneOpen,
  takePlanRow,
  usePlanRowAsked,
  usePlanTab,
} from "@/lib/planning/plan-tab";
import { relativeTime } from "@/lib/relative-time";
import {
  resolveTaskMutationOptions,
  stopTaskMutationOptions,
  tryTaskAgainMutationOptions,
} from "@/lib/tasks/mutations";
import {
  answerPausedRunMutationOptions,
  keepTaskOpenMutationOptions,
} from "@/lib/tasks-list/mutations";
import { pausedEntry } from "@/lib/tasks-list/paused-run";
import { entryPlace } from "@/lib/tasks-list/place";
import { tasksListKeys, tasksListQueryOptions } from "@/lib/tasks-list/queries";
import { queryClient } from "@/query-client";
import { GiveTaskRow } from "./plan-head";
import { AfterList, PlanEmpty, PlanLine, RowWords } from "./rows";

/*
 * A BOT'S TASKS TAB: what the Bot holds on the person's Tasks list, in three parts.
 *
 * - For review: what waits on the person, with its one answer on the row: Mark done and Keep open for
 *   a task its Bot says looks finished, Try again for one that couldn't finish, Review for an approval
 *   (what it would do and its answers open under the row), Answer for a question (a box to answer in
 *   opens under the row) or a run paused at its limit (Keep going and Stop here). A card asked in a
 *   conversation opens there, where it is answered.
 * - In progress: what the Bot is working on, with Stop.
 * - Done: folded, its fold remembered per Bot, with Reopen.
 *
 * Then the Inbox, where everything from every Bot is.
 *
 * Every answer is the write it is everywhere else (the Tasks list's), and the list reads itself again
 * once it lands. An answer is said aloud (a polite live region) rather than in a toast, so the next
 * row isn't covered.
 */

/** Read the list again once an answer to one of its entries lands. */
const settleList = () =>
  inBackground(queryClient.invalidateQueries({ queryKey: tasksListKeys.all }));

/**
 * Where Inbox goes: everything waiting on the person, from every Bot.
 * The new design's Inbox, where the rail's Inbox goes too.
 */
const INBOX = "/inbox" as const;

export function TasksView({
  botId,
  botName,
  chat = null,
}: {
  botId: string;
  botName: string;
  /** The conversation the panel was opened in: Inbox's Back returns to it. */
  chat?: string | null;
}) {
  const panel = useSidePanel();
  const list = useQuery(tasksListQueryOptions());
  const { doneOpen } = usePlanTab(botId);
  const [said, setSaid] = useState("");
  const groups = botTaskGroups(list.data?.entries ?? [], botId);
  const none =
    groups.review.length + groups.progress.length + groups.done.length === 0;

  return (
    <div className="plan-tasks" data-plan-view="tasks">
      <p aria-live="polite" className="sr-only" role="status">
        {said}
      </p>
      {list.error ? (
        <p className="plan-empty" role="alert">
          {loadFailure(
            list.error,
            "Couldn't load this Bot's tasks. Try again in a moment.",
          )}
        </p>
      ) : null}
      {list.isPending || list.error ? null : none ? (
        <PlanEmpty>Give {botName} a task to follow it here.</PlanEmpty>
      ) : (
        <>
          {groups.review.length > 0 ? (
            <section aria-labelledby={`${botId}-review`}>
              <PlanLine id={`${botId}-review`} label="For review" />
              {groups.review.map((entry) => (
                <TaskRow
                  botId={botId}
                  entry={entry}
                  key={entry.id}
                  say={setSaid}
                />
              ))}
            </section>
          ) : null}
          {groups.progress.length > 0 ? (
            <section aria-labelledby={`${botId}-progress`}>
              <PlanLine id={`${botId}-progress`} label="In progress" />
              {groups.progress.map((entry) => (
                <TaskRow
                  botId={botId}
                  entry={entry}
                  key={entry.id}
                  say={setSaid}
                />
              ))}
            </section>
          ) : null}
          {groups.done.length > 0 ? (
            <details
              className="plan-past"
              onToggle={(event) =>
                setDoneOpen(
                  botId,
                  (event.currentTarget as HTMLDetailsElement).open,
                )
              }
              open={doneOpen}
            >
              <summary>
                <IconChevronRight aria-hidden className="plan-past-mark" />
                Done · {groups.done.length}
              </summary>
              {groups.done.map((entry) => (
                <TaskRow
                  botId={botId}
                  entry={entry}
                  key={entry.id}
                  say={setSaid}
                />
              ))}
            </details>
          ) : null}
        </>
      )}
      <AfterList>
        {!list.isPending && !list.error && none ? (
          <GiveTaskRow bot={{ id: botId, name: botName }} />
        ) : null}
        {/* Inbox takes the page, as the design's does; its Back returns here (`InboxOrigin`). */}
        <Link
          className="plan-row"
          id={`${botId}-inbox`}
          onClick={(event) => {
            if (isPlainClick(event)) panel.close({ focus: false });
          }}
          search={chat ? { fromChat: chat, fromBot: botId } : {}}
          to={INBOX}
        >
          <IconInbox aria-hidden className="plan-row-icon" />
          <RowWords title="Inbox" />
          <IconChevronRight aria-hidden className="plan-row-end" />
        </Link>
      </AfterList>
    </div>
  );
}

export const TASK_ICONS = {
  task: IconChecklist,
  approval: IconShieldCheck,
  question: IconMessage,
  paused: IconPlayerPause,
  failed: IconRefresh,
  working: IconLoader2,
  // Taken over by the person: the Take over glyph, still, never the spinner of a Bot at work.
  held: HELD_BY_YOU_ICON,
  done: IconCircleCheck,
  found: IconRadar,
} as const;

/** Whether an answer opens under the row rather than acting at once. */
const opens = (answer: RowAnswer) =>
  answer === "approve" || answer === "answer" || answer === "paused";

/**
 * One entry: its icon, its title over its status and when, and its answer. The title opens where the
 * entry is answered or worked on, as everywhere the Tasks list draws it.
 */
export function TaskRow({
  entry,
  say,
  botId,
}: {
  entry: TaskListEntry;
  /** Say what an answer did, aloud. */
  say: (words: string) => void;
  /** The Bot whose tab it is on: a press on it in the work panels brings it forward here. */
  botId?: string;
}) {
  const answer = rowAnswer(entry);
  const [open, setOpen] = useState(false);
  const byKeyboard = useRef(false);
  const area = useRef<HTMLElement>(null);
  const row = useRef<HTMLElement>(null);
  const asked = usePlanRowAsked(botId ?? "");

  /*
   * Asked for from the work panels: the row is scrolled to and focused, and what it waits on the
   * person for opens under it, with focus in its first field, as a keyboard press on Answer does.
   */
  useEffect(() => {
    if (!botId || asked !== entry.id || !takePlanRow(botId, entry.id)) return;
    row.current?.scrollIntoView?.({ block: "nearest" });
    if (opens(answer)) {
      byKeyboard.current = true;
      setOpen(true);
      return;
    }
    row.current
      ?.querySelector<HTMLElement>("a, button:not(:disabled)")
      ?.focus({ preventScroll: true });
  }, [asked, botId, entry.id, answer]);
  const areaId = useId();
  const itemPages = useItemConversations();
  const place = entryPlace(entry, { itemPages });
  const kind = rowIcon(entry);
  const Glyph = TASK_ICONS[kind];
  const when = relativeTime(entry.doneAt ?? entry.updatedAt);
  const status = rowStatus(entry);
  const isStacked = stacked(answer);
  // A task to read says what it found; one that couldn't finish, that the work done so far is kept.
  const next = isStacked
    ? (entry.looksDone?.note ?? entry.detail ?? null)
    : null;

  // Opened with the keyboard, focus moves into what opened, once its first field or button is drawn
  // (what is waiting may still be loading); with a pointer it is only scrolled to.
  useEffect(() => {
    const opened = area.current;
    if (!open || !opened) return;
    opened.scrollIntoView?.({ block: "nearest" });
    if (!byKeyboard.current) return;
    const focusFirst = () => {
      const first = opened.querySelector<HTMLElement>(
        "textarea, button:not(:disabled)",
      );
      if (!first) return false;
      first.focus({ preventScroll: true });
      return true;
    };
    if (focusFirst()) return;
    const drawn = new MutationObserver(() => {
      if (focusFirst()) drawn.disconnect();
    });
    drawn.observe(opened, { childList: true, subtree: true });
    return () => drawn.disconnect();
  }, [open]);

  const toggle = (event: MouseEvent<HTMLButtonElement>) => {
    byKeyboard.current = event.detail === 0;
    setOpen((shown) => !shown);
  };

  const words = (
    <>
      <Glyph
        aria-hidden
        className={
          kind === "working" ? "plan-row-icon animate-spin" : "plan-row-icon"
        }
      />
      <RowWords meta={`${status} · ${when}`} title={entry.title} />
      {isStacked || !answer ? (
        <IconChevronRight aria-hidden className="plan-row-end" />
      ) : null}
    </>
  );

  return (
    <article
      className="plan-task"
      data-entry={entry.id}
      data-short={isStacked ? undefined : ""}
      data-task-state={entry.state}
      data-job-held={kind === "held" ? "" : undefined}
      ref={row}
    >
      {place && place.kind !== "answer" ? (
        <PlaceLink
          className="plan-row"
          id={`plan-entry-${entry.id}`}
          place={place}
        >
          {words}
        </PlaceLink>
      ) : (
        <div className="plan-row" id={`plan-entry-${entry.id}`}>
          {words}
        </div>
      )}
      {next ? <p className="plan-next">{next}</p> : null}
      {answer ? (
        <div className="plan-task-actions">
          <RowAnswers
            answer={answer}
            areaId={areaId}
            entry={entry}
            open={open}
            say={say}
            toggle={toggle}
          />
        </div>
      ) : null}
      {open && opens(answer) ? (
        <section
          aria-label={`${status} · ${entry.title}`}
          className="plan-task-answer"
          id={areaId}
          ref={area}
        >
          <AnswerArea
            answer={answer}
            entry={entry}
            onDone={(words) => {
              setOpen(false);
              say(words);
              settleList();
            }}
          />
        </section>
      ) : null}
    </article>
  );
}

/** The row's answer buttons, by what it asks. */
function RowAnswers({
  answer,
  entry,
  open,
  areaId,
  toggle,
  say,
}: {
  answer: NonNullable<RowAnswer>;
  entry: TaskListEntry;
  open: boolean;
  areaId: string;
  toggle: (event: MouseEvent<HTMLButtonElement>) => void;
  say: (words: string) => void;
}) {
  const resolve = useMutation({
    ...resolveTaskMutationOptions(queryClient),
    onSettled: settleList,
  });
  const keep = useMutation({
    ...keepTaskOpenMutationOptions(queryClient),
    onSettled: settleList,
  });
  const retry = useMutation({
    ...tryTaskAgainMutationOptions(queryClient),
    onSettled: settleList,
  });
  const stop = useMutation({
    ...stopTaskMutationOptions(queryClient),
    onSettled: settleList,
  });
  const busy =
    resolve.isPending || keep.isPending || retry.isPending || stop.isPending;
  const error = resolve.error ?? keep.error ?? retry.error ?? stop.error;
  const taskId = entry.taskId ?? entry.sourceId;
  const act = (label: string, onClick: () => void, pending?: string) => (
    <Button
      aria-label={`${label}: ${entry.title}`}
      className="plan-act"
      disabled={busy}
      onClick={onClick}
      size="sm"
      variant="ghost"
    >
      {pending ?? label}
    </Button>
  );
  const failed = error ? (
    <span className="plan-act-error" role="alert">
      {failureSaid(error)}
    </span>
  ) : null;

  switch (answer) {
    case "review-done":
      return (
        <>
          {act(
            "Mark done",
            () =>
              resolve.mutate(
                { id: taskId, done: true },
                { onSuccess: () => say(`${entry.title} marked done.`) },
              ),
            resolve.isPending ? "Marking…" : undefined,
          )}
          {act("Keep open", () =>
            keep.mutate(taskId, {
              onSuccess: () => say(`${entry.title} kept open.`),
            }),
          )}
          {failed}
        </>
      );
    case "retry":
      return (
        <>
          {/* It starts the Bot's work, so it is off while OpenBot is read-only and asks for a card
              once free runs are used up, as Try again does on the Tasks list. */}
          <WorkButton
            aria-label={`Try again: ${entry.title}`}
            className="plan-act"
            disabled={busy}
            onClick={() => {
              if (stopIfNeedsCard()) return;
              retry.mutate(taskId, {
                onSuccess: () => say(`${entry.title} started again.`),
              });
            }}
            size="sm"
            variant="ghost"
          >
            {retry.isPending ? "Starting…" : "Try again"}
          </WorkButton>
          {act("Mark done", () =>
            resolve.mutate(
              { id: taskId, done: true },
              { onSuccess: () => say(`${entry.title} marked done.`) },
            ),
          )}
          {failed}
        </>
      );
    case "stop":
      return (
        <>
          {act(
            "Stop",
            () =>
              stop.mutate(taskId, {
                onSuccess: () => say(`${entry.title} stopped.`),
              }),
            stop.isPending ? "Stopping…" : undefined,
          )}
          {failed}
        </>
      );
    case "reopen":
      return (
        <>
          {act("Reopen", () =>
            resolve.mutate(
              { id: taskId, done: false },
              { onSuccess: () => say(`${entry.title} reopened.`) },
            ),
          )}
          {failed}
        </>
      );
    case "open-review":
    case "open-answer": {
      const place = entryPlace(entry);
      if (!place || place.kind === "answer") return null;
      const label = answer === "open-review" ? "Review" : "Answer";
      return (
        <Button
          aria-label={`${label}: ${entry.title}`}
          className="plan-act"
          render={<PlaceLink place={place} />}
          size="sm"
          variant="ghost"
        >
          {label}
        </Button>
      );
    }
    default: {
      const label = answer === "approve" ? "Review" : "Answer";
      return (
        <Button
          aria-controls={open ? areaId : undefined}
          aria-expanded={open}
          aria-label={`${open ? "Close" : label}: ${entry.title}`}
          className="plan-act"
          onClick={toggle}
          size="sm"
          variant="ghost"
        >
          {open ? "Close" : label}
        </Button>
      );
    }
  }
}

/** What opens under a row: an approval's details and answers, a box to answer in, a paused run's choice. */
function AnswerArea({
  answer,
  entry,
  onDone,
}: {
  answer: RowAnswer;
  entry: TaskListEntry;
  onDone: (words: string) => void;
}) {
  const waiting = useWaitingById();
  const paused = pausedEntry(entry);
  const answering = useMutation(answerPausedRunMutationOptions(queryClient));
  if (answer === "paused" && paused)
    return <PausedRunAnswer answering={answering} entry={paused} />;
  if (waiting.loading) return null;
  if (waiting.failure)
    return (
      <p className="plan-reason" role="alert">
        {failureSaid(waiting.failure.error)}
      </p>
    );
  if (answer === "approve") {
    const request = waiting.request(entry.sourceId);
    if (!request) return <Answered />;
    return (
      <div className="plan-decision">
        <ApprovalDetails request={request} />
        <div className="plan-decision-answers">
          <RequestAnswers
            onAnswered={() => onDone(`Answered ${entry.title}.`)}
            request={request}
          />
        </div>
      </div>
    );
  }
  const question = waiting.question(entry.sourceId);
  if (!question) return <Answered />;
  return (
    <ReplyBox
      label={`Reply to ${entry.title}`}
      onSent={() => onDone(`Reply added to ${entry.title}.`)}
      questionId={question.id}
    />
  );
}

/** Answered somewhere else since the list was read: the list reads itself again and the row goes. */
function Answered() {
  useEffect(() => settleList(), []);
  return <p className="plan-reason">Already answered.</p>;
}

/**
 * The box to answer a question in, from the list. Enter sends; Shift+Enter makes a new line, and a
 * key pressed while an input method is composing never sends.
 */
function ReplyBox({
  questionId,
  label,
  onSent,
}: {
  questionId: string;
  label: string;
  onSent: () => void;
}) {
  const [text, setText] = useState("");
  const send = useMutation(answerPersonQuestionMutationOptions(queryClient));
  const ready = text.trim().length > 0 && !send.isPending;
  const submit = () => {
    if (!ready) return;
    send.mutate({ id: questionId, response: text }, { onSuccess: onSent });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      submit();
    }
  };
  return (
    <>
      <div className="plan-reply">
        <textarea
          aria-label={label}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Reply…"
          rows={2}
          value={text}
        />
        <Button
          aria-label="Send reply"
          className="plan-reply-send"
          disabled={!ready}
          onClick={submit}
          size="icon"
          variant="ghost"
        >
          <IconArrowUp aria-hidden />
        </Button>
      </div>
      {send.error ? (
        <p className="plan-reason" role="alert">
          {failureSaid(answerLine(send.error))}
        </p>
      ) : null}
    </>
  );
}
