import { choiceWords } from "@openbot/shared/approval-choices";
import { useMutation } from "@tanstack/react-query";
import { type ComponentProps, Suspense, useState } from "react";
import { ApprovalBody } from "@/components/approvals/approval-body";
import { QuestionParts } from "@/components/approvals/question-notice";
import { RunLimitDecision } from "@/components/decisions/run-limit-decision";
import { GalleryMarkdown } from "@/components/gallery/markdown";
import {
  IconDots,
  IconFileAttachment,
  IconMessage,
  IconPencil,
  IconPlayerPause,
  IconShieldCheck,
} from "@/components/icons";
import { AddSourceButton, wantsFile } from "@/components/requests/file-request";
import { useCancelWhichJob } from "@/components/tasks/which-job-cancel";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ANSWER_NOT_SENT, answerLine } from "@/lib/channels/unsent";
import { noteAnswered } from "@/lib/computers/activity";
import { edgeFades } from "@/lib/edge-fades";
import { stopIfReadOnly } from "@/lib/licence/read-only";
import { type Failure, failureOf, failureSaid } from "@/lib/load-failure";
import {
  forgetAnsweredHere,
  noteAnsweredHere,
  requestNames,
} from "@/lib/requests/answered-here";
import { handedOn } from "@/lib/requests/asker";
import {
  type LiveCard,
  liveCardKey,
  useAnyCardLive,
  useLiveCard,
} from "@/lib/requests/live-cards";
import {
  answerRequestMutationOptions,
  conflictOf,
  lostOnTheWay,
  type RequestAnswer,
} from "@/lib/requests/mutations";
import { type BotRequest, requestQueryOptions } from "@/lib/requests/queries";
import { choiceLabel, useWhichJob } from "@/lib/requests/which-job";
import { pausedRunArgs } from "@/lib/tasks-list/paused-run";
import { queryClient } from "@/query-client";

/** The mark a request carries in the dock: what kind of thing waits. */
export function RequestMark({ request }: { request: BotRequest }) {
  if (request.kind === "approval") return <IconShieldCheck aria-hidden />;
  if (request.kind === "run_limit") return <IconPlayerPause aria-hidden />;
  // The design's mark for a Bot that needs a source.
  if (wantsFile(request)) return <IconFileAttachment aria-hidden />;
  return <IconMessage aria-hidden />;
}

/**
 * Write a reply (Resume reply once one is begun): the design's `askOther`, its pencil and its words.
 * Where the column is narrow and quick replies share its row, the words step aside and the pencil
 * stays (request-dock.css), so it is never an empty button; its name is always its words.
 */
function WriteAReply({
  begun,
  disabled,
  onReply,
}: {
  begun: boolean;
  disabled?: boolean;
  onReply: () => void;
}) {
  const words = begun ? "Resume reply" : "Write a reply";
  return (
    <button
      aria-label={words}
      className="rd-ask-other"
      disabled={disabled}
      onClick={onReply}
      title={words}
      type="button"
    >
      <IconPencil aria-hidden />
      <span>{words}</span>
    </button>
  );
}

/** The answers an approval's card offers: the first is the one a person most often gives. */
function approvalChoices(request: BotRequest) {
  const policy = request.approval?.action.policy as
    | { behaviour?: string; site?: string }
    | undefined;
  const handOff = policy?.behaviour === "hand_off";
  return (request.allowedDecisions ?? []).map((decision) => ({
    decision,
    label:
      handOff && decision === "deny"
        ? "Don't do it"
        : choiceWords(
            decision as Parameters<typeof choiceWords>[0],
            policy?.site,
          ).label,
  }));
}

/** A decision as the server takes it: one the request offered (`allowedDecisions`). */
type Decision = RequestAnswer["decision"];

const RUN_CHOICES: Record<string, string> = {
  keep_going: "Keep going",
  stop: "Stop",
};

/**
 * One request, as the dock shows it: where it comes from, what it asks, and the answers it takes.
 * Every answer goes by the request's id, at the version shown; nothing typed in the message box
 * answers it.
 *
 * ITS HEADING TAKES THE FOCUS when the person opens it, never its first answer: a screen reader hears
 * what is asked before what it would allow, and a stray Enter allows nothing.
 *
 * Its answers wait, disabled, while one is on its way. A dropped connection never counts as an answer
 * or a refusal: the card says it couldn't tell, and Check again reads the request before another
 * answer can go.
 *
 * A settings tool's own body loads with the settings cards (settings-tools/lazy-cards.tsx): the card
 * is drawn once it is in, whole.
 */
export function RequestCard(props: ComponentProps<typeof RequestCardDrawn>) {
  return (
    <Suspense fallback={null}>
      <RequestCardDrawn {...props} />
    </Suspense>
  );
}

function RequestCardDrawn({
  canMessageTask,
  request,
  source,
  onReply,
  onShowInConversation,
  replyBegun,
  finish,
  inThisConversation,
}: {
  /** The main chat can send a correction to just this task without deciding its approval. */
  canMessageTask: boolean;
  request: BotRequest;
  /** The finish of the Bot that asks (`finishAttributes`), so its answers are in that Bot's colour. */
  finish: { "data-finish"?: string };
  /**
   * Where it comes from, said above it: its work's title, or the Bot asking, with the Bot it came
   * through where another handed it the work (`askerWords`).
   */
  source: string;
  onReply: () => void;
  /** Take the person to where it is answered: its card in its conversation, opened if need be. */
  onShowInConversation: (request: BotRequest) => void;
  /** Whether a reply to it was begun and not sent, so the way back to it says Resume. */
  replyBegun: boolean;
  /** Whether it was raised in the conversation on screen, where a message typed here answers it. */
  inThisConversation: boolean;
}) {
  const answer = useMutation(answerRequestMutationOptions(queryClient));
  // "Which task?" (`ask_which_job`), while its card is drawn: the words it keeps, and Cancel.
  const whichJob = useWhichJob(request);
  const cancel = useCancelWhichJob(request.conversationId ?? "");
  const [checking, setChecking] = useState(false);
  const [unsure, setUnsure] = useState(false);
  /*
   * ANSWERED IN ITS CONVERSATION (`answeredIn: conversation`): a card the Bot drew, or a Bot that
   * paused its own run. The dock still shows what it asks and its answers, as the design's dock does
   * for every request: a card drawn on this screen is answered here, its own way
   * (`lib/requests/live-cards.ts`); a paused run in this conversation takes the person's reply as the
   * conversation's next message; anything else takes the person to it, opened at its card.
   */
  const inConversation = request.answeredIn !== "here";
  const live = useLiveCard(inConversation ? liveCardKey(request) : null);
  /*
   * What was pressed on a drawn card, and what it offered: held until the request leaves the list.
   * Let go of when the card offers itself again (what it offers changed before the answer went: a
   * Bot's own wait that ran out of time offers Continue without it instead), or when the answer
   * failed on the way, which the card says here with its answers back, as the card itself did.
   */
  const [pressed, setSentToCard] = useState<{
    picked: string;
    options: LiveCard["options"];
    card: LiveCard;
  } | null>(null);
  const sentToCard =
    pressed && (!live || live === pressed.card) ? pressed : null;
  const [cardFailure, setCardFailure] = useState<Failure | null>(null);
  // What the card shows beyond the request's words, still shown while its answer is on its way.
  const cardDetail = (live ?? sentToCard?.card)?.detail;
  const answersByMessage =
    inConversation &&
    !live &&
    inThisConversation &&
    request.source.kind === "interrupt";
  /*
   * A CARD DRAWN HERE THAT WAITS ITS TURN shows its answers, held, until it can take one. Cards a Bot
   * asks in one step are answered one after another: the next is live once the one before it is
   * answered. The server already says what each offers, so the dock shows the same answers from the
   * start, as the design's dock does for every request, and they come live with the card. People saw
   * only "Show in conversation" there. Only while another card here can take an answer: a card with
   * none live beside it isn't drawn on screen at all, and the person is taken to it instead.
   */
  const anotherCardLive = useAnyCardLive();
  const waitsItsTurn =
    inConversation &&
    !live &&
    anotherCardLive &&
    !sentToCard &&
    inThisConversation &&
    request.source.kind === "card" &&
    (request.options?.length ?? 0) > 0;
  const shownOptions =
    live?.options ??
    sentToCard?.options ??
    (waitsItsTurn
      ? (request.options ?? []).map((label) => ({ value: label, label }))
      : []);
  const titleId = `request-title-${request.id}`;
  const busy = answer.isPending || checking;
  const conflict = conflictOf(answer.error);
  const send = (given: RequestAnswer) => {
    if (busy) return;
    // Anything but no sends the Bot on with its work.
    if (
      given.decision !== "deny" &&
      given.choice !== "stop" &&
      stopIfReadOnly()
    )
      return;
    setUnsure(false);
    answer.mutate(
      { request, answer: given },
      {
        onSuccess: () => {
          if (request.toolCallId) noteAnswered(request.toolCallId);
        },
        onError: (error) => setUnsure(lostOnTheWay(error)),
      },
    );
  };
  const checkAgain = async () => {
    setChecking(true);
    try {
      const now = await queryClient.fetchQuery(requestQueryOptions(request.id));
      if (now.state !== "open" || now.version !== request.version) {
        // It arrived, or it moved on: the list says so; this card leaves or changes with it.
        await queryClient.invalidateQueries({ queryKey: ["requests", "open"] });
      }
      setUnsure(false);
      answer.reset();
    } catch {
      // Still no word: the card keeps saying so, and nothing is sent again.
    } finally {
      setChecking(false);
    }
  };

  const answerHere = !inConversation && request.canAnswer && !unsure;
  const decisions = request.kind === "approval" ? approvalChoices(request) : [];
  const primary = decisions.find((one) => one.decision !== "deny");
  const deny = decisions.find((one) => one.decision === "deny");
  const more = decisions.filter((one) => one !== primary && one !== deny);
  const options = request.kind === "question" ? (request.options ?? []) : [];
  const parts = request.question?.parts;
  const severalParts = request.kind === "question" && (parts?.length ?? 0) > 1;
  /** What the Bot says about it: its own words, not an error's. */
  const asked = request.message;
  /*
   * A RUN PAUSED AT ITS LIMIT IS ANSWERED ON THE "KEEP GOING?" CARD, the one its conversation and
   * the Tasks list draw (`RunLimitDecision`): how far it got, the progress check's verdict and
   * summary, the two answers as a radio group saying what each does, and one button named for the
   * one picked. Its heading takes the dock's focus, as a request's title does. An older server that
   * sends no run (`pausedRun`) keeps the two plain answers.
   */
  const limitArgs =
    answerHere && request.kind === "run_limit" && request.pausedRun
      ? pausedRunArgs(request.pausedRun, asked)
      : null;

  return (
    <article
      aria-label={request.subject}
      className="rd-card"
      data-request-id={request.id}
      id={`pending-${request.id}`}
      {...finish}
    >
      {/* Who asks, as its state: the Bot asking, and the Bot it came through where that is another. */}
      <div
        className="rd-source"
        data-asking-bot={request.askingBotId}
        data-slot="request-source"
        data-through-bot={handedOn(request) ? request.botId : undefined}
      >
        <RequestMark request={request} />
        <span>{source}</span>
      </div>
      <div
        className="rd-decision"
        data-kind={request.kind === "approval" ? "approval" : "question"}
      >
        {limitArgs ? (
          <RunLimitDecision
            args={limitArgs}
            disabled={busy}
            headingId={titleId}
            onAnswer={(choice) => send({ choice })}
            sending={answer.isPending}
          />
        ) : (
          /* What the card says, in a box of its own: taller than the dock's room, it scrolls there and
             the answers below it stay in view (request-dock.css). */
          <div className="rd-said" ref={edgeFades}>
            <h3 id={titleId} tabIndex={-1}>
              {request.subject}
            </h3>
            {/* What the Bot wrote, drawn as the chat draws its reply: its line breaks, lists and bold. */}
            <GalleryMarkdown className="card-words rd-message">
              {asked ?? undefined}
            </GalleryMarkdown>
            {/* What a drawn card shows of what it asks: a Bot's own wait, the call and what it is given. */}
            {cardDetail ? (
              // The dock's own words, as the request's message reads: not a body the card draws itself.
              <div className="rd-detail" data-slot="card-detail">
                {cardDetail}
              </div>
            ) : null}
            {whichJob?.words ? (
              <figure className="rd-words">
                <figcaption className="sr-only">Your words</figcaption>
                <blockquote dir="auto">{whichJob.words}</blockquote>
              </figure>
            ) : null}
            {/* The tool's own body, as the conversation's card draws it: the screenshots it would send, a
                change's before and after, a share, a command. One component for both, so nothing is left
                out here; the screenshots are a row of thumbnails, to fit the dock's short box. */}
            {request.kind === "approval" && request.approval ? (
              <div className="rd-body" data-approval-body>
                <ApprovalBody approval={request.approval} pictures="row" />
              </div>
            ) : null}
          </div>
        )}
        {inConversation && (live || sentToCard || waitsItsTurn) ? (
          <fieldset
            aria-labelledby={titleId}
            className="rd-choices"
            data-waits-its-turn={waitsItsTurn || undefined}
          >
            {shownOptions.map((option, index) => {
              const held = !live || sentToCard !== null;
              const press = () => {
                if (!live || sentToCard) return;
                setSentToCard({
                  picked: option.value,
                  options: live.options,
                  card: live,
                });
                setCardFailure(null);
                noteAnsweredHere(...requestNames(request));
                // A card's submit may return nothing, or anything: only its promise can fail later.
                const going: unknown = live.submit({ value: option.value });
                if (going instanceof Promise)
                  going.catch((error: unknown) => {
                    // Refused on the way: whatever closes the request later, it wasn't this press.
                    forgetAnsweredHere(...requestNames(request));
                    setSentToCard(null);
                    setCardFailure(
                      // Said as every answer box says it (lib/channels/unsent.ts).
                      answerLine(failureOf(error, ANSWER_NOT_SENT)),
                    );
                  });
              };
              const busy = sentToCard?.picked === option.value || undefined;
              // An approval card as the dock draws an approval: yes in the Bot's colour, no beside it.
              if (request.kind === "approval")
                return index === 0 ? (
                  <Button
                    aria-busy={busy}
                    className="rd-primary"
                    disabled={held}
                    key={option.value}
                    onClick={press}
                    variant="bot"
                  >
                    {option.label}
                  </Button>
                ) : (
                  <button
                    aria-busy={busy}
                    disabled={held}
                    key={option.value}
                    onClick={press}
                    type="button"
                  >
                    {option.label}
                  </button>
                );
              return (
                <Button
                  aria-busy={busy}
                  disabled={held}
                  key={option.value}
                  onClick={press}
                  variant="choice"
                >
                  {option.label}
                </Button>
              );
            })}
            {live?.takesWords && !sentToCard ? (
              <WriteAReply begun={replyBegun} onReply={onReply} />
            ) : null}
          </fieldset>
        ) : answersByMessage ? (
          <fieldset aria-labelledby={titleId} className="rd-choices">
            <WriteAReply begun={replyBegun} onReply={onReply} />
          </fieldset>
        ) : inConversation ? (
          <div className="rd-choices">
            <button onClick={() => onShowInConversation(request)} type="button">
              {inThisConversation
                ? "Show in conversation"
                : "Open conversation"}
            </button>
          </div>
        ) : limitArgs ? null : answerHere && severalParts && parts ? (
          <QuestionParts
            disabled={busy}
            onAnswered={(text) =>
              answer
                .mutateAsync({ request, answer: { response: text } })
                .then(() => undefined)
            }
            parts={parts}
          />
        ) : answerHere ? (
          <fieldset aria-labelledby={titleId} className="rd-choices">
            {request.kind === "approval" ? (
              <>
                {primary ? (
                  <Button
                    aria-busy={answer.isPending || undefined}
                    className="rd-primary"
                    disabled={busy}
                    onClick={() =>
                      send({ decision: primary.decision as Decision })
                    }
                    variant="bot"
                  >
                    {primary.label}
                  </Button>
                ) : null}
                {/* The no stays one press away; the remembered allowances wait behind More. */}
                {deny ? (
                  <button
                    disabled={busy}
                    onClick={() =>
                      send({ decision: deny.decision as Decision })
                    }
                    type="button"
                  >
                    {deny.label}
                  </button>
                ) : null}
                {canMessageTask ? (
                  <WriteAReply
                    begun={replyBegun}
                    disabled={busy}
                    onReply={onReply}
                  />
                ) : null}
                {more.length > 0 ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      aria-label="More approval options"
                      className="rd-more"
                      disabled={busy}
                      title="More approval options"
                    >
                      <IconDots aria-hidden />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-auto">
                      {more.map((one) => (
                        <DropdownMenuItem
                          key={one.decision}
                          onClick={() =>
                            send({ decision: one.decision as Decision })
                          }
                        >
                          {one.label}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null}
              </>
            ) : request.kind === "run_limit" ? (
              (request.allowedChoices ?? []).map((choice) => (
                <Button
                  disabled={busy}
                  key={choice}
                  onClick={() =>
                    send({ choice: choice as RequestAnswer["choice"] })
                  }
                  variant="choice"
                >
                  {RUN_CHOICES[choice] ?? choice}
                </Button>
              ))
            ) : (
              <>
                {/* A question that wants a file: Add a source, in the Bot's colour, opens the private
                    picker; a reply in words still answers it. */}
                {wantsFile(request) ? (
                  <AddSourceButton
                    className="rd-primary"
                    disabled={busy}
                    request={request}
                  />
                ) : null}
                {options.map((option) => (
                  <Button
                    aria-busy={
                      (answer.isPending &&
                        answer.variables?.answer.response === option) ||
                      undefined
                    }
                    disabled={busy || cancel.isPending}
                    key={option}
                    onClick={() => send({ response: option })}
                    variant="choice"
                  >
                    {/* "Which task?" answers with the task's label, exactly as offered. */}
                    {whichJob ? choiceLabel(whichJob.action, option) : option}
                  </Button>
                ))}
                {whichJob ? (
                  // The person's words are kept until they choose: Cancel puts them back in the box.
                  <button
                    aria-busy={cancel.isPending || undefined}
                    className="rd-cancel"
                    disabled={busy || cancel.isPending}
                    onClick={() =>
                      cancel.mutate({ request, words: whichJob.words })
                    }
                    type="button"
                  >
                    <span>Cancel</span>
                  </button>
                ) : (
                  <WriteAReply
                    begun={replyBegun}
                    disabled={busy}
                    onReply={onReply}
                  />
                )}
              </>
            )}
          </fieldset>
        ) : null}
        {unsure ? (
          <div className="rd-alert" role="alert">
            <p>
              Your answer may not have arrived. Check before you answer again.
            </p>
            <div className="rd-choices">
              <button disabled={checking} onClick={checkAgain} type="button">
                {checking ? "Checking…" : "Check again"}
              </button>
            </div>
          </div>
        ) : conflict?.code === "REQUEST_CHANGED" ? (
          <p className="rd-alert" role="alert">
            This request changed. Review it again.
          </p>
        ) : cardFailure ? (
          <p className="rd-alert" role="alert">
            {failureSaid(cardFailure)}
          </p>
        ) : answer.error && !conflict ? (
          <p className="rd-alert" role="alert">
            {failureSaid(answerLine(answer.error))}
          </p>
        ) : cancel.error ? (
          <p className="rd-alert" role="alert">
            {failureSaid(cancel.error)}
          </p>
        ) : null}
      </div>
    </article>
  );
}
