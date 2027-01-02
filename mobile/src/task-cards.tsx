import { router } from "expo-router";
import { Button } from "heroui-native/button";
import { TextArea } from "heroui-native/text-area";
import { TextField } from "heroui-native/text-field";
import { useState } from "react";
import { View } from "react-native";
import { type ApprovalInbox, ME, ORGANIZATION_ID } from "./api";
import {
  decideApproval,
  respondToQuestion,
} from "./api/generated/approvals/approvals";
import type { TaskListEntry } from "./api/generated/model";
import { answerPausedRun } from "./api/generated/tasks/tasks";
import { ApiError } from "./api/request";
import { ChangeRows } from "./approval-change-rows";
import { ShareText } from "./approval-lines";
import { ApprovalPictures } from "./approval-pictures";
import {
  actionDetails,
  approvalCaption,
  approvalChange,
  approvalChoices,
  approvalShareText,
  approvalTitle,
  decisionLabel,
  isShare,
  type PhoneDecision,
  shareForBot,
} from "./approval-words";
import { Text } from "./components";
import { BotMarkdown } from "./components/bot-markdown";
import { leadOf, plainMarkdown } from "./plain-markdown";
import {
  isPauseVerdict,
  PAUSE_ANSWERS,
  PAUSE_ORDER,
  type PauseChoice,
  pausedAfter,
  pausedOutcomeOf,
  pausedOutcomeSaid,
} from "./run-paused";
import { answerSaid } from "./unsent";

/**
 * The cards a person answers what waits on them with: an approval, a question, and a run paused at its limit, and
 * one the server lists in its own words. Drawn on Tasks (app/approvals.tsx), each beside its Bot's orb, and in an
 * Inbox row's review (./inbox/review.tsx), under the row. One card, wherever it is answered.
 */

export type Approval = NonNullable<ApprovalInbox["requests"]>[number];
export type Question = ApprovalInbox["questions"][number];
type PausedRun = NonNullable<TaskListEntry["pausedRun"]>;
/** What a card says of an entry in the server's own words. */
type Said = Pick<TaskListEntry, "title" | "detail"> &
  Partial<Pick<TaskListEntry, "conversationId" | "bots">>;

/** What the cards share while one is answered: which is on its way, typed answers, and a paused run's outcome. */
export type Answering = ReturnType<typeof useAnswering>;

/**
 * The answering of every card on a screen. `refreshApprovals` reads approvals and questions again once one is
 * answered; `refreshList` reads the server's list again once a paused run is.
 */
export function useAnswering({
  refreshApprovals,
  refreshList,
}: {
  refreshApprovals: () => Promise<unknown>;
  refreshList: () => Promise<unknown>;
}) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  // What each paused run answered here says, by its id, until the list read again drops it.
  const [pausedSaid, setPausedSaid] = useState<Record<string, string>>({});

  async function decide(id: string, decision: PhoneDecision) {
    setBusy(id);
    setError("");
    try {
      await decideApproval(ORGANIZATION_ID, ME, id, { decision });
      await refreshApprovals();
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Could not save your decision.",
      );
    } finally {
      setBusy("");
    }
  }
  /**
   * Keep going or Stop here for a run paused at its limit (answerPausedRun). Its answer, or that it was answered
   * already or can't carry on, is said on its entry until the list read again drops it.
   */
  async function answerPaused(id: string, choice: PauseChoice) {
    setBusy(id);
    setError("");
    let failure: unknown = null;
    try {
      await answerPausedRun(ORGANIZATION_ID, id, { choice });
    } catch (caught) {
      failure = caught;
    }
    const outcome = pausedOutcomeOf(
      failure instanceof ApiError ? failure : failure ? {} : null,
      choice,
    );
    if (outcome) {
      setPausedSaid((said) => ({ ...said, [id]: pausedOutcomeSaid(outcome) }));
      await refreshList();
    }
    // Said as every answer says it (src/unsent.ts): the server's sentence, never a status.
    else setError(answerSaid(failure));
    setBusy("");
  }
  async function respond(id: string) {
    setBusy(id);
    setError("");
    try {
      await respondToQuestion(ORGANIZATION_ID, ME, id, {
        response: answers[id] ?? "",
      });
      await refreshApprovals();
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Could not send your answer.",
      );
    } finally {
      setBusy("");
    }
  }
  const answer = (id: string, text: string) =>
    setAnswers((current) => ({ ...current, [id]: text }));

  return {
    error,
    setError,
    busy,
    answers,
    answer,
    pausedSaid,
    decide,
    respond,
    answerPaused,
    /** What redraws a list's rows when any of it changes. */
    key: `${busy}:${JSON.stringify(answers)}:${JSON.stringify(pausedSaid)}`,
  };
}

/** An approval, in the web card's words: what the Bot wants to do, why it asks, what would change, and its answers. */
export function ApprovalCard({
  request,
  botName,
  answering,
  showTitle = true,
}: {
  request: Approval;
  botName: string | undefined;
  answering: Answering;
  /** Off where what it asks is already said over the card (an Inbox row). */
  showTitle?: boolean;
}) {
  const { busy, decide } = answering;
  // Under the title (this card's, or the Inbox row's over it), never the title said again.
  const change = approvalChange(
    request.action.target,
    request.action.toolRef,
    request.action,
  );
  // A share says what, with whom and why in its caption, and its text on request, never its fields.
  const shared = approvalShareText(request.action);
  const details =
    change || isShare(request.action)
      ? []
      : actionDetails(
          request.action.target,
          request.action.args,
          request.action.pictures,
        );
  // Exactly the answers the server takes on it, where it says (`allowedDecisions`).
  const choices = approvalChoices(request.action, request.allowedDecisions);
  // Allow once and Deny side by side (I did it myself and Don't do it for a hand-off); the standing answers,
  // when the server takes them, quieter under them.
  const lasting = (choice: PhoneDecision) =>
    choice === "allow_always" || choice === "allow_conversation";
  const main = choices.filter((choice) => !lasting(choice));
  const standing = choices.filter(lasting);
  return (
    <>
      {showTitle ? (
        <Text variant="label">{approvalTitle(request.action, botName)}</Text>
      ) : null}
      {approvalCaption(request.action) ? (
        <Text tone="muted" className="text-sm leading-5">
          {approvalCaption(request.action)}
        </Text>
      ) : null}
      {change ? <ChangeRows change={change} /> : null}
      <ApprovalPictures
        approvalId={request.id}
        pictures={request.action.pictures}
      />
      {shared ? (
        <ShareText text={shared} forBot={shareForBot(request.action)} />
      ) : null}
      {details.length > 0 ? (
        <View className="mt-1 gap-1.5">
          {details.map((line) => (
            <View key={line.label} className="flex-row gap-3">
              <Text tone="muted" className="w-20 text-sm leading-5">
                {line.label}
              </Text>
              <Text className="flex-1 text-sm leading-5">{line.value}</Text>
            </View>
          ))}
        </View>
      ) : null}
      {/* Only the answers the server takes: no "Always allow" where it always asks. */}
      <View className="mt-2 flex-row gap-2">
        {main.map((choice) => (
          <Button
            key={choice}
            size="sm"
            className="flex-1"
            variant={choice === "deny" ? "secondary" : "primary"}
            isDisabled={Boolean(busy)}
            onPress={() => {
              void decide(request.id, choice);
            }}
          >
            {decisionLabel(request.action, choice)}
          </Button>
        ))}
      </View>
      {standing.map((choice) => (
        <Button
          key={choice}
          size="sm"
          variant="ghost"
          isDisabled={Boolean(busy)}
          onPress={() => {
            void decide(request.id, choice);
          }}
        >
          {decisionLabel(request.action, choice)}
        </Button>
      ))}
    </>
  );
}

/** A question a Bot asked: who asks, what, why, and a field for the answer. */
export function QuestionCard({
  question,
  botName,
  answering,
  showTitle = true,
}: {
  question: Question;
  botName: string | undefined;
  answering: Answering;
  /** Off where the question is already said over the card (an Inbox row). */
  showTitle?: boolean;
}) {
  const { busy, answers, answer, respond } = answering;
  // The Bot's words may hold a list and bold: the first paragraph heads the card in plain words, and
  // the rest (a list of the choices, say) is drawn as the chat draws its reply.
  const said = leadOf(question.question);
  return (
    <>
      {showTitle ? (
        <>
          <Text variant="caption" tone="muted">
            {botName ?? "A Bot"} asks
          </Text>
          <Text variant="label">{plainMarkdown(said.lead)}</Text>
        </>
      ) : null}
      {said.rest ? <BotMarkdown size="card" text={said.rest} /> : null}
      {/* Why it asks, in the Bot's own words: drawn as the chat draws its reply. */}
      {question.why ? (
        <BotMarkdown size="card-muted" text={question.why} />
      ) : null}
      <View className="mt-2 gap-2">
        <TextField>
          <TextArea
            accessibilityLabel="Your answer"
            placeholder="Your answer"
            value={answers[question.id] ?? ""}
            onChangeText={(text) => answer(question.id, text)}
          />
        </TextField>
        <Button
          size="sm"
          className="self-end"
          isDisabled={Boolean(busy) || !answers[question.id]?.trim()}
          onPress={() => {
            void respond(question.id);
          }}
        >
          {busy === question.id ? "Sending…" : "Send answer"}
        </Button>
      </View>
    </>
  );
}

/** Open the conversation an entry is worked on in, under the Bot that holds it. */
export function openConversation(
  conversationId: string,
  holderId: string | undefined,
) {
  router.push({
    pathname: "/conversation",
    params: {
      channelId: conversationId,
      ...(holderId ? { agentId: holderId } : {}),
    },
  });
}

/**
 * A run nobody was watching, paused at its limit: how far it got, and Keep going and Stop here on the entry, as an
 * approval's answers are, whether or not it has a conversation to open.
 */
export function PausedCard({
  said,
  paused,
  answering,
  showTitle = true,
}: {
  said: Said;
  paused: PausedRun;
  answering: Answering;
  showTitle?: boolean;
}) {
  const { busy, pausedSaid, answerPaused } = answering;
  const holder = said.bots?.[0];
  const conversationId = said.conversationId;
  const verdict = isPauseVerdict(paused.verdict)
    ? paused.verdict
    : "progressing";
  const outcome = pausedSaid[paused.id];
  return (
    <>
      {showTitle ? <Text variant="label">{said.title}</Text> : null}
      {paused.summary || said.detail ? (
        <Text tone="muted" className="text-sm leading-5">
          {paused.summary || said.detail}
        </Text>
      ) : null}
      <Text variant="caption" tone="muted">
        {[
          paused.host.title,
          pausedAfter({
            steps: paused.steps,
            reason:
              paused.reason === "cost_limit" ? "cost_limit" : "step_limit",
          }),
        ]
          .filter(Boolean)
          .join(" · ")}
      </Text>
      {outcome ? (
        <Text className="mt-1 text-sm leading-5">{outcome}</Text>
      ) : (
        <View className="mt-2 flex-row gap-2">
          {PAUSE_ORDER[verdict].map((choice, index) => (
            <Button
              key={choice}
              size="sm"
              className="flex-1"
              variant={index === 0 ? "primary" : "secondary"}
              isDisabled={Boolean(busy)}
              accessibilityState={{ busy: busy === paused.id }}
              onPress={() => {
                void answerPaused(paused.id, choice);
              }}
            >
              {PAUSE_ANSWERS[choice].label}
            </Button>
          ))}
        </View>
      )}
      {conversationId ? (
        <Button
          size="sm"
          variant="ghost"
          className="self-start"
          onPress={() => openConversation(conversationId, holder?.id)}
        >
          Look at it
        </Button>
      ) : null}
    </>
  );
}

/**
 * One the server lists that this phone holds no record of (a stalled hand-off, or a kind newer than this app): its
 * own words, and the way to where it is worked on.
 */
export function ListedCard({
  said,
  showTitle = true,
}: {
  said: Said;
  showTitle?: boolean;
}) {
  const holder = said.bots?.[0];
  const conversationId = said.conversationId;
  return (
    <>
      {showTitle ? <Text variant="label">{said.title}</Text> : null}
      {said.detail ? (
        <Text tone="muted" className="text-sm leading-5">
          {said.detail}
        </Text>
      ) : null}
      {conversationId ? (
        <Button
          size="sm"
          variant="secondary"
          className="mt-2 self-start"
          onPress={() => openConversation(conversationId, holder?.id)}
        >
          Open
        </Button>
      ) : null}
    </>
  );
}
