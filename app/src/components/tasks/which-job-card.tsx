import type {
  WhichJobCandidate,
  WhichJobResult,
} from "@openbot/shared/orchestration";
import { useMutation, useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useId } from "react";
import {
  IconCornerDownRight,
  IconInfoCircle,
  IconMessageOff,
  IconPlayerStop,
  IconRoute,
} from "@/components/icons";
import { HandOff } from "@/components/tasks/hand-row";
import { useCancelWhichJob } from "@/components/tasks/which-job-cancel";
import { Button } from "@/components/ui/button";
import { answerLine } from "@/lib/channels/unsent";
import { useConversationId } from "@/lib/copilot/conversation";
import { useRedesign } from "@/lib/deployment/queries";
import { failureSaid } from "@/lib/load-failure";
import { useWorkDock } from "@/lib/requests/drawn-once";
import {
  answerRequestMutationOptions,
  conflictOf,
} from "@/lib/requests/mutations";
import type { BotRequest } from "@/lib/requests/queries";
import {
  cancelledHere,
  choiceLabel,
  offerWhichJob,
  type WhichJobStanding,
  whichJobRequestQueryOptions,
  whichJobStanding,
  withdrawnSaid,
} from "@/lib/requests/which-job";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/*
 * "WHICH TASK?" IN THE CONVERSATION: THE CARD OF `ask_which_job`.
 *
 * The person's words fitted more than one of the conversation's tasks, or named a task other than the
 * one they were replying to, and nothing was sent to any of them. The card says so as the Bot asked
 * it: the question, the person's own words, kept and quoted, and the tasks they could mean, each the
 * task's own row (its Bots, its title, where it stands, a way into its thread). It ends as what came of
 * it, read from the request the server raised for it, so a reload draws the same:
 *
 * - open: where the decision dock is in charge, the choice is made there, once (`drawn-once.ts`), and
 *   the card brings it forward (Choose a task); with the dock off, the card offers the choices
 *   and Cancel itself;
 * - answered: "Sent to <task>" or "Stopped <task>", with that task's row;
 * - moved on: the person wrote something else instead, and the words weren't sent;
 * - cancelled: put down with Cancel; in the tab that pressed it, the words are back in the box.
 */

type Props = { result: WhichJobResult };

/** The line that says what came of it: an icon, then the words. */
function Outcome({
  icon,
  children,
  tone = "muted",
}: {
  icon: ReactNode;
  children: ReactNode;
  tone?: "muted" | "done";
}) {
  return (
    <p
      className={cn(
        "m-0 flex items-start gap-1.5 text-13 leading-[1.4] tracking-[-0.01em] [&>svg]:mt-px [&>svg]:size-4 [&>svg]:shrink-0",
        tone === "done"
          ? "font-[520] text-foreground"
          : "font-[450] text-muted-foreground",
      )}
      data-slot="which-job-outcome"
      role="status"
    >
      {icon}
      <span className="min-w-0">{children}</span>
    </p>
  );
}

/** The tasks it could mean, each as its own row: a way into its thread, and where it stands. */
function Candidates({
  candidates,
  only,
}: {
  candidates: readonly WhichJobCandidate[];
  only?: string | null;
}) {
  const shown =
    only === undefined
      ? candidates
      : candidates.filter((candidate) => candidate.label === only);
  if (shown.length === 0) return null;
  return (
    <ul
      aria-label="Tasks"
      className="m-0 grid list-none grid-cols-[minmax(0,1fr)] gap-0.5 p-0"
      data-slot="which-job-tasks"
    >
      {shown.map((candidate) => (
        <li className="min-w-0" key={candidate.taskId}>
          <HandOff
            channelId={candidate.channelId}
            taskId={candidate.taskId}
            title={candidate.title}
          />
        </li>
      ))}
    </ul>
  );
}

/** Where the dock is off: the choices, answered here by the request's id and version, and Cancel. */
function Choices({
  request,
  result,
  conversationId,
}: {
  request: BotRequest;
  result: WhichJobResult;
  conversationId: string;
}) {
  const answer = useMutation(answerRequestMutationOptions(queryClient));
  const cancel = useCancelWhichJob(conversationId);
  const busy = answer.isPending || cancel.isPending;
  const conflict = conflictOf(answer.error);
  const failed = answer.error ?? cancel.error;
  const labels = request.options ?? result.candidates.map((one) => one.label);
  return (
    <>
      <fieldset
        aria-label={result.question}
        className="m-0 flex min-w-0 flex-wrap items-center gap-1.5 border-0 p-0"
        data-slot="which-job-choices"
      >
        {labels.map((label) => (
          <Button
            aria-busy={
              (answer.isPending &&
                answer.variables?.answer.response === label) ||
              undefined
            }
            className="h-auto min-h-8.5 max-w-full whitespace-normal px-3 py-1.5 text-start"
            disabled={busy}
            key={label}
            onClick={() =>
              answer.mutate({ request, answer: { response: label } })
            }
            variant="choice"
          >
            {result.action === "stop" ? (
              <IconPlayerStop aria-hidden data-icon="inline-start" />
            ) : null}
            {choiceLabel(result.action, label)}
          </Button>
        ))}
        <Button
          aria-busy={cancel.isPending || undefined}
          className="h-auto min-h-8.5 px-3 py-1.5"
          disabled={busy}
          onClick={() => cancel.mutate({ request, words: result.words })}
          variant="ghost"
        >
          Cancel
        </Button>
      </fieldset>
      {conflict ? (
        <p className="m-0 text-13 text-muted-foreground" role="alert">
          This question changed. Look at it again.
        </p>
      ) : failed && !conflict ? (
        <p className="m-0 text-13 text-destructive" role="alert">
          {failureSaid(answerLine(failed))}
        </p>
      ) : null}
    </>
  );
}

function Body({
  standing,
  result,
  conversationId,
}: {
  standing: WhichJobStanding;
  result: WhichJobResult;
  conversationId: string | undefined;
}) {
  const dock = useWorkDock();
  const redesign = useRedesign();
  switch (standing.state) {
    case "reading":
    case "unknown":
      return <Candidates candidates={result.candidates} />;
    case "open":
      // The dock in charge: the choice is made there, once; here, the tasks and the way to it.
      if (dock || !conversationId)
        return (
          <>
            <Candidates candidates={result.candidates} />
            {dock ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  className="h-auto min-h-8.5 px-3 py-1.5"
                  onClick={() => dock.review(standing.request.id)}
                  variant="bot"
                >
                  Choose a task
                </Button>
                <span className="text-12.5 text-soft leading-[1.35]">
                  Nothing changes until you choose.
                </span>
              </div>
            ) : null}
          </>
        );
      return (
        <>
          {redesign ? <Candidates candidates={result.candidates} /> : null}
          <Choices
            conversationId={conversationId}
            request={standing.request}
            result={result}
          />
        </>
      );
    case "answered":
      return (
        <>
          <Outcome
            icon={
              result.action === "stop" ? (
                <IconPlayerStop aria-hidden />
              ) : (
                <IconCornerDownRight aria-hidden />
              )
            }
            tone="done"
          >
            {standing.label
              ? result.action === "stop"
                ? `Stopped ${standing.label}`
                : `Sent to ${standing.label}`
              : result.action === "stop"
                ? "Stopped the task you chose"
                : "Sent to the task you chose"}
          </Outcome>
          <Candidates candidates={result.candidates} only={standing.label} />
        </>
      );
    case "moved_on":
      return (
        <Outcome icon={<IconMessageOff aria-hidden />}>
          You moved on. Your words weren't sent.
        </Outcome>
      );
    case "dismissed":
      return (
        <Outcome icon={<IconMessageOff aria-hidden />}>
          {cancelledHere(result.questionId)
            ? "Cancelled. Your words are back in the box."
            : "Cancelled. Your words weren't sent."}
        </Outcome>
      );
    case "expired":
      return (
        <Outcome icon={<IconInfoCircle aria-hidden />}>
          No answer in time. Your words weren't sent.
        </Outcome>
      );
    case "withdrawn":
      return (
        <Outcome icon={<IconInfoCircle aria-hidden />}>
          {withdrawnSaid(standing.reason)}. Your words weren't sent.
        </Outcome>
      );
  }
}

export function WhichJobCard({ result }: Props) {
  const conversationId = useConversationId() ?? undefined;
  const titleId = useId();
  const read = useQuery({
    ...whichJobRequestQueryOptions(conversationId ?? "", result.questionId),
    enabled: Boolean(conversationId),
  });
  const standing = whichJobStanding(
    conversationId ? (read.error ? null : read.data) : null,
  );
  /*
   * While it is drawn, the dock knows the words and what choosing does (`useWhichJob`), so its copy of
   * the question quotes them and offers Cancel.
   */
  const offered = JSON.stringify(result);
  useEffect(
    () => offerWhichJob(JSON.parse(offered) as WhichJobResult),
    [offered],
  );
  const closed =
    standing.state !== "open" &&
    standing.state !== "reading" &&
    standing.state !== "unknown";

  return (
    <section
      aria-labelledby={titleId}
      className="mt-1.5 grid w-full min-w-0 grid-cols-[minmax(0,1fr)] gap-2.5 rounded-lg bg-card px-3.5 pt-3 pb-3"
      data-action={result.action}
      data-slot="which-job"
      data-state={standing.state}
    >
      <div className="flex min-w-0 items-center gap-1.5 font-[500] text-12.5 text-soft leading-[1.3] tracking-[-0.005em] [&>svg]:size-3.5 [&>svg]:shrink-0">
        <IconRoute aria-hidden />
        <span className="truncate">
          {result.reason === "reply_target"
            ? "You were replying to another task"
            : result.action === "stop"
              ? "Which task to stop"
              : "Which task this is for"}
        </span>
      </div>
      <h3
        className="m-0 font-[555] text-14.5 text-foreground leading-[1.35] tracking-[-0.012em] [overflow-wrap:anywhere]"
        id={titleId}
      >
        {result.question}
      </h3>
      {result.words ? (
        <figure className="m-0 min-w-0">
          <figcaption className="sr-only">Your words</figcaption>
          <blockquote
            className={cn(
              "m-0 whitespace-pre-wrap border-bot border-s-2 ps-2.5 text-13.5 leading-[1.45] [overflow-wrap:anywhere]",
              closed
                ? "line-clamp-2 text-soft"
                : "line-clamp-4 text-muted-foreground",
            )}
            dir="auto"
          >
            {result.words}
          </blockquote>
        </figure>
      ) : null}
      <Body
        conversationId={conversationId}
        result={result}
        standing={standing}
      />
    </section>
  );
}
