import type { Message } from "@ag-ui/core";
import {
  ANSWER_LEAD,
  answeredQuestion,
  personsAnswer,
} from "@openbot/shared/person-answer";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { GalleryMarkdown } from "@/components/gallery/markdown";
import { IconPencil, IconX } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Questionnaire,
  QuestionnaireActions,
  QuestionnaireChoice,
  QuestionnaireChoices,
  QuestionnaireError,
  QuestionnaireInput,
  QuestionnaireItem,
  QuestionnaireNext,
  QuestionnairePrevious,
  QuestionnaireProgress,
  QuestionnaireSubmit,
  QuestionnaireTitle,
} from "@/components/ui/questionnaire";
import {
  type ApprovalQueueData,
  approvalQueueOptions,
  dismissPersonQuestionMutationOptions,
} from "@/lib/approvals";
import { type Failure, failureSaid } from "@/lib/load-failure";
import { ANSWER_PREFIX } from "@/lib/question-answer";
import { queryClient } from "@/query-client";

export type WaitingQuestion = ApprovalQueueData["questions"][number];

/**
 * What the message box says while a question waits above it, and what a screen reader calls it:
 * what the person sends next is their answer. Without it the box said "Ask anything" under the
 * question, and a person reading the card looked for somewhere else to answer it.
 */
export const ANSWER_PROMPT = {
  placeholder: "Type your answer…",
  label: "Type your answer",
} as const;

/** A single written answer can go straight into the composer. */
export function questionUsesComposer({ parts }: WaitingQuestion): boolean {
  return !parts?.length || (parts.length === 1 && !parts[0]?.options?.length);
}

/**
 * The question this conversation's Bot is waiting on, if one is: the newest open question asked in
 * this conversation. While there is one, what the person sends here is their answer to it.
 */
export function useConversationQuestion(
  channelId: string,
  threadId: string,
): WaitingQuestion | undefined {
  const inbox = useQuery(approvalQueueOptions());
  return conversationQuestion(inbox.data, channelId, threadId);
}

/** The newest open question asked in this conversation, from an inbox read. */
export function conversationQuestion(
  inbox: ApprovalQueueData | undefined,
  channelId: string,
  threadId: string,
): WaitingQuestion | undefined {
  return inbox?.questions.find(
    (question) =>
      question.channelId === channelId && question.threadId === threadId,
  );
}

/**
 * Whether the Bot asked the person something since they last spoke: an `ask_person` call in what it
 * said after their last message. The transcript knows this the moment the asking run ends; the inbox
 * that holds the question is polled, so an answer typed straight away can arrive before the inbox
 * has been read again, and must not be taken for a new message because of it.
 */
export function askedSinceLastMessage(messages: readonly Message[]): boolean {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (!message || message.role === "user") return false;
    if (
      message.role === "assistant" &&
      message.toolCalls?.some((call) => call.function.name === "ask_person")
    )
      return true;
  }
  return false;
}

/**
 * The message an answer is stored as, under the id the server stores it under (`ANSWER_PREFIX`).
 * Drawn here under the same id, so the stored copy read back later replaces this one.
 */
export function answerMessage(
  question: WaitingQuestion,
  response: string,
): Message {
  return {
    id: `${ANSWER_PREFIX}${question.id}`,
    role: "user",
    content: `${ANSWER_LEAD}${question.question}\n\n${response}`,
  };
}

/**
 * Every question the Bot's `ask_person` calls put before `index`, each call of each message. The one
 * an answer opens with is its own (`answeredQuestion`), which cuts its opening exactly, however many
 * paragraphs it runs to: not the nearest, since a Bot can ask two in one turn and a person can answer
 * an older one after a newer.
 */
function askedBefore(
  all: readonly Message[] | undefined,
  index: number | undefined,
): string[] {
  if (!all || index === undefined) return [];
  const questions: string[] = [];
  for (const before of all.slice(0, index)) {
    if (before.role !== "assistant") continue;
    for (const call of before.toolCalls ?? []) {
      if (call.function.name !== "ask_person") continue;
      try {
        const args: unknown = JSON.parse(call.function.arguments);
        const question =
          args && typeof args === "object" && "question" in args
            ? args.question
            : undefined;
        if (typeof question === "string") questions.push(question);
      } catch {
        // Arguments still streaming, or not the tool's: no question to read.
      }
    }
  }
  return questions;
}

/**
 * An answer as the person reads it: only what they wrote, and the file they gave. The question it
 * quotes, and the line naming the file, are for the Bot (shared/person-answer.ts): the question is
 * already on screen right above it as the step where the Bot asked, and the file is drawn from the
 * message's attachment part, as any file sent with a message is. The Bot's copy keeps every byte.
 * Called as `transcript.map(shownAnswer)`, so it sees the transcript to find the question.
 */
export function shownAnswer(
  message: Message,
  index?: number,
  all?: readonly Message[],
): Message {
  if (message.role !== "user" || !message.id.startsWith(ANSWER_PREFIX))
    return message;
  const asked = askedBefore(all, index);
  const said = (text: string) =>
    personsAnswer(message.id, text, answeredQuestion(text, asked));
  if (typeof message.content === "string") {
    const words = said(message.content);
    return words ? { ...message, content: words.words } : message;
  }
  const content: typeof message.content = [];
  for (const part of message.content) {
    const words = part.type === "text" ? said(part.text) : null;
    if (part.type !== "text" || !words) content.push(part);
    else if (words.words) content.push({ ...part, text: words.words });
  }
  return { ...message, content };
}

type QuestionPart = NonNullable<WaitingQuestion["parts"]>[number];

/** A field drawn when the person asked for it (Other) takes the typing at once. */
function focusOnOpen(field: HTMLInputElement | null) {
  field?.focus();
}

/** The form field a decision's answer is posted under. */
const fieldOf = (index: number) => `part-${index}`;

/**
 * The whole answer to a question of several decisions, each on a line of its own under its label:
 * the option picked, what was typed in its own words, or both.
 */
export function partsAnswer(parts: readonly QuestionPart[], form: FormData) {
  return parts
    .map((part, index) => {
      const given = form
        .getAll(fieldOf(index))
        .map((value) => String(value).trim())
        .filter(Boolean);
      return `${part.header}: ${given.join(", ")}`;
    })
    .join("\n");
}

/**
 * A question asked in parts as a questionnaire: one decision at a time, its options as a numbered
 * list, Other for an answer in the person's own words, and Send on the last. What is sent is one
 * answer, a line per decision.
 *
 * Other opens the field, as Claude Code's questions and the agent tools that copy them offer free
 * text: a choice that opens a field, never a field drawn beside every list. A decision with no options
 * is its field. Nothing here scrolls: every choice, the field and the row under them are drawn whole,
 * and only what the card says gives way to a short window (lib/requests/dock-room.ts).
 *
 * One decision is a questionnaire of one, and reads as a single question: no "Question 1 of 1",
 * and one answer to send rather than answers.
 */
export function QuestionParts({
  parts,
  onAnswered,
  disabled,
}: {
  parts: readonly QuestionPart[];
  onAnswered: (answer: string) => Promise<void>;
  disabled: boolean;
}) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<Failure | null>(null);
  // The decisions whose own-words field is open: Other was pressed.
  const [ownWords, setOwnWords] = useState<ReadonlySet<number>>(new Set());
  const several = parts.length > 1;
  return (
    <Questionnaire
      className="mt-1 gap-2.5"
      items={parts.map((part, index) => ({
        name: fieldOf(index),
        required: true,
        choices: part.options?.map((value) => ({ value })),
      }))}
      onSubmit={(event) => {
        event.preventDefault();
        if (disabled) return;
        setSending(true);
        setError(null);
        onAnswered(partsAnswer(parts, new FormData(event.currentTarget)))
          .catch((failure: Error) => setError(failure))
          .finally(() => setSending(false));
      }}
      shortcuts="numbers"
    >
      {parts.map((part, index) => (
        <QuestionnaireItem
          className="-mx-1 gap-2 px-1 pb-1"
          key={fieldOf(index)}
          name={fieldOf(index)}
          required
        >
          <QuestionnaireTitle className="mb-0 font-medium text-sm">
            {several ? (
              <span className="text-muted-foreground">{part.header}: </span>
            ) : null}
            {part.question}
          </QuestionnaireTitle>
          {part.options ? (
            <QuestionnaireChoices className="gap-1">
              {part.options.map((option) => (
                <QuestionnaireChoice
                  className="min-h-8 items-center gap-2 rounded-md border-transparent px-2.5 py-1.5 hover:bg-muted/40 data-checked:border-border data-checked:bg-accent [&>[data-slot=questionnaire-choice-indicator]]:order-last [&>[data-slot=questionnaire-choice-indicator]]:translate-y-0 [&>[data-slot=questionnaire-choice-shortcut]]:translate-y-0"
                  key={option}
                  value={option}
                >
                  {option}
                </QuestionnaireChoice>
              ))}
            </QuestionnaireChoices>
          ) : null}
          {part.options && !ownWords.has(index) ? (
            <Button
              className="self-start text-muted-foreground"
              disabled={disabled}
              onClick={() => setOwnWords((open) => new Set(open).add(index))}
              size="sm"
              type="button"
              variant="ghost"
            >
              <IconPencil aria-hidden />
              Other
            </Button>
          ) : (
            <QuestionnaireInput
              aria-label={`${part.header}, in your own words`}
              className="min-h-8"
              // Opened by Other: the field takes the typing at once.
              ref={part.options ? focusOnOpen : undefined}
              placeholder={
                part.options ? "Or answer in your own words" : "Your answer"
              }
            />
          )}
          <QuestionnaireError />
        </QuestionnaireItem>
      ))}
      <QuestionnaireActions className="min-h-8 border-border border-t pt-2">
        <QuestionnairePrevious size="sm" variant="ghost">
          Back
        </QuestionnairePrevious>
        {several ? (
          <QuestionnaireProgress className="col-start-2 row-start-1 justify-self-end" />
        ) : null}
        <QuestionnaireNext size="sm">Next</QuestionnaireNext>
        <QuestionnaireSubmit disabled={sending || disabled} size="sm">
          {sending ? "Sending…" : several ? "Send answers" : "Send answer"}
        </QuestionnaireSubmit>
      </QuestionnaireActions>
      {error ? (
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(error)}
        </p>
      ) : null}
    </Questionnaire>
  );
}

/**
 * The prompt while the Bot waits on the person: what it asked and why, so the answer is
 * written with the question in view however far the conversation has scrolled. Dismiss puts it down
 * with nothing sent.
 *
 * A single written answer uses the composer. Choices and multiple questions have a questionnaire
 * in the drawer, where a reply from the composer can still answer the whole question.
 */
export function QuestionNotice({
  question,
  botName,
  avatarSeed,
  finish,
  onAnswered,
  disabled = false,
}: {
  question: WaitingQuestion;
  botName: string;
  /** The asking Bot's own seed; null with no record of it, drawn as the neutral orb. */
  avatarSeed: string | null;
  /** The finish somebody chose for the Bot, drawn with its seed. */
  finish: string | null | undefined;
  onAnswered: (answer: string) => Promise<void>;
  /** Drawn, but not yet answerable or dismissable here: the conversation is still being joined. */
  disabled?: boolean;
}) {
  const dismiss = useMutation(
    dismissPersonQuestionMutationOptions(queryClient),
  );
  const usesComposer = questionUsesComposer(question);
  const part = usesComposer ? question.parts?.[0]?.question.trim() : undefined;
  const detail = part && part !== question.question.trim() ? part : undefined;
  const repeatedByChoice =
    !usesComposer &&
    question.parts?.length === 1 &&
    question.parts[0]?.question.trim() === question.question.trim();
  return (
    <section
      aria-label={`${botName} is waiting on your answer`}
      className="space-y-1 px-3 py-2"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <BotOrb finish={finish} name={botName} seed={avatarSeed} size={18} />
          <p className="truncate text-muted-foreground text-xs">
            <span className="font-medium text-foreground">{botName}</span> is
            waiting on your answer
          </p>
        </div>
        {/* Dismissing while a stored conversation is joining would refetch it mid-replay. */}
        <Button
          aria-label="Dismiss question"
          className="-mr-1.5 shrink-0 text-muted-foreground"
          disabled={dismiss.isPending || disabled}
          onClick={() => dismiss.mutate({ id: question.id })}
          size="icon-sm"
          title="Dismiss without answering"
          type="button"
          variant="ghost"
        >
          <IconX />
        </Button>
      </div>
      <div className="space-y-1.5 pb-0.5 [overflow-wrap:anywhere]">
        {!repeatedByChoice || question.why ? (
          <div
            className={
              usesComposer
                ? "max-h-56 space-y-1.5 overflow-y-auto"
                : "max-h-20 space-y-1.5 overflow-y-auto"
            }
          >
            {/* The Bot's own words, drawn as its reply is: line breaks, lists and bold kept. */}
            {repeatedByChoice ? null : (
              <GalleryMarkdown className="card-words text-sm leading-snug">
                {question.question}
              </GalleryMarkdown>
            )}
            <GalleryMarkdown className="card-words text-sm leading-snug">
              {detail}
            </GalleryMarkdown>
            <GalleryMarkdown className="card-words text-muted-foreground text-xs">
              {question.why}
            </GalleryMarkdown>
          </div>
        ) : null}
        {!usesComposer && question.parts ? (
          <QuestionParts
            disabled={disabled}
            onAnswered={onAnswered}
            parts={question.parts}
          />
        ) : null}
        {dismiss.error ? (
          <p className="text-destructive text-sm" role="alert">
            {failureSaid(dismiss.error)}
          </p>
        ) : null}
      </div>
    </section>
  );
}
