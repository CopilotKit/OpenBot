import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  ApprovalDetails,
  RequestAnswers,
  useWaitingById,
} from "@/components/approvals/waiting";
import { ChannelAvatar } from "@/components/channels/avatar";
import { Composer } from "@/components/channels/composer";
import { GalleryMarkdown } from "@/components/gallery/markdown";
import { IconArrowUpRight, IconChevronRight } from "@/components/icons";
import { WorkButton } from "@/components/licence/work-button";
import { Button } from "@/components/ui/button";
import {
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { TaskListEntry } from "@/lib/api/generated/model";
import { answerPersonQuestionMutationOptions } from "@/lib/approvals";
import { answerLine } from "@/lib/channels/unsent";
import { inBackground } from "@/lib/in-background";
import { openItemDialog } from "@/lib/item-dialog";
import { failureSaid } from "@/lib/load-failure";
import { relativeTime } from "@/lib/relative-time";
import { tasksListKeys } from "@/lib/tasks-list/queries";
import { queryClient } from "@/query-client";

/**
 * SOMETHING A BOT IS STOPPED ON, IN THE SAME PANEL AS WHAT IT FOUND (Guido, 2026-12-21): every row in
 * the Needs you sheet opens beside it, so the list reads as one pattern. A question shows what the
 * Bot asked and why, its suggested answers, and a box to answer in; an approval shows what it would
 * do, with Allow and Deny; a hand-off that ran out of tries says so and opens its Bot's Activity.
 * Each has its conversation a click away. The answer goes to the run that is waiting, the same way
 * the conversation's own card sends it: nothing new is started.
 */
export function WaitPanelContent({ entry }: { entry: TaskListEntry }) {
  const waiting = useWaitingById();
  const close = () => openItemDialog(null);
  const done = () => {
    close();
    inBackground(
      queryClient.invalidateQueries({ queryKey: tasksListKeys.all }),
    );
  };
  const bot = entry.bots.find((one) => one.role === "origin") ?? entry.bots[0];
  const name = bot?.name ?? "Your Bot";
  const question =
    entry.kind === "question" ? waiting.question(entry.sourceId) : undefined;
  const request =
    entry.kind === "approval" ? waiting.request(entry.sourceId) : undefined;
  // Answered somewhere else while it was open.
  const gone =
    entry.kind !== "handoff" &&
    !waiting.loading &&
    !waiting.failure &&
    !question &&
    !request;

  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2 pr-8">
          {bot ? <ChannelAvatar participantIds={[bot.id]} size={20} /> : null}
          {/* A question is the Bot's message below: the title says who is asking, not the same words. */}
          <span className="min-w-0">
            {entry.kind === "question" ? `${name} is asking you` : entry.title}
          </span>
        </DialogTitle>
        <DialogDescription render={<div />}>
          <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-muted-foreground text-xs">
            <span>{name}</span>
            <span aria-hidden>·</span>
            <span>{relativeTime(entry.raisedAt)}</span>
            {entry.conversationId ? (
              <>
                <span aria-hidden>·</span>
                <Link
                  className="inline-flex items-center gap-0.5 hover:text-foreground"
                  onClick={close}
                  params={{ channelId: entry.conversationId }}
                  to="/channel/$channelId"
                >
                  Open conversation
                  <IconArrowUpRight aria-hidden className="size-3" />
                </Link>
              </>
            ) : null}
          </p>
        </DialogDescription>
      </DialogHeader>
      <DialogBody className="mt-4 overflow-y-auto">
        <div className="flex flex-col gap-4">
          {waiting.failure ? (
            <p className="text-destructive text-sm" role="alert">
              {failureSaid(waiting.failure.error)}
            </p>
          ) : null}
          {gone ? (
            <p className="text-muted-foreground text-sm" role="status">
              This has been answered. It no longer needs you.
            </p>
          ) : null}
          {question ? (
            <QuestionBody
              name={name}
              botId={bot?.id}
              onAnswered={done}
              question={question}
            />
          ) : null}
          {request ? (
            <>
              {entry.detail ? (
                <p className="text-sm text-muted-foreground">{entry.detail}</p>
              ) : null}
              <ApprovalDetails request={request} />
              <div className="flex flex-wrap items-center gap-1.5">
                <RequestAnswers onAnswered={done} request={request} />
              </div>
            </>
          ) : null}
          {entry.kind === "handoff" ? (
            <>
              {entry.detail ? <p className="text-sm">{entry.detail}</p> : null}
              {bot ? (
                <div>
                  <Button
                    onClick={close}
                    render={
                      <Link
                        params={{ agentId: bot.id }}
                        to="/bots/$agentId/activity"
                      />
                    }
                    size="sm"
                    variant="outline"
                  >
                    Open {name}'s Activity
                  </Button>
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      </DialogBody>
      {question ? (
        <DialogFooter className="mt-4 block">
          <QuestionBox name={name} onAnswered={done} questionId={question.id} />
        </DialogFooter>
      ) : null}
    </>
  );
}

type Question = NonNullable<
  ReturnType<ReturnType<typeof useWaitingById>["question"]>
>;

/** The question as the Bot's message, its reason, and its suggested answers as buttons. */
function QuestionBody({
  question,
  name,
  botId,
  onAnswered,
}: {
  question: Question;
  name: string;
  botId: string | undefined;
  onAnswered: () => void;
}) {
  const answer = useMutation(answerPersonQuestionMutationOptions(queryClient));
  // One decision with answers named: each is an answer, one press. Several are answered in words.
  const options =
    question.parts?.length === 1 ? (question.parts[0]?.options ?? []) : [];
  return (
    <>
      <div className="flex gap-3" data-slot="item-message">
        {botId ? (
          <span aria-hidden className="mt-0.5 shrink-0">
            <ChannelAvatar participantIds={[botId]} size={24} />
          </span>
        ) : null}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="font-medium text-sm">{name}</span>
          {/* The Bot's own words, drawn as its reply is: line breaks, lists and bold kept. */}
          <GalleryMarkdown className="card-words text-sm">
            {question.question}
          </GalleryMarkdown>
          <GalleryMarkdown className="card-words text-muted-foreground text-sm">
            {question.why}
          </GalleryMarkdown>
        </div>
      </div>
      {options.length ? (
        <div className="flex flex-col gap-1.5 pl-9">
          {options.map((option) => (
            <WorkButton
              className="h-auto min-h-10 justify-between whitespace-normal py-2 text-left"
              disabled={answer.isPending}
              key={option}
              onClick={() =>
                answer.mutate(
                  { id: question.id, response: option },
                  { onSuccess: onAnswered },
                )
              }
              variant="outline"
            >
              {option}
              <IconChevronRight aria-hidden className="size-4 shrink-0" />
            </WorkButton>
          ))}
        </div>
      ) : null}
      {answer.error ? (
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(answerLine(answer.error))}
        </p>
      ) : null}
    </>
  );
}

/** The box to answer in, as the item's panel has one. */
function QuestionBox({
  questionId,
  name,
  onAnswered,
}: {
  questionId: string;
  name: string;
  onAnswered: () => void;
}) {
  const answer = useMutation(answerPersonQuestionMutationOptions(queryClient));
  return (
    <>
      {answer.error ? (
        <p className="pb-2 text-destructive text-sm" role="alert">
          {failureSaid(answerLine(answer.error))}
        </p>
      ) : null}
      <Composer
        className="w-full"
        dictates={false}
        disabled={answer.isPending}
        label={`Answer ${name}`}
        onSubmit={(draft) => {
          const response = draft.text.trim();
          if (!response) return;
          answer.mutate(
            { id: questionId, response },
            { onSuccess: onAnswered },
          );
        }}
        offWords="You can't answer right now."
        placeholder={`Answer ${name}…`}
      />
    </>
  );
}
