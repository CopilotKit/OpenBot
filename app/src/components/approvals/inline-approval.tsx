import { stopIfReadOnly } from "@/lib/licence/read-only";
import { useCopilotChatConfiguration } from "@copilotkit/react-core/v2";
import { answeredWords, choiceWords } from "@openbot/shared/approval-choices";
import { offeredChoices } from "@openbot/shared/standing-rule";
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
  useRef,
  useState,
} from "react";
import {
  ActionDetails,
  CommandPreview,
  commandOf,
  ShareItem,
} from "@/components/approvals/action-details";
import { ApprovalPictures } from "@/components/approvals/approval-pictures";
import { ShareText, shareOf } from "@/components/approvals/share-details";
import { commentApprovalBodyFor } from "@/components/artifacts/comments/comment-approval-body";
import { ToolLine } from "@/components/channels/tool-line";
import { DecisionCard } from "@/components/decisions/decision-card";
import type { Tone } from "@/components/gallery/frame";
import { ProposedChange } from "@/components/settings-tools/change-tense";
import {
  SettingsChangeRows,
  settingsChangeOf,
} from "@/components/settings-tools/settings-change-card";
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
import { noteAnswered } from "@/lib/computers/activity";
import { LeftSaidUnderTurn } from "@/lib/copilot/left-said-under-turn";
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
 * What each answer is called and does comes from the one place every surface reads them
 * (shared/approval-choices.ts `choiceWords`), each naming how far it reaches as the server saves it.
 */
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
function useRequestsHere(): ApprovalRequest[] {
  const inbox = useQuery(approvalQueueOptions());
  // The conversation this is drawn in, where it is drawn in one.
  const threadId = useCopilotChatConfiguration()?.threadId;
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

export function InlineApproval({
  toolCallId,
  fallback,
}: {
  toolCallId?: string;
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
  const decision = useMutation({
    mutationFn: (choice: ApprovalDecision) =>
      decideApproval(request?.id ?? "", choice),
    /*
     * Answered once the server says so, and not a refetch later: the server's answer goes into the
     * lists the card is drawn from, and they are read again behind the screen.
     */
    onSuccess: (answer, choice) => {
      setAnswered(choice);
      // Answered here, so the step's entry in Activity says when, even on a page opened after it was asked.
      if (toolCallId) noteAnswered(toolCallId);
      if (request) markDecided(cache, request.id, answer);
    },
  });
  const request = toolCallId
    ? requests.find((candidate) => candidate.action.toolCallId === toolCallId)
    : undefined;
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
  // Exactly the answers the server takes on it, in its order (`offeredChoices`).
  const choices: ApprovalDecision[] = request ? offeredChoices(request) : [];
  // A link's card allows its website, and says which (`choiceWords`).
  const site = request?.action.policy?.site;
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
    request ? approvalPhrase(request.action, whose, lookup) : "",
  );
  const title = request ? approvalPhrase(request.action, whose, titleOf) : "";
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
  const caption = request
    ? // A share says what it shares, with whom and why, before any rule's reason (shared/tool-name.ts).
      (share?.caption ??
      request.action.policy?.reason ??
      (handOff ? "This one is yours to do." : undefined))
    : undefined;
  // The Bot an Always allow is saved for, by name: a conversation can hold more than one.
  const botName = useBotNames();
  const named = request ? botName(request.action.botId) : "";
  const doneWords = (choice: ApprovalDecision) => ({
    label: answeredWords(choice, named === GONE_BOT ? undefined : named, site),
    tone: TONE[choice],
  });
  // What the person answered, once the inbox no longer has it waiting; a rule's own answer has none.
  const said =
    request && !pending && request.decision
      ? doneWords(request.decision)
      : undefined;
  // What the person needs to decide, under the heading.
  const words = !request ? null : change && ownBody ? (
    // Waiting on the person: every part of the body words the change as one to come.
    <ProposedChange>
      <ownBody.Body
        args={(request.action.args as Record<string, unknown> | null) ?? {}}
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
      <ShareText files={share.files} forBot={share.forBot} text={share.text} />
    </div>
  ) : commandOf(request.action) ? (
    <CommandPreview command={commandOf(request.action) ?? ""} />
  ) : isAppToolAction(request.action) ? (
    <ActionDetails
      args={request.action.args}
      item={approvalItemOf(request.action.target)}
      pictures={request.action.pictures}
    />
  ) : null;
  // The screenshots it sends, above the words: what is under them may be folded, and they never are.
  const pictures = request?.action.pictures?.length ? (
    <ApprovalPictures request={request} />
  ) : null;
  const details = pictures ? (
    <div className="space-y-2">
      {pictures}
      {words}
    </div>
  ) : (
    words
  );
  return (
    <>
      {/* The card leaves by folding away; what is left behind is the answer's line and the tool's own. */}
      <AnimatePresence initial={false}>
        {pending && request ? (
          <motion.section
            aria-label="Waiting for your approval"
            // What Review on Needs you lands on and marks (lib/channels/show-in-chat.ts).
            data-approval-id={request.id}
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
              onSubmit={(value) => {
                // Any answer but no sends the Bot on with its work.
                if (value !== "deny" && stopIfReadOnly()) return;
                decision.mutate(value as ApprovalDecision);
              }}
              options={choices.map((choice) => ({
                value: choice,
                label:
                  handOff && choice === "deny"
                    ? "Don't do it"
                    : choiceWords(choice, site).label,
                description: choiceWords(choice, site, request?.action)
                  .description,
              }))}
              submitting={decision.isPending}
              title={heading}
            >
              {details}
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
          {pictures}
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
  const ids = (inbox.data?.requests ?? []).flatMap((request) =>
    request.status === "pending" &&
    request.action.threadId === threadId &&
    request.action.toolCallId
      ? [request.action.toolCallId]
      : [],
  );
  if (ids.length === 0) return null;
  return (
    <div className="space-y-2">
      {ids.map((id) => (
        <InlineApproval key={id} toolCallId={id} fallback={null} />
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
