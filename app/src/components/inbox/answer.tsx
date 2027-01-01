import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import {
  ApprovalDetails,
  QuestionAnswers,
  RequestAnswers,
  useWaitingById,
} from "@/components/approvals/waiting";
import { IconCopy } from "@/components/icons";
import { ReconnectAction } from "@/components/inbox/reconnect-action";
import { copyText } from "@/components/settings/linked-accounts";
import { PausedRunAnswer } from "@/components/tasks-list/paused-run-answer";
import { PlaceLink } from "@/components/tasks-list/place-link";
import type { TaskListEntry, TaskListResult } from "@/lib/api/generated/model";
import { inBackground } from "@/lib/in-background";
import { copyWords, resultToCopy } from "@/lib/inbox/model";
import { failureSaid } from "@/lib/load-failure";
import { stopIfNeedsCard } from "@/lib/plan/queries";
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
 * Its first words take focus when the keyboard opened it (`.inbox-answer-focus`), so the next key
 * reads them, not Allow. The row's title opens where it is worked on, so there is no Open here.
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
    <h3 className="inbox-answer-heading inbox-answer-focus" tabIndex={-1}>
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

/**
 * Copy, on a finished result: its text on the clipboard, the button saying Copied once it is, and a
 * line saying so when the browser refused, so the person can select it themselves. Copying changes
 * nothing on the list: it is still for review until Mark done.
 */
function CopyResult({ result }: { result: TaskListResult }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  const what = copyWords(result);
  return (
    <>
      <button
        aria-label={what}
        className="inbox-act"
        data-copy-result=""
        onClick={async () =>
          setCopied(await copyText(result.text, navigator.clipboard))
        }
        type="button"
      >
        <IconCopy aria-hidden="true" />
        <span aria-live="polite">{copied ? "Copied" : what}</span>
      </button>
      {copied === false ? (
        <span className="inbox-answer-error" role="alert">
          Couldn't copy. Select it and copy it yourself.
        </span>
      ) : null}
    </>
  );
}

function TaskBody({ entry }: { entry: TaskListEntry }) {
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
  const isTask = entry.kind === "task";
  const summary = entry.looksDone?.note || entry.detail;
  const copy = resultToCopy(entry);
  // The row's title is right above, so what opens starts with what the Bot says (as the design's
  // review does), and that takes the keyboard's focus. With nothing said, a heading for a screen
  // reader takes it instead.
  return (
    <>
      {summary ? (
        <p className="inbox-answer-summary inbox-answer-focus" tabIndex={-1}>
          {summary}
        </p>
      ) : (
        <h3 className="sr-only inbox-answer-focus" tabIndex={-1}>
          {entry.title}
        </h3>
      )}
      {isTask && entry.reconnect ? <ReconnectAction entry={entry} /> : null}
      <div className="inbox-answer-actions">
        {copy ? <CopyResult result={copy} /> : null}
        {isTask && entry.ask === "retry" ? (
          <button
            className="inbox-act"
            disabled={busy}
            onClick={() => {
              // A run the person pays for: while Bots can't run, the dialog says why instead.
              if (stopIfNeedsCard()) return;
              retry.mutate(entry.sourceId);
            }}
            type="button"
          >
            {retry.isPending ? "Starting…" : "Try again"}
          </button>
        ) : null}
        {isTask ? (
          <button
            className="inbox-act"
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
        {error ? (
          <span className="inbox-answer-error" role="alert">
            {failureSaid(error)}
          </span>
        ) : null}
      </div>
    </>
  );
}
