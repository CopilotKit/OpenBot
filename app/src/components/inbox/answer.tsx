import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  ApprovalDetails,
  QuestionAnswers,
  RequestAnswers,
  useWaitingById,
} from "@/components/approvals/waiting";
import { PausedRunAnswer } from "@/components/tasks-list/paused-run-answer";
import { PlaceLink } from "@/components/tasks-list/place-link";
import type { TaskListEntry } from "@/lib/api/generated/model";
import { inBackground } from "@/lib/in-background";
import { failureSaid } from "@/lib/load-failure";
import {
  resolveTaskMutationOptions,
  tryTaskAgainMutationOptions,
} from "@/lib/tasks/mutations";
import {
  answerPausedRunMutationOptions,
  keepTaskOpenMutationOptions,
} from "@/lib/tasks-list/mutations";
import { pausedEntry } from "@/lib/tasks-list/paused-run";
import { entryPlace } from "@/lib/tasks-list/place";
import { tasksListKeys } from "@/lib/tasks-list/queries";
import { queryClient } from "@/query-client";

const settle = () =>
  inBackground(queryClient.invalidateQueries({ queryKey: tasksListKeys.all }));

/**
 * WHAT OPENS UNDER A ROW, by what it is: the same answers every other screen gives it, so Inbox is
 * one more place to answer, never a different way.
 *
 * - An approval: what it would do and where, whole, then Deny and Allow (and the standing answers).
 *   Nobody allows what they were not shown.
 * - A run paused at its limit: its own card, Keep going or Stop here.
 * - A question: what it asks, and Answer.
 * - A task: what its Bot says, then Mark done and Keep open, or Try again.
 *
 * Its heading takes focus when the keyboard opened it, so the next key reads it, not Allow.
 */
export function InboxAnswer({ entry }: { entry: TaskListEntry }) {
  const paused = entry.state === "needs_you" ? pausedEntry(entry) : null;
  if (paused) return <PausedBody entry={paused} />;
  if (entry.kind === "approval" || entry.kind === "question")
    return <WaitBody entry={entry} />;
  return <TaskBody entry={entry} />;
}

function Heading({ children }: { children: string }) {
  return (
    <h3 className="inbox-answer-heading" tabIndex={-1}>
      {children}
    </h3>
  );
}

function PausedBody({
  entry,
}: {
  entry: NonNullable<ReturnType<typeof pausedEntry>>;
}) {
  const answering = useMutation({
    ...answerPausedRunMutationOptions(queryClient),
    onSettled: settle,
  });
  return (
    <>
      <Heading>{entry.title}</Heading>
      <PausedRunAnswer answering={answering} entry={entry} />
    </>
  );
}

function WaitBody({ entry }: { entry: TaskListEntry }) {
  const waiting = useWaitingById();
  const request =
    entry.kind === "approval" ? waiting.request(entry.sourceId) : undefined;
  const question =
    entry.kind === "question" ? waiting.question(entry.sourceId) : undefined;
  const place = entryPlace(entry);
  return (
    <>
      <Heading>{entry.detail || entry.title}</Heading>
      {waiting.failure ? (
        <p className="inbox-answer-error" role="alert">
          {failureSaid(waiting.failure.error)}
        </p>
      ) : null}
      {request ? (
        <>
          <ApprovalDetails action={request.action} />
          <div className="inbox-answer-actions">
            <RequestAnswers onAnswered={settle} request={request} />
          </div>
        </>
      ) : null}
      {question ? (
        <>
          <p className="inbox-answer-summary">{question.question}</p>
          <div className="inbox-answer-actions">
            <QuestionAnswers
              label={`Answer · ${entry.title}`}
              onAnswered={settle}
              question={question}
              variant="outline"
            />
          </div>
        </>
      ) : null}
      {!request && !question && !waiting.loading ? (
        <div className="inbox-answer-actions">
          {place?.kind === "conversation" ? (
            <PlaceLink className="inbox-act" place={place}>
              Open the conversation
            </PlaceLink>
          ) : (
            <p className="inbox-answer-summary">
              This was answered somewhere else.
            </p>
          )}
        </div>
      ) : null}
    </>
  );
}

function TaskBody({ entry }: { entry: TaskListEntry }) {
  const navigate = useNavigate();
  const resolve = useMutation({
    ...resolveTaskMutationOptions(queryClient),
    onSettled: settle,
  });
  const keep = useMutation(keepTaskOpenMutationOptions(queryClient));
  const retry = useMutation({
    ...tryTaskAgainMutationOptions(queryClient),
    onSettled: settle,
  });
  const busy = resolve.isPending || keep.isPending || retry.isPending;
  const error = resolve.error ?? keep.error ?? retry.error;
  const place = entryPlace(entry);
  const isTask = entry.kind === "task";
  return (
    <>
      <Heading>{entry.title}</Heading>
      {entry.looksDone?.note || entry.detail ? (
        <p className="inbox-answer-summary">
          {entry.looksDone?.note || entry.detail}
        </p>
      ) : null}
      <div className="inbox-answer-actions">
        {isTask && entry.ask === "retry" ? (
          <button
            className="inbox-act"
            disabled={busy}
            onClick={() => retry.mutate(entry.sourceId)}
            type="button"
          >
            {retry.isPending ? "Starting…" : "Try again"}
          </button>
        ) : null}
        {isTask ? (
          <button
            className="inbox-act"
            data-primary=""
            disabled={busy}
            onClick={() => resolve.mutate({ id: entry.sourceId, done: true })}
            type="button"
          >
            {resolve.isPending ? "Marking…" : "Mark done"}
          </button>
        ) : null}
        {isTask && entry.looksDone ? (
          <button
            className="inbox-act"
            data-quiet=""
            disabled={busy}
            onClick={() => keep.mutate(entry.sourceId)}
            type="button"
          >
            Keep open
          </button>
        ) : null}
        {place?.kind === "conversation" ? (
          <button
            className="inbox-act"
            data-quiet=""
            onClick={() =>
              void navigate({
                to: "/channel/$channelId",
                params: { channelId: place.channelId },
              })
            }
            type="button"
          >
            Open
          </button>
        ) : null}
        {error ? (
          <span className="inbox-answer-error" role="alert">
            {failureSaid(error)}
          </span>
        ) : null}
      </div>
    </>
  );
}
