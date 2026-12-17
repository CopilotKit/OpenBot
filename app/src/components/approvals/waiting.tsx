import { APPROVAL_CHOICES } from "@openbot/shared/approval-choices";
import { offersStandingRule } from "@openbot/shared/standing-rule";
import {
  approvalDetails,
  approvalItemOf,
  approvalPhrase,
  approvalWords,
} from "@openbot/shared/tool-name";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Fragment, type ReactNode, useState } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { ShareItem } from "@/components/approvals/action-details";
import { ShareDetails, shareOf } from "@/components/approvals/share-details";
import {
  IconDots,
  IconHandStop,
  IconMessageQuestion,
  IconX,
} from "@/components/icons";
import { PageRows } from "@/components/layout/page-shell";
import {
  BoardRow,
  ROW_MENU_WIDTH,
  RowMenu,
} from "@/components/needs-you/board-row";
import {
  SettingsChangeRows,
  settingsChangeOf,
} from "@/components/settings-tools/settings-change-card";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupText,
  InputGroupTextarea,
} from "@/components/ui/input-group";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import { useBotNames } from "@/lib/agents/bot-names";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { useAppTitleOf } from "@/lib/apps/app-titles";
import {
  type ApprovalDecision,
  type ApprovalQueueData,
  answerPersonQuestionMutationOptions,
  approvalQueueOptions,
  decideApprovalMutationOptions,
  dismissPersonQuestionMutationOptions,
} from "@/lib/approvals";
import {
  isToolCallPause,
  pauseChoices,
  pauseArgs,
  pauseSaid,
  pauseTitle,
} from "@/lib/bot-pause";
import { channelListQueryOptions } from "@/lib/channels/queries";
import { failureSaid } from "@/lib/load-failure";
import { readFailure } from "@/lib/read-failure";
import { relativeTime } from "@/lib/relative-time";
import type { WaitingWhere } from "@/lib/tasks/groups";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

type WaitingQuestion = ApprovalQueueData["questions"][number];
type WaitingRequest = ApprovalQueueData["requests"][number];

/**
 * What waits on the person in the approval inbox, for one Bot or for all of them: the questions its
 * Bots asked, and the actions waiting on a decision. A question asked during a hand-off belongs to
 * the Bot whose conversation it is.
 */
function useWaiting(agentId: string | undefined) {
  const inbox = useQuery(approvalQueueOptions());
  const ours = (botId: string) => agentId === undefined || botId === agentId;
  return {
    error: inbox.error,
    failure: readFailure(inbox),
    questions: (inbox.data?.questions ?? []).filter((question) =>
      ours(question.conversationBotId ?? question.botId),
    ),
    pending: (inbox.data?.requests ?? []).filter(
      (request) => request.status === "pending" && ours(request.action.botId),
    ),
  };
}

/** A question a Bot asked mid-run, answered on the row's own footer line. */
function QuestionRow({
  question,
  botName,
}: {
  question: WaitingQuestion;
  botName: string;
}) {
  const [text, setText] = useState("");
  const answer = useMutation(answerPersonQuestionMutationOptions(queryClient));
  return (
    <Item size="sm">
      <ItemMedia variant="icon">
        <IconMessageQuestion />
      </ItemMedia>
      <ItemContent>
        <ItemTitle className="line-clamp-none">
          {botName} asks: {question.question}
        </ItemTitle>
        {question.why ? (
          <ItemDescription className="line-clamp-none">
            {question.why}
          </ItemDescription>
        ) : null}
      </ItemContent>
      {/* In from the edge by the icon and its gap, so the answer lines up with the question. */}
      <ItemFooter className="flex-col items-start pl-11">
        <Textarea
          aria-label="Your answer"
          onChange={(event) => setText(event.target.value)}
          placeholder="Your answer"
          value={text}
        />
        <Button
          disabled={answer.isPending || !text.trim()}
          onClick={() => answer.mutate({ id: question.id, response: text })}
          size="sm"
        >
          Send answer
        </Button>
        {answer.error ? (
          <p role="alert" className="text-sm text-destructive">
            {failureSaid(answer.error)}
          </p>
        ) : null}
      </ItemFooter>
    </Item>
  );
}

/**
 * What an approval would send, a labelled line each: "Text: hello". Nothing when it sends nothing
 * the title has not said already, as a click does: its ref and snapshot are handles for the model.
 *
 * A share reads as its card in the conversation reads: who reads it, in a sentence, and the whole
 * text. Its own fields (the audience's key, a count of recipients, the text's fingerprint) are the
 * server's, and listed here as "Audience", "Recipients" and "Preview" they said less than the card.
 */
function ApprovalDetails({
  action,
  className,
  label = "What it would send",
}: {
  action: WaitingRequest["action"];
  className?: string;
  /** The list's name: what the lines are. A Bot's pause lists what it sent with its question. */
  label?: string;
}) {
  if (shareOf(action))
    return (
      <div className={cn("space-y-2", className)}>
        {/* Which message an edit changes, by its first line, as the card in the conversation says. */}
        <ShareItem target={action.target} />
        <ShareDetails action={action} />
      </div>
    );
  /*
   * A change to OpenBot's own settings says what it changes in words, as its card in the
   * conversation does. FOUND IN THE END-TO-END TEST: a Bot adding a memory source was listed here by
   * its arguments, "Bot ID agent_…", "Action add_source", "Source composio-github/GITHUB_LIST_…".
   */
  const change = settingsChangeOf(
    action.target && typeof action.target === "object"
      ? (action.target as { change?: unknown }).change
      : undefined,
  );
  if (change)
    return (
      <section
        aria-label="What it would change"
        className={cn("flex flex-col gap-2", className)}
      >
        <p className="text-sm">{change.summary}</p>
        <SettingsChangeRows change={change} state="waiting" />
      </section>
    );
  // What an id names first, as the app described it (who a draft goes to, its subject), then the arguments.
  const details = [
    ...approvalDetails(approvalItemOf(action.target)),
    ...approvalDetails(action.args),
  ].filter(
    (detail, index, all) =>
      all.findIndex((other) => other.label === detail.label) === index,
  );
  if (details.length === 0) return null;
  return (
    <dl
      aria-label={label}
      className={cn(
        "max-h-52 space-y-1 overflow-auto rounded bg-muted p-3 text-xs",
        className,
      )}
    >
      {details.map((detail) => (
        <div key={detail.label}>
          <dt className="font-medium">{detail.label}</dt>
          <dd className="whitespace-pre-wrap break-words text-muted-foreground">
            {detail.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * What every control that answers an approval carries: the answer it sends, as `data-decision`, so
 * what it does is read from the same value it sends and never from its words, which change (#3426
 * renamed "Always allow here"). The approval card's rows carry the same value as their radio's
 * `value` (DecisionCard).
 */
function answerProps(
  pending: boolean,
  decide: (choice: ApprovalDecision) => void,
) {
  return (choice: ApprovalDecision) => ({
    "data-decision": choice,
    disabled: pending,
    onClick: () => decide(choice),
  });
}

/**
 * An action waiting on a decision, decided on the row's own footer line, in from the edge by the
 * icon and its gap so the buttons line up with the text, as a task's and an item's do beside it.
 */
function RequestRow({
  request,
  botName,
}: {
  request: WaitingRequest;
  botName: string;
}) {
  const decision = useMutation(decideApprovalMutationOptions(queryClient));
  const answerWith = answerProps(decision.isPending, (choice) =>
    decision.mutate({ id: request.id, choice }),
  );
  const titleOf = useAppTitleOf((lookup) =>
    approvalPhrase(request.action, undefined, lookup),
  );
  const words = approvalWords(request.action, titleOf);
  // A share says who it goes to in its title, as its card does: "wants to hand this to Ledger Bot".
  const share = shareOf(request.action) !== null;
  // A Bot's own pause: its question, and the answers it takes (`PauseAnswers`).
  if (request.interrupt)
    return (
      <Item size="sm">
        <ItemMedia variant="icon">
          {isToolCallPause(request) ? (
            <IconHandStop />
          ) : (
            <IconMessageQuestion />
          )}
        </ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle className="line-clamp-none">
            {botName} asks: {pauseTitle(request, botName)}
          </ItemTitle>
          {request.action.policy ? (
            <ItemDescription className="line-clamp-none">
              {request.action.policy.reason}
            </ItemDescription>
          ) : null}
          <PauseDetails request={request} />
        </ItemContent>
        <ItemFooter className="flex-wrap justify-start pl-11">
          <PauseAnswers request={request} />
        </ItemFooter>
      </Item>
    );
  return (
    <Item size="sm">
      <ItemMedia variant="icon">
        <IconHandStop />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="line-clamp-none">
          {botName} wants to{" "}
          {share
            ? approvalPhrase(request.action, undefined, titleOf)
            : words.action}
        </ItemTitle>
        {share ? null : (
          <ItemDescription className="line-clamp-none break-all">
            {words.place}
          </ItemDescription>
        )}
        {request.action.policy ? (
          <p className="text-sm">
            {request.action.policy.behaviour === "hand_off"
              ? "Handed to you: "
              : ""}
            {request.action.policy.reason}
          </p>
        ) : null}
        <ApprovalDetails action={request.action} className="mt-1" />
      </ItemContent>
      {request.action.policy?.behaviour === "hand_off" ? (
        <ItemFooter className="flex-wrap justify-start pl-11">
          <Button {...answerWith("handled")} size="sm">
            I did it myself
          </Button>
          <Button {...answerWith("deny")} size="sm" variant="outline">
            Don't do it
          </Button>
        </ItemFooter>
      ) : (
        <ItemFooter className="flex-wrap justify-start pl-11">
          <Button {...answerWith("allow_once")} size="sm">
            {APPROVAL_CHOICES.allow_once.label}
          </Button>
          {offersStandingRule(request.action) ? (
            <>
              <Button
                {...answerWith("allow_conversation")}
                size="sm"
                variant="outline"
              >
                {APPROVAL_CHOICES.allow_conversation.label}
              </Button>
              <Button
                {...answerWith("allow_always")}
                size="sm"
                variant="outline"
              >
                {APPROVAL_CHOICES.allow_always.label}
              </Button>
            </>
          ) : null}
          <Button {...answerWith("deny")} size="sm" variant="outline">
            Deny
          </Button>
        </ItemFooter>
      )}
      {decision.error ? (
        <p role="alert" className="basis-full pl-11 text-sm text-destructive">
          {failureSaid(decision.error)}
        </p>
      ) : null}
    </Item>
  );
}

/**
 * The waiting questions and actions under each Bot's header on the Needs you board, questions first,
 * each with when it was asked so the header can say how long it has waited.
 *
 * `heldByTask` names a conversation one of the person's tasks runs in. What waits there is the task
 * waiting, and the board lists it once, as the task, the way the badge counts it: listed here too,
 * one question read as two rows and "2 waiting" beside a badge of 1.
 */
export function useWaitingByBot(
  agentId: string | undefined,
  heldByTask: (where: WaitingWhere) => boolean = () => false,
) {
  const waiting = useWaiting(agentId);
  const byBot = new Map<string, { rows: ReactNode[]; times: string[] }>();
  const add = (botId: string, row: ReactNode, at: string) => {
    const group = byBot.get(botId) ?? { rows: [], times: [] };
    group.rows.push(row);
    group.times.push(at);
    byBot.set(botId, group);
  };
  for (const question of waiting.questions.filter(
    (question) =>
      !heldByTask({
        channelId: question.channelId,
        threadId: question.threadId,
      }),
  ))
    add(
      question.conversationBotId ?? question.botId,
      <QuestionBoardRow key={`question-${question.id}`} question={question} />,
      question.createdAt,
    );
  for (const request of waiting.pending.filter(
    (request) => !heldByTask({ threadId: request.action.threadId }),
  ))
    add(
      request.action.botId,
      <RequestBoardRow key={`request-${request.id}`} request={request} />,
      request.createdAt,
    );
  return { error: waiting.error, failure: waiting.failure, byBot };
}

/**
 * A question on the board: one line, and Answer (or a click on it) opens a dialog with the whole
 * question, why the Bot stopped, and the box to answer in. A question can run to a paragraph, and a
 * dialog gives it room without stretching the list.
 */
/**
 * A question, answered in the conversation it was asked in: Answer and the row itself open it, where
 * the question waits above the composer. A question with no conversation on record is answered in a
 * dialog instead.
 */
function QuestionBoardRow({ question }: { question: WaitingQuestion }) {
  const navigate = useNavigate();
  const [answering, setAnswering] = useState(false);
  const { channelId } = question;
  const open = () =>
    channelId
      ? navigate({ to: "/channel/$channelId", params: { channelId } })
      : setAnswering(true);
  const dismiss = useMutation(
    dismissPersonQuestionMutationOptions(queryClient),
  );
  return (
    <>
      <BoardRow
        actions={
          <>
            <Button onClick={open} size="sm">
              Answer
            </Button>
            {/* Put it down unanswered: the Bot is not resumed, and nothing is sent to it. */}
            <Button
              aria-label={`Dismiss ${question.question}`}
              disabled={dismiss.isPending}
              onClick={() => dismiss.mutate({ id: question.id })}
              size="icon-sm"
              variant="ghost"
            >
              <IconX />
            </Button>
          </>
        }
        detail={question.why}
        icon={<IconMessageQuestion />}
        meta={[
          dismiss.error ? (
            <span className="text-destructive" key="error" role="alert">
              {failureSaid(dismiss.error)}
            </span>
          ) : null,
        ]}
        onSelect={open}
        title={question.question}
        waiting
      />
      <AnswerDialog
        onOpenChange={setAnswering}
        open={answering}
        question={question}
      />
    </>
  );
}

/** Whether the send shortcut is ⌘ or Ctrl, as the person's keyboard says it. */
const MAC =
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad/.test(navigator.platform);

/**
 * Answering a Bot's question, laid out as a reply: who asked and when, the question itself as the
 * heading with the Bot's reason under it, and one box to answer in with Send in its corner. ⌘↵ or
 * Ctrl↵ sends; Escape or the close button puts it away with nothing sent.
 */
function AnswerDialog({
  question,
  open,
  onOpenChange,
}: {
  question: WaitingQuestion;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [text, setText] = useState("");
  const answer = useMutation(answerPersonQuestionMutationOptions(queryClient));
  const agents = useQuery(agentListQueryOptions());
  const asker = question.conversationBotId ?? question.botId;
  const bot = agents.data?.find((agent) => agent.id === asker);
  const name = bot?.name ?? "Your Bot";
  const ready = text.trim().length > 0 && !answer.isPending;
  const send = () => {
    if (!ready) return;
    answer.mutate(
      { id: question.id, response: text },
      { onSuccess: () => onOpenChange(false) },
    );
  };
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="gap-5 sm:max-w-xl">
        <DialogHeader className="gap-3">
          <div className="flex items-center gap-2 text-muted-foreground text-xs">
            <BotOrb name={name} seed={bot?.avatarSeed || asker} size={20} />
            <span className="font-medium text-foreground">{name}</span>
            <span aria-hidden>·</span>
            <span>asked {relativeTime(question.createdAt)}</span>
          </div>
          <DialogTitle className="whitespace-pre-wrap text-pretty font-medium text-base leading-normal [overflow-wrap:anywhere]">
            {question.question}
          </DialogTitle>
          {question.why ? (
            <DialogDescription className="whitespace-pre-wrap [overflow-wrap:anywhere]">
              {question.why}
            </DialogDescription>
          ) : (
            <DialogDescription className="sr-only">
              {name} stopped until you answer.
            </DialogDescription>
          )}
        </DialogHeader>
        <InputGroup>
          <InputGroupTextarea
            aria-label="Your answer"
            autoFocus
            className="min-h-28"
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                send();
              }
            }}
            placeholder={`Reply to ${name}`}
            value={text}
          />
          <InputGroupAddon align="block-end">
            {answer.error ? (
              <InputGroupText className="text-destructive text-xs" role="alert">
                {failureSaid(answer.error)}
              </InputGroupText>
            ) : (
              <InputGroupText className="gap-1 font-normal text-xs">
                {/* Keys drawn as the Settings shortcuts are, so the glyphs sit centred on the row. */}
                {[MAC ? "⌘" : "Ctrl", "↵"].map((key) => (
                  <kbd
                    className="inline-flex h-5 min-w-5 items-center justify-center rounded-md border bg-muted px-1 font-sans text-xs text-muted-foreground leading-none"
                    key={key}
                  >
                    {key}
                  </kbd>
                ))}
                <span className="ml-0.5">to send</span>
              </InputGroupText>
            )}
            <InputGroupButton
              className="ml-auto"
              disabled={!ready}
              onClick={send}
              size="sm"
              variant="default"
            >
              {answer.isPending ? "Sending…" : "Send answer"}
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The answers to an action waiting on the person, as a board row offers them: Deny and Allow, with
 * Allow for this conversation and Always allow for this Bot in the menu; for a hand-off, Don't do it and I
 * did it myself. The action's own row and the row of a task waiting on it both answer with these.
 */
function RequestAnswers({
  request,
  more = null,
}: {
  request: WaitingRequest;
  /** Menu items of the row it answers on (a task's Mark done and Open), put in this one's menu. */
  more?: ReactNode;
}) {
  const decision = useMutation(decideApprovalMutationOptions(queryClient));
  const words = approvalWords(
    request.action,
    useAppTitleOf((lookup) => approvalWords(request.action, lookup)),
  );
  const handOff = request.action.policy?.behaviour === "hand_off";
  const answerWith = answerProps(decision.isPending, (choice) =>
    decision.mutate({ id: request.id, choice }),
  );
  if (request.interrupt) return <PauseAnswers more={more} request={request} />;
  return (
    <>
      {decision.error ? (
        <span className="text-destructive text-xs" role="alert">
          {failureSaid(decision.error)}
        </span>
      ) : null}
      {handOff ? (
        <>
          <Button {...answerWith("deny")} size="sm" variant="outline">
            Don't do it
          </Button>
          <Button {...answerWith("handled")} size="sm">
            I did it myself
          </Button>
        </>
      ) : (
        <>
          <Button {...answerWith("deny")} size="sm" variant="outline">
            Deny
          </Button>
          <Button {...answerWith("allow_once")} size="sm">
            Allow
          </Button>
          {offersStandingRule(request.action) ? (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    aria-label={`More for ${words.action}`}
                    size="icon-sm"
                    variant="ghost"
                  />
                }
              >
                <IconDots />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className={ROW_MENU_WIDTH}>
                <DropdownMenuItem {...answerWith("allow_conversation")}>
                  {APPROVAL_CHOICES.allow_conversation.label}
                </DropdownMenuItem>
                <DropdownMenuItem {...answerWith("allow_always")}>
                  {APPROVAL_CHOICES.allow_always.label}
                </DropdownMenuItem>
                {more ? (
                  <>
                    <DropdownMenuSeparator />
                    {more}
                  </>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : more ? (
            <RowMenu label={`More for ${words.action}`}>{more}</RowMenu>
          ) : null}
        </>
      )}
      {handOff && more ? (
        <RowMenu label={`More for ${words.action}`}>{more}</RowMenu>
      ) : null}
    </>
  );
}

/**
 * The answers to a Bot's own pause, as a row offers them: the same buttons as an action's where it
 * asks yes or no (Deny and Allow, with a tool call's standing answers in the menu where its policy
 * allows them), only Deny once the Bot stopped waiting, and Answer where it asks for something to
 * fill in, which opens the conversation at its card. A form is filled in on its card, never in a
 * row.
 */
function PauseAnswers({
  request,
  more = null,
}: {
  request: WaitingRequest;
  more?: ReactNode;
}) {
  const decision = useMutation(decideApprovalMutationOptions(queryClient));
  const botName = useBotNames();
  const title = pauseTitle(request, botName(request.action.botId));
  const choices = pauseChoices(request, offersStandingRule(request.action));
  const answerWith = answerProps(decision.isPending, (choice) =>
    decision.mutate({ id: request.id, choice }),
  );
  const menu = (choices ?? []).filter(
    (choice) => choice === "allow_conversation" || choice === "allow_always",
  );
  return (
    <>
      {decision.error ? (
        <span className="text-destructive text-xs" role="alert">
          {failureSaid(decision.error)}
        </span>
      ) : null}
      {choices === null ? (
        <AnswerInConversation request={request} title={title} />
      ) : (
        <>
          {choices.includes("deny") ? (
            <Button {...answerWith("deny")} size="sm" variant="outline">
              {choices.includes("handled") ? "Don't do it" : "Deny"}
            </Button>
          ) : null}
          {choices.includes("handled") ? (
            <Button {...answerWith("handled")} size="sm">
              I did it myself
            </Button>
          ) : null}
          {choices.includes("allow_once") ? (
            <Button {...answerWith("allow_once")} size="sm">
              Allow
            </Button>
          ) : null}
        </>
      )}
      {menu.length > 0 ? (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                aria-label={`More for ${title}`}
                size="icon-sm"
                variant="ghost"
              />
            }
          >
            <IconDots />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className={ROW_MENU_WIDTH}>
            {menu.map((choice) => (
              <DropdownMenuItem key={choice} {...answerWith(choice)}>
                {APPROVAL_CHOICES[choice].label}
              </DropdownMenuItem>
            ))}
            {more ? (
              <>
                <DropdownMenuSeparator />
                {more}
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : more ? (
        <RowMenu label={`More for ${title}`}>{more}</RowMenu>
      ) : null}
    </>
  );
}

/**
 * Answer, for a Bot's pause that asks for something to fill in: opens the conversation it was asked
 * in, where its card waits under the last message. The conversation is found in the person's list
 * by its thread; one not in it opens the Bot's own page, which draws the same card.
 */
function AnswerInConversation({
  request,
  title,
}: {
  request: WaitingRequest;
  title: string;
}) {
  const channels = useInfiniteQuery(channelListQueryOptions());
  const channelId = channels.data?.find(
    (channel) => channel.threadId === request.action.threadId,
  )?.id;
  return (
    <Button
      aria-label={`Answer: ${title}`}
      render={
        channelId ? (
          <Link params={{ channelId }} to="/channel/$channelId" />
        ) : (
          <Link search={{ agent: request.action.botId }} to="/bot" />
        )
      }
      size="sm"
    >
      Answer
    </Button>
  );
}

/**
 * What a Bot said with its pause, a line each, for a row that has room for it, and what it sent
 * with it (`pauseArgs`) in the same lines a tool's arguments show in. `said` false leaves out the
 * words, for a row that shows them already.
 */
function PauseDetails({
  request,
  said = true,
}: {
  request: WaitingRequest;
  said?: boolean;
}) {
  const botName = useBotNames();
  const title = pauseTitle(request, botName(request.action.botId));
  if (request.interrupt && isToolCallPause(request))
    return <ApprovalDetails action={request.action} />;
  const lines = said ? pauseSaid(request, title) : [];
  const args = pauseArgs(request, title);
  if (lines.length === 0 && !args) return null;
  return (
    <div className="flex flex-col gap-2">
      {lines.length > 0 ? (
        <div className="flex flex-col gap-1 text-sm" data-slot="bot-pause-said">
          {lines.map((line) => (
            <p className="whitespace-pre-wrap break-words" key={line}>
              {line}
            </p>
          ))}
        </div>
      ) : null}
      {args ? (
        <ApprovalDetails
          action={{ ...request.action, args, target: null }}
          label="What the Bot sent"
        />
      ) : null}
    </div>
  );
}

/** Why an action waits on the person, in the words its policy gives, for a row's quiet line. */
function requestReason(request: WaitingRequest): ReactNode {
  const { policy } = request.action;
  if (!policy) return null;
  return (
    <span key="why">
      {policy.behaviour === "hand_off" ? "Handed to you: " : ""}
      {policy.reason}
    </span>
  );
}

/**
 * An action on the board: what it wants to do and where, with its answers on the right
 * (`RequestAnswers`). Where it acts and what it would send are always on screen, whole: nobody
 * allows something they were not shown.
 */
function RequestBoardRow({ request }: { request: WaitingRequest }) {
  if (request.interrupt) return <PauseBoardRow request={request} />;
  return <ActionBoardRow request={request} />;
}

/**
 * A Bot's own pause on the board: its question as the title, what the Bot said with it under it,
 * and its answers on the right (`PauseAnswers`).
 */
function PauseBoardRow({ request }: { request: WaitingRequest }) {
  const botName = useBotNames();
  const title = pauseTitle(request, botName(request.action.botId));
  const tool = isToolCallPause(request);
  // What the Bot sent with its question shows open, as a tool's arguments do.
  const sent = tool || pauseArgs(request, title) !== undefined;
  return (
    <BoardRow
      actions={<PauseAnswers request={request} />}
      detail={tool ? null : (pauseSaid(request, title)[0] ?? null)}
      icon={tool ? <IconHandStop /> : <IconMessageQuestion />}
      meta={[requestReason(request)]}
      more={sent ? <PauseDetails request={request} said={false} /> : undefined}
      open={sent}
      title={title}
      waiting
      wholeDetail
    />
  );
}

function ActionBoardRow({ request }: { request: WaitingRequest }) {
  const titleOf = useAppTitleOf((lookup) =>
    approvalPhrase(request.action, undefined, lookup),
  );
  const words = approvalWords(request.action, titleOf);
  /*
   * A share is titled as its card is, who it goes to included: "Hand this to Ledger Bot". Split as
   * an action and its place, it read "Hand this to" over "Ledger Bot".
   */
  const share = shareOf(request.action) !== null;
  const said = share
    ? approvalPhrase(request.action, undefined, titleOf)
    : words.action;
  const action = said.charAt(0).toUpperCase() + said.slice(1);
  return (
    <BoardRow
      actions={<RequestAnswers request={request} />}
      detail={share ? null : words.place}
      icon={<IconHandStop />}
      meta={[requestReason(request)]}
      more={<ApprovalDetails action={request.action} />}
      open
      title={action}
      waiting
      wholeDetail
    />
  );
}

/**
 * Answer, for a question a task waits on, from the board: the dialog with the whole question and
 * the box to answer in, so the person answers without opening the thread. And Dismiss beside it.
 */
function QuestionAnswers({
  question,
  more = null,
}: {
  question: WaitingQuestion;
  /** Menu items of the row it answers on (a task's Mark done and Open), in a menu after Dismiss. */
  more?: ReactNode;
}) {
  const [answering, setAnswering] = useState(false);
  const dismiss = useMutation(
    dismissPersonQuestionMutationOptions(queryClient),
  );
  return (
    <>
      {dismiss.error ? (
        <span className="text-destructive text-xs" role="alert">
          {failureSaid(dismiss.error)}
        </span>
      ) : null}
      <Button onClick={() => setAnswering(true)} size="sm">
        Answer
      </Button>
      <Button
        aria-label={`Dismiss ${question.question}`}
        disabled={dismiss.isPending}
        onClick={() => dismiss.mutate({ id: question.id })}
        size="icon-sm"
        variant="ghost"
      >
        <IconX />
      </Button>
      {more ? (
        <RowMenu label={`More for ${question.question}`}>{more}</RowMenu>
      ) : null}
      <AnswerDialog
        onOpenChange={setAnswering}
        open={answering}
        question={question}
      />
    </>
  );
}

/**
 * What a task's row on the board answers with: the controls of the wait it stands for. A question or
 * an action waiting in a task's own conversation is listed once, as the task's row, and that row
 * carries its answers, so the person answers it there without opening the thread.
 */
export type HeldAnswer = {
  /** Given the row's folded menu items, or null while they are buttons on the row. */
  actions: (more: ReactNode | null) => ReactNode;
  meta: ReactNode[];
  more?: ReactNode;
};

/**
 * For each task, the wait inside its conversation and how its row answers it, or undefined when
 * nothing waits there. An action waiting is answered first, since the task cannot go on without it;
 * then a question.
 */
export function useHeldAnswers(): (task: {
  channelId: string;
  threadId: string | null;
}) => HeldAnswer | undefined {
  const waiting = useWaiting(undefined);
  return (task) => {
    const request = task.threadId
      ? waiting.pending.find(
          (pending) => pending.action.threadId === task.threadId,
        )
      : undefined;
    if (request)
      return {
        actions: (more) => <RequestAnswers more={more} request={request} />,
        meta: [requestReason(request)],
        more: request.interrupt ? (
          <PauseDetails request={request} />
        ) : (
          <ApprovalDetails action={request.action} />
        ),
      };
    const question = waiting.questions.find(
      (asked) =>
        asked.channelId === task.channelId ||
        (task.threadId !== null && asked.threadId === task.threadId),
    );
    if (question)
      return {
        actions: (more) => <QuestionAnswers more={more} question={question} />,
        meta: question.why ? [<span key="why">{question.why}</span>] : [],
      };
    return undefined;
  };
}

/**
 * The waiting questions and actions as rows, questions first, for a card that may hold more. One
 * held by a task (`heldByTask`) is left to that task's own row.
 */
export function useWaitingRows(
  agentId: string | undefined,
  heldByTask: (where: WaitingWhere) => boolean = () => false,
) {
  const waiting = useWaiting(agentId);
  const botName = useBotNames();
  return {
    error: waiting.error,
    rows: [
      ...waiting.questions
        .filter(
          (question) =>
            !heldByTask({
              channelId: question.channelId,
              threadId: question.threadId,
            }),
        )
        .map((question) => (
          <QuestionRow
            botName={botName(question.botId)}
            key={`question-${question.id}`}
            question={question}
          />
        )),
      ...waiting.pending
        .filter((request) => !heldByTask({ threadId: request.action.threadId }))
        .map((request) => (
          <RequestRow
            botName={botName(request.action.botId)}
            key={`request-${request.id}`}
            request={request}
          />
        )),
    ],
  };
}

/**
 * Questions and actions waiting on the person, one row each, decided where it is shown: the answer
 * box and the decision buttons sit on the row's own footer line. Given a Bot, only that Bot's. The
 * same requests the conversation draws inline, so a decision made in either place is the one
 * decision.
 */
export function WaitingForYou({
  agentId,
  heldByTask,
}: {
  agentId?: string;
  /** Leaves out what waits inside a task, for a list that shows the task itself. */
  heldByTask?: (where: WaitingWhere) => boolean;
}) {
  const { error, rows } = useWaitingRows(agentId, heldByTask);
  return (
    <>
      {error ? (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {failureSaid(error)}
        </p>
      ) : null}
      {rows.length > 0 ? (
        <PageRows>
          {rows.map((row, index) => (
            <Fragment key={row.key}>
              {index > 0 ? <Separator /> : null}
              {row}
            </Fragment>
          ))}
        </PageRows>
      ) : null}
    </>
  );
}
