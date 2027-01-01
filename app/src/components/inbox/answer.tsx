import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  ApprovalDetails,
  QuestionAnswers,
  RequestAnswers,
  useWaitingById,
} from "@/components/approvals/waiting";
import { IconArrowUpRight, IconCopy } from "@/components/icons";
import { ReconnectAction } from "@/components/inbox/reconnect-action";
import { copyText } from "@/components/settings/linked-accounts";
import { originWords } from "@/components/suggestions/origin-bots";
import { PausedRunAnswer } from "@/components/tasks-list/paused-run-answer";
import { PlaceLink } from "@/components/tasks-list/place-link";
import type { TaskListEntry, TaskListResult } from "@/lib/api/generated/model";
import { inBackground } from "@/lib/in-background";
import { copyWords, resultToCopy } from "@/lib/inbox/model";
import { ASK_WORDS } from "@/lib/inbox/words";
import { failureSaid } from "@/lib/load-failure";
import { stopIfNeedsCard } from "@/lib/plan/queries";
import { sourceSite } from "@/lib/proactive";
import {
  resolveTaskMutationOptions,
  tryTaskAgainMutationOptions,
} from "@/lib/tasks/mutations";
import {
  type BotTask,
  canTryAgain,
  stoppedByOpenBot,
  stoppedByYou,
  taskQueryOptions,
} from "@/lib/tasks/queries";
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
 * - A task: what its Bot says, then Mark done and Keep open; or, stopped short, Continue or Try again
 *   as the task itself says it can carry on (`carryOn`), and Mark done.
 *
 * Its first words take focus when the keyboard opened it (`.inbox-answer-focus`), so the next key
 * reads them, not Allow. The row's title opens where it is worked on, so there is no Open here.
 */
export function InboxAnswer({ entry }: { entry: TaskListEntry }) {
  const paused = entry.state === "needs_you" ? pausedEntry(entry) : null;
  const body = paused ? (
    <PausedBody entry={paused} />
  ) : entry.kind === "approval" || entry.kind === "question" ? (
    <WaitBody entry={entry} />
  ) : (
    <TaskBody entry={entry} />
  );
  return (
    <>
      {body}
      <EntryFacts entry={entry} />
    </>
  );
}

/**
 * What else the old Tasks list said of an entry on its line, kept where the design has room for it, in
 * what opens under the row: what it asks where the row's button doesn't say it (a Decision, an Action,
 * For information, Give input), the app it came from, the Bots it came from where another Bot raised
 * it, and "Open {site}" to the page it was read from, in a new tab.
 */
function EntryFacts({ entry }: { entry: TaskListEntry }) {
  const ask =
    entry.state === "needs_you" && !SAID_BY_THE_BUTTON.has(entry.ask)
      ? ASK_WORDS[entry.ask]
      : undefined;
  const from = entry.bots.filter((bot) => bot.role === "origin");
  const site = webPage(entry.link);
  const facts = [
    ask,
    entry.sourceApp ?? undefined,
    from.length > 0 ? originWords(from) : undefined,
  ].filter((one): one is string => Boolean(one));
  if (facts.length === 0 && !site) return null;
  return (
    <p className="inbox-answer-facts" data-slot="entry-facts">
      {facts.map((one) => (
        <span key={one}>{one}</span>
      ))}
      {site ? (
        <a href={site.href} rel="noreferrer" target="_blank">
          {site.name ? `Open ${site.name}` : "Open"}
          <IconArrowUpRight aria-hidden="true" className="inbox-facts-mark" />
          <span className="sr-only">(opens in a new tab)</span>
        </a>
      ) : null}
    </p>
  );
}

/** Asks the row's own button already says (Review, Try again as Couldn't finish, Approve as Review, Answer). */
const SAID_BY_THE_BUTTON = new Set([
  "review",
  "retry",
  "approval",
  "question",
  "working",
  "waiting",
]);

/** The link as a web page and its site's name ("gmail.com"), or null for anything else. */
function webPage(
  link: string | null | undefined,
): { href: string; name: string | null } | null {
  if (!link) return null;
  try {
    const url = new URL(link);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return { href: link, name: sourceSite(link) };
  } catch {
    return null;
  }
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

/**
 * How a task that stopped short carries on, as the design's task row offers it (Retry, said Continue
 * for a stopped task and Try again for one that couldn't finish), read from the task itself
 * (`canTryAgain`, `stoppedAt`, its status), never guessed from the row:
 *
 * - `continue`: the person stopped it; Continue runs it again from where it stopped (retryTask).
 * - `reply`: OpenBot stopped it at a limit; it carries on from a reply in its conversation.
 * - `again`: it couldn't finish and can run again: Try again (retryTask).
 * - `reconnect`: it waits on an app whose account is signed out, as the server says (`reconnect`):
 *   the app's own Reconnect, in place of Try again; the task carries on once it is connected.
 * - null: it can't run again (nothing to retry, or the server says no), or it is not stopped short.
 *
 * Until the task is read (or on a server that doesn't answer for it), a row the list says couldn't
 * finish offers Try again, as it always did.
 */
function carryOn(
  entry: TaskListEntry,
  task: BotTask | null | undefined,
): "continue" | "reply" | "again" | "reconnect" | null {
  if (entry.kind !== "task" || entry.state !== "needs_you" || entry.looksDone)
    return null;
  if (entry.reconnect) return "reconnect";
  if (!task) return entry.ask === "retry" ? "again" : null;
  if (stoppedByYou(task)) return "continue";
  if (stoppedByOpenBot(task)) return entry.conversationId ? "reply" : null;
  return canTryAgain(task) ? "again" : null;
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
  const taskId = entry.taskId ?? entry.sourceId;
  // Only a task that stopped short is read: its own state says how it carries on.
  const short = isTask && entry.state === "needs_you" && !entry.looksDone;
  const task = useQuery({ ...taskQueryOptions(taskId), enabled: short }).data;
  const next = carryOn(entry, task);
  const place = entryPlace(entry);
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
      {next === "reconnect" ? <ReconnectAction entry={entry} /> : null}
      <div className="inbox-answer-actions">
        {copy ? <CopyResult result={copy} /> : null}
        {next === "continue" || next === "again" ? (
          <button
            className="inbox-act"
            data-carry-on={next}
            disabled={busy}
            onClick={() => {
              // A run the person pays for: while Bots can't run, the dialog says why instead.
              if (stopIfNeedsCard()) return;
              retry.mutate(taskId);
            }}
            type="button"
          >
            {retry.isPending
              ? "Starting…"
              : next === "continue"
                ? "Continue"
                : "Try again"}
          </button>
        ) : null}
        {next === "reply" && place?.kind === "conversation" ? (
          // Stopped by OpenBot at a limit: a reply in its conversation carries it on.
          <PlaceLink className="inbox-act" data-carry-on="reply" place={place}>
            Continue
          </PlaceLink>
        ) : null}
        {isTask ? (
          <button
            className="inbox-act"
            disabled={busy}
            onClick={() => resolve.mutate({ id: taskId, done: true })}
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
            onClick={() => keep.mutate(taskId)}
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
