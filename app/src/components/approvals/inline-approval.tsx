import { useCopilotChatConfiguration } from "@copilotkit/react-core/v2";
import {
  APPROVAL_CHOICES,
  answeredWords,
} from "@openbot/shared/approval-choices";
import { offersStandingRule } from "@openbot/shared/standing-rule";
import {
  approvalItemOf,
  approvalPhrase,
  isAppToolAction,
} from "@openbot/shared/tool-name";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActionDetails,
  CommandPreview,
  commandOf,
  ShareItem,
} from "@/components/approvals/action-details";
import { LeftSaidUnderTurn } from "@/lib/copilot/left-said-under-turn";
import { ShareText, shareOf } from "@/components/approvals/share-details";
import { commentApprovalBodyFor } from "@/components/artifacts/comments/comment-approval-body";
import type { AnchoredPause } from "@/components/channels/pause-anchors";
import { ToolLine } from "@/components/channels/tool-line";
import { BotPauseForm } from "@/components/approvals/bot-pause-form";
import {
  type DecisionAnswer,
  DecisionCard,
} from "@/components/decisions/decision-card";
import type { Tone } from "@/components/gallery/frame";
import {
  SettingsChangeRows,
  settingsChangeOf,
} from "@/components/settings-tools/settings-change-card";
import { ProposedChange } from "@/components/settings-tools/change-tense";
import { settingsApprovalBodyFor } from "@/components/settings-tools/settings-tool-card";
import { GONE_BOT, useBotNames } from "@/lib/agents/bot-names";
import { useAppTitleOf } from "@/lib/apps/app-titles";
import {
  type ApprovalDecision,
  type ApprovalRequest,
  approvalQueueOptions,
  conversationApprovalsQueryOptions,
  decideApproval,
  markDecided,
} from "@/lib/approvals";
import {
  answerSummary,
  type FormValues,
  initialValues,
  isToolCallPause,
  type PauseAsk,
  pauseAsk,
  pauseChoices,
  pauseExpired,
  pauseOf,
  pauseProblems,
  pauseResponse,
  pauseArgs,
  pauseSaid,
  pauseTitle,
} from "@/lib/bot-pause";
import { noteAnswered } from "@/lib/computers/activity";
import { failureSaid } from "@/lib/load-failure";
import { EASE_OUT } from "@/lib/motion";

/**
 * Whether a waiting approval's card is drawn somewhere else on this page, so a step's own line keeps
 * its place while it waits: a shared conversation draws it above the message box, and only for the
 * person who asked (`SharedWaits`), and a group sends the person to the Bot's page. Drawn in the line
 * too, the person who asked saw the same card twice. What they answered is still said in the line.
 */
export const PendingCardsElsewhere = createContext(false);

/**
 * A pending approval, drawn in the conversation where the action it holds would have been.
 *
 * The same request as the Approvals page, read from the same owner-scoped inbox, so a decision made
 * in either place is the one decision. Once decided the server runs the action exactly once and
 * continues the conversation, and this gives the line back to the tool's own renderer.
 *
 * THE ANSWER STAYS IN THE CONVERSATION. Decided, the card folds into one line saying what the person
 * answered ("Allowed once: Click Submit"), which opens to the card as it was answered, as a Bot's
 * work folds (`ToolLine`). It used to fold away altogether, so scrolling back, or opening the
 * conversation again, nothing said a Bot had asked or what the person said; only Activity did.
 * However old the conversation is: its own approvals are read too (`useRequestsHere`).
 */
/**
 * What each answer is called and does, from the one place every surface reads them
 * (shared/approval-choices.ts), each naming how far it reaches as the server saves it.
 */
const CHOICE_WORDS = APPROVAL_CHOICES;
const TONE: Record<ApprovalDecision, Tone> = {
  allow_once: "positive",
  allow_conversation: "positive",
  allow_always: "positive",
  deny: "negative",
  handled: "positive",
};

/**
 * The requests a conversation's cards and answered lines are drawn from: the inbox, and the
 * conversation's own list.
 *
 * The inbox is read again when the server says it changed, so a decision made on the Approvals page
 * shows here too, but it keeps only the person's last hundred, across every conversation. In an older
 * conversation those were all elsewhere and its answered lines never showed. The conversation's own
 * list reaches back past them. Where both hold a request, the inbox's copy is the newer.
 */
function useRequestsHere(thread?: string): ApprovalRequest[] {
  const inbox = useQuery(approvalQueueOptions());
  // The conversation this is drawn in, where it is drawn in one, or the one named.
  const configured = useCopilotChatConfiguration()?.threadId;
  const threadId = thread ?? configured;
  const here = useQuery({
    ...conversationApprovalsQueryOptions(threadId ?? ""),
    enabled: Boolean(threadId),
  });
  const recent = inbox.data?.requests ?? [];
  const known = new Set(recent.map((request) => request.id));
  return [
    ...recent,
    ...(here.data ?? []).filter((request) => !known.has(request.id)),
  ];
}

/** What a Bot's pause offers in place of the shared words, where its answer is not an approval. */
const PAUSE_WORDS = {
  answer: {
    label: "Send answer",
    description: "The Bot goes on with what you filled in.",
  },
  skip: {
    label: "Don't answer",
    description: "The Bot is told you didn't answer, and goes on without it.",
  },
  late: {
    label: "Deny",
    description:
      "The Bot stopped waiting for this answer. The conversation goes on without it.",
  },
  unreadable: {
    label: "Don't answer",
    description:
      "OpenBot can't show the form the Bot asked for. The conversation goes on without it.",
  },
} as const;

/** Now, read again when a Bot's pause runs out of time, so its card offers only Deny from then on. */
function useNowUntil(at: string | undefined): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!at) return;
    const wait = new Date(at).getTime() - Date.now();
    if (!Number.isFinite(wait) || wait <= 0) return;
    // A timer runs at most about 24 days; a pause that long is read again on the next render.
    const timer = setTimeout(
      () => setNow(new Date()),
      Math.min(wait + 50, 2_000_000_000),
    );
    return () => clearTimeout(timer);
  }, [at]);
  return now;
}

export function InlineApproval({
  toolCallId,
  requestId,
  fallback,
}: {
  toolCallId?: string;
  /**
   * The request itself, for one with no tool call to stand at: a Bot's pause to confirm something or
   * to ask for an answer, drawn where the turn ended (`BotPauses`).
   */
  requestId?: string;
  fallback: ReactNode;
}) {
  const cache = useQueryClient();
  const requests = useRequestsHere();
  const reduceMotion = useReducedMotion();
  // The call whose `left` sentence the turn's own notice says, under the turn (left-said-under-turn.ts).
  const leftSaidUnderTurn = useContext(LeftSaidUnderTurn);
  /*
   * The answer given here: the card folds into it at once, and then, when the inbox says the request
   * is no longer pending, folds away and gives the line back to the tool's own renderer, which says
   * what came of it.
   */
  const [answered, setAnswered] = useState<ApprovalDecision | null>(null);
  // What the person filled in, for a Bot's pause that asks for an answer, and what is wrong with it.
  const [values, setValues] = useState<FormValues | null>(null);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [summary, setSummary] = useState<string | null>(null);
  const decision = useMutation({
    mutationFn: ({
      choice,
      response,
    }: {
      choice: ApprovalDecision;
      response?: unknown;
    }) => decideApproval(request?.id ?? "", choice, response),
    /*
     * Answered once the server says so, and not a refetch later: the server's answer goes into the
     * lists the card is drawn from, and they are read again behind the screen.
     */
    onSuccess: (answer, { choice }) => {
      setAnswered(choice);
      // Answered here, so the step's entry in Activity says when, even on a page opened after it was asked.
      if (toolCallId) noteAnswered(toolCallId);
      if (request) markDecided(cache, request.id, answer);
    },
  });
  const request = requestId
    ? requests.find((candidate) => candidate.id === requestId)
    : toolCallId
      ? requests.find((candidate) => candidate.action.toolCallId === toolCallId)
      : undefined;
  // A Bot's own pause, held as this approval: what it asks, and the form of its answer.
  const pause = request ? pauseOf(request) : undefined;
  const now = useNowUntil(pause?.expiresAt);
  const late = pause ? pauseExpired(pause, now) : false;
  const ask: PauseAsk | null = pause ? pauseAsk(pause) : null;
  const form = ask?.kind === "form" && !late ? ask : null;
  const filled = form ? (values ?? initialValues(form.fields)) : {};
  const elsewhere = useContext(PendingCardsElsewhere);
  // Its card drawn elsewhere on the page (`PendingCardsElsewhere`): the line stays the step's own.
  const pending = request?.status === "pending" && !elsewhere;
  /*
   * ASKED AGAIN, SO ANSWERED AGAIN. The server puts a request it could not carry out back in front of
   * the person (the answer ran out before it was used, or what it changes moved since), and the
   * caption says why. The answer given here was to the card as it was then, so it no longer stands:
   * once the request has left waiting and comes back to it, the card offers its choices again.
   * FOUND IN THE SETTINGS MCP V4 END-TO-END RUN: the card came back saying "Allowed once" with
   * nothing to press, the Bot never replied, and "1 thing needs you" stayed until a reload.
   */
  const leftWaiting = useRef(false);
  useEffect(() => {
    if (!answered) {
      leftWaiting.current = false;
      return;
    }
    if (!pending) {
      leftWaiting.current = true;
      return;
    }
    if (leftWaiting.current) {
      leftWaiting.current = false;
      setAnswered(null);
    }
  }, [answered, pending]);
  const handOff = request?.action.policy?.behaviour === "hand_off";
  const choices: ApprovalDecision[] = !request
    ? []
    : pause
      ? // A pause that asks for an answer is sent with Send answer, or let go with Don't answer.
        (pauseChoices(request, offersStandingRule(request.action), now) ?? [
          "allow_once",
          "deny",
        ])
      : handOff
        ? ["handled", "deny"]
        : [
            "allow_once",
            ...(offersStandingRule(request.action)
              ? (["allow_conversation", "allow_always"] as ApprovalDecision[])
              : []),
            "deny",
          ];
  /** A choice's words: the shared ones, or a pause's own where its answer is not an approval. */
  const wordsFor = (choice: ApprovalDecision) =>
    late && choice === "deny"
      ? PAUSE_WORDS.late
      : form
        ? choice === "deny"
          ? PAUSE_WORDS.skip
          : PAUSE_WORDS.answer
        : ask?.kind === "unreadable" && choice === "deny"
          ? PAUSE_WORDS.unreadable
          : handOff && choice === "deny"
            ? { ...CHOICE_WORDS.deny, label: "Don't do it" }
            : CHOICE_WORDS[choice];
  /*
   * Whose computer, by the Bot's own name: the heading has no subject, so "its computer" read as the
   * person's own or some other one (dogfooding, 16 Dec 2026). "The Bot" while the name is loading,
   * and for a Bot no longer here.
   */
  const ownName = useBotNames({ whose: false });
  const own = request ? ownName(request.action.botId) : "";
  const whose = own && own !== GONE_BOT ? own : "the Bot";
  // In the words the step and Activity use for the same action: "Save a file todo.txt in share".
  const titleOf = useAppTitleOf((lookup) =>
    request
      ? approvalPhrase(request.action, whose, lookup, request.interrupt)
      : "",
  );
  const title = !request
    ? ""
    : pause
      ? pauseTitle(request, whose)
      : approvalPhrase(request.action, whose, titleOf);
  // A share shows who reads it and what it would send, so the person sees what leaves the conversation.
  const share = request ? shareOf(request.action) : null;
  // A change to OpenBot's settings shows its before, after and who it reaches while it waits.
  const change = settingsChangeOf(
    (request?.action.target as { change?: unknown } | undefined)?.change,
  );
  // A settings tool, or a comment a Bot would write, may draw its own body; the shared rows otherwise.
  const ownBody = request
    ? (settingsApprovalBodyFor(request.action.toolRef) ??
      commentApprovalBodyFor(request.action.toolRef))
    : null;
  const heading = title.charAt(0).toUpperCase() + title.slice(1);
  const caption = !request
    ? undefined
    : late
      ? "The Bot stopped taking an answer to this."
      : (request.action.policy?.reason ??
        share?.caption ??
        (handOff ? "This one is yours to do." : undefined));
  // The Bot an Always allow is saved for, by name: a conversation can hold more than one.
  const botName = useBotNames();
  const named = request ? botName(request.action.botId) : "";
  // A pause asked for an answer: it was answered, or not, rather than allowed or denied.
  const asksAnswer = ask?.kind === "form" || ask?.kind === "unreadable";
  const doneWords = (choice: ApprovalDecision): DecisionAnswer =>
    asksAnswer
      ? choice === "deny"
        ? { label: "Not answered", tone: "neutral", unchosen: true }
        : {
            label: "Answered",
            tone: "positive",
            ...(summary ? { choice: summary } : {}),
          }
      : {
          label: answeredWords(choice, named === GONE_BOT ? undefined : named),
          tone: TONE[choice],
        };
  /*
   * Answer the card. A pause's form is checked against the Bot's schema first, and stays open saying
   * what to fix where it doesn't fit; the server checks it again.
   */
  const submit = (choice: ApprovalDecision) => {
    if (form && pause && choice === "allow_once") {
      const wrong = pauseProblems(pause, form, filled);
      setProblems(wrong);
      if (Object.keys(wrong).length > 0) return;
      setSummary(answerSummary(form, filled));
      decision.mutate({ choice, response: pauseResponse(form, filled) });
      return;
    }
    decision.mutate({ choice });
  };
  // What the Bot said with its pause, and, for a tool call, what it would be run with.
  const pauseBody =
    request && pause ? (
      <div className="flex flex-col gap-3">
        {pauseSaid(request, heading).map((line) => (
          <p
            className="whitespace-pre-wrap break-words text-sm"
            data-slot="bot-pause-said"
            key={line}
          >
            {line}
          </p>
        ))}
        {/* A tool call's arguments, or what the Bot sent with any other pause: never as JSON. */}
        {isToolCallPause(request) ? (
          <ActionDetails args={request.action.args} />
        ) : (
          <ActionDetails args={pauseArgs(request, heading)} />
        )}
        {form ? (
          <BotPauseForm
            disabled={decision.isPending}
            fields={form.fields}
            label={heading}
            onChange={(name, value) => {
              setValues({ ...filled, [name]: value });
              setProblems(({ [name]: _fixed, ...rest }) => rest);
            }}
            onSend={() => submit("allow_once")}
            problems={problems}
            values={filled}
          />
        ) : null}
      </div>
    ) : null;
  // What the person answered, once the inbox no longer has it waiting; a rule's own answer has none.
  const said =
    request && !pending && request.decision
      ? doneWords(request.decision)
      : undefined;
  return (
    <>
      {/* The card leaves by folding away; what is left behind is the answer's line and the tool's own. */}
      <AnimatePresence initial={false}>
        {pending && request ? (
          <motion.section
            aria-label="Waiting for your approval"
            exit={{ height: 0, opacity: 0 }}
            key="approval"
            style={{ overflow: "hidden" }}
            transition={{
              duration: reduceMotion ? 0 : 0.22,
              ease: EASE_OUT,
            }}
          >
            <DecisionCard
              answer={answered ? doneWords(answered) : undefined}
              caption={caption}
              error={decision.error}
              // Drawn again when its choices change (a pause running out of time), so none is stale.
              key={choices.join(" ")}
              onSubmit={(value) => submit(value as ApprovalDecision)}
              options={choices.map((choice) => ({
                value: choice,
                label: wordsFor(choice).label,
                description: wordsFor(choice).description,
              }))}
              submitting={decision.isPending}
              title={heading}
              {...(late
                ? {
                    waitingBadge: {
                      label: "Too late to answer",
                      tone: "neutral",
                    },
                  }
                : {})}
            >
              {pauseBody ? (
                pauseBody
              ) : change && ownBody ? (
                // Waiting on the person: every part of the body words the change as one to come.
                <ProposedChange>
                  <ownBody.Body
                    args={
                      (request.action.args as Record<string, unknown> | null) ??
                      {}
                    }
                    change={change}
                    tool={ownBody.tool}
                  />
                </ProposedChange>
              ) : change ? (
                <div className="flex flex-col gap-2">
                  <p className="text-sm">{change.summary}</p>
                  <SettingsChangeRows change={change} state="waiting" />
                </div>
              ) : share?.text || share?.files.length ? (
                <div className="space-y-2">
                  <ShareItem target={request.action.target} />
                  <ShareText files={share.files} text={share.text} />
                </div>
              ) : commandOf(request.action) ? (
                <CommandPreview command={commandOf(request.action) ?? ""} />
              ) : isAppToolAction(request.action) ? (
                <ActionDetails
                  args={request.action.args}
                  item={approvalItemOf(request.action.target)}
                />
              ) : null}
            </DecisionCard>
          </motion.section>
        ) : null}
      </AnimatePresence>
      {said && request ? (
        <ToolLine
          bare
          detail={heading}
          label={`${said.label}:`}
          openKey={`approval:${request.id}`}
        >
          {/* The card as it was answered: what was asked, why, and the answer in place of the choices. */}
          <DecisionCard
            answer={said}
            caption={caption}
            onSubmit={() => {}}
            options={[]}
            title={heading}
          />
        </ToolLine>
      ) : null}
      {pending ? null : fallback}
      {/*
        The conversation could not be carried on after this was decided, so the step above never got
        its result and would say "Send message…" for good. What came of it is said here, from the
        request itself, which is the one place that still knows. Not while the turn's own notice
        says the same sentence under the turn: once is enough.
      */}
      {request?.left && request.action.toolCallId !== leftSaidUnderTurn ? (
        <p
          className={
            request.left.done
              ? "mt-1 text-muted-foreground text-sm"
              : "mt-1 text-destructive text-sm"
          }
          data-testid="approval-left"
          role={request.left.done ? "status" : "alert"}
        >
          {failureSaid(request.left)}
        </p>
      ) : null}
    </>
  );
}

/**
 * Every approval a conversation is waiting on, for a surface drawn over that conversation: the
 * Computer or the Bot's profile in a sheet on a narrow window covers the cards in the transcript, so
 * the sheet draws them too. The same card, from the same inbox, so answering either answers both.
 */
export function ConversationApprovals({ threadId }: { threadId: string }) {
  const inbox = useQuery(approvalQueueOptions());
  const waiting = (inbox.data?.requests ?? []).filter(
    (request) =>
      request.status === "pending" && request.action.threadId === threadId,
  );
  // A Bot's pause with no tool call to stand at is drawn by its own id (`BotPauses`).
  const cards = waiting.flatMap(
    (request): { key: string; toolCallId?: string; requestId?: string }[] =>
      request.action.toolCallId
        ? [
            {
              key: request.action.toolCallId,
              toolCallId: request.action.toolCallId,
            },
          ]
        : request.interrupt
          ? [{ key: request.id, requestId: request.id }]
          : [],
  );
  if (cards.length === 0) return null;
  return (
    <div className="space-y-2">
      {cards.map(({ key, ...card }) => (
        <InlineApproval key={key} {...card} fallback={null} />
      ))}
    </div>
  );
}

/**
 * A Bot's pauses that stand at no tool call (a confirmation, a question to fill in), drawn where the
 * turn ended: under the conversation's last message, above the message box, where the notice for a
 * pause the server doesn't hold was drawn (`BotApprovalNotice`). The same card as any approval, from
 * the same requests, so answering it here or in Needs you is the one decision, and a reload draws
 * it again from the server's list.
 *
 * Answered here, its card folds into the answer and stays while the server carries the conversation
 * on; once that turn is over (`completed`), the Bot's reply says what came of it.
 */
export function BotPauses({
  threadId,
  anchored = () => false,
}: {
  threadId: string;
  /**
   * Whether the transcript holds the message a pause names (`afterMessageId`): it draws that pause
   * there, answered or not (`AnchoredPauses`), and this leaves it alone.
   */
  anchored?: (afterMessageId: string | undefined) => boolean;
}) {
  const requests = useRequestsHere(threadId);
  const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set());
  const asked = requests.filter(
    (request) =>
      request.interrupt &&
      !request.action.toolCallId &&
      request.action.threadId === threadId &&
      !anchored(request.interrupt.afterMessageId),
  );
  const waiting = asked.filter((request) => request.status === "pending");
  useEffect(() => {
    if (waiting.every((request) => seen.has(request.id))) return;
    setSeen(
      (known) => new Set([...known, ...waiting.map((request) => request.id)]),
    );
  }, [waiting, seen]);
  const shown = asked.filter(
    (request) =>
      request.status === "pending" ||
      (seen.has(request.id) && request.status !== "completed"),
  );
  if (shown.length === 0) return null;
  /*
   * The transcript's card width, though drawn over the message box: the box's column is 2rem wider
   * (`ComposerColumn`), and a card here sat 16px wider each side than the same card in the transcript.
   */
  return (
    <div
      className="mx-auto flex w-full max-w-[calc(var(--container-3xl)-2rem)] flex-col gap-2"
      data-slot="bot-pauses"
    >
      {shown.map((request) => (
        <InlineApproval
          fallback={null}
          key={request.id}
          requestId={request.id}
        />
      ))}
    </div>
  );
}

/**
 * The conversation's pauses that name the message they followed (`afterMessageId`), waiting or
 * answered, for the transcript to draw each right after that message (`pauseRowsOf`), as an answered
 * tool approval stays at its call. Read from the conversation's own approvals, which keep the ones
 * already decided, so a pause answered before the page was opened is still drawn, folded with its
 * answer.
 */
export function useAnchoredPauses(
  threadId: string | undefined,
): readonly AnchoredPause[] {
  const requests = useRequestsHere(threadId);
  const pauses = threadId
    ? requests.flatMap((request) =>
        request.interrupt?.afterMessageId &&
        !request.action.toolCallId &&
        request.action.threadId === threadId
          ? [
              {
                id: request.id,
                afterMessageId: request.interrupt.afterMessageId,
              },
            ]
          : [],
      )
    : [];
  /*
   * The same list keeps its identity across refetches: the transcript it is handed to redraws on a
   * new one, and the approvals are read again every few seconds while a pause waits.
   */
  const key = pauses
    .map((pause) => `${pause.id}@${pause.afterMessageId}`)
    .join(" ");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` spells out `pauses`.
  return useMemo(() => pauses, [key]);
}

/** The pauses drawn under one row of the transcript, in the order they were asked. */
export function AnchoredPauses({ ids }: { ids: readonly string[] }) {
  return (
    <div className="flex flex-col gap-2" data-slot="bot-pauses">
      {ids.map((id) => (
        <InlineApproval fallback={null} key={id} requestId={id} />
      ))}
    </div>
  );
}

/**
 * The pending approvals for a group of tool calls, for a transcript that draws those calls itself
 * rather than through each tool's renderer: the browser-activity group folds every click and field
 * into one collapsed line, so a card inside a step would never be seen. Drawn beside the group,
 * outside the fold, one card per waiting call and one line per answered one; nothing at all when
 * none was asked about.
 */
export function PendingApprovals({
  toolCallIds,
}: {
  toolCallIds: readonly string[];
}) {
  const requests = useRequestsHere();
  // A waiting card drawn elsewhere on the page has nothing to draw beside the group.
  const elsewhere = useContext(PendingCardsElsewhere);
  /*
   * And one already decided: the person's answer is said beside the group as its own line, since the
   * folded line ("Used Slack") says nothing of what they were asked or what they said. One whose
   * conversation could not be carried on after it was decided (`left`) says what came of it too.
   */
  const asked = requests.filter(
    (request) =>
      request.action.toolCallId &&
      ((request.status === "pending" && !elsewhere) ||
        request.decision ||
        request.left),
  );
  const ids = toolCallIds.filter((id) =>
    asked.some((request) => request.action.toolCallId === id),
  );
  if (ids.length === 0) return null;
  // Answers alone sit under the group as its next lines; a card waiting stands apart from it.
  const cards = asked.some(
    (request) =>
      ids.includes(request.action.toolCallId ?? "") &&
      ((request.status === "pending" && !elsewhere) || request.left),
  );
  return (
    <div className={cards ? "mt-2 space-y-2" : undefined}>
      {ids.map((id) => (
        <InlineApproval key={id} toolCallId={id} fallback={null} />
      ))}
    </div>
  );
}
