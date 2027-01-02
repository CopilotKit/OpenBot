import { EventType, type Message } from "@ag-ui/core";
import {
  type Attachment,
  CopilotChatConfigurationProvider,
  UseAgentUpdate,
  useCopilotKit,
} from "@copilotkit/react-core/v2";
import { mentionableIds } from "@openbot/shared/mentionable";
import { REPLY_TO_PROP, readTaskReport } from "@openbot/shared/orchestration";
import { equalJitter, fullJitter } from "@openbot/shared/retry-wait";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { BotApprovalNotice } from "@/components/approvals/bot-approval-notice";
import { ConversationAllowances } from "@/components/approvals/conversation-allowances";
import { FiledApprovals } from "@/components/approvals/filed-approvals";
import { PendingCardsElsewhere } from "@/components/approvals/inline-approval";
import {
  ANSWER_PROMPT,
  answerMessage,
  askedSinceLastMessage,
  conversationQuestion,
  QuestionNotice,
  questionUsesComposer,
  shownAnswer,
  useConversationQuestion,
} from "@/components/approvals/question-notice";
import {
  ConversationApprovals,
  SkipApprovalsLine,
} from "@/components/approvals/skip-approvals";
import { BotPausedNotice } from "@/components/bot-profile/pause-banner";
import { openBotPage } from "@/components/bot-settings/open-bot-settings";
import { FirstGreeting } from "@/components/bots/first-greeting";
import { BotKeyRefusedNotice } from "@/components/channels/bot-key-refused-notice";
import { CanvasContext, CanvasHost } from "@/components/channels/canvas";
import { ChannelWorkRows } from "@/components/channels/channel-work";
import { attachmentModality } from "@/components/channels/chat-messages";
import {
  type ComposerDraft,
  toAgentOptions,
} from "@/components/channels/composer";
import {
  BotSwitcher,
  useMayChangeBot,
} from "@/components/channels/composer/bot-switcher";
import {
  forgetFirstMessage,
  forgetUnsent,
  keepsUnsent,
  keepUnsent,
  leaveUnsent,
  noteSentUnder,
  putBackFirstMessage,
  putBackUnsent,
  putInBox,
  sentUnderOf,
  takeBackDelivered,
  watchForLateArrival,
} from "@/components/channels/composer/kept-first-message";
import { ModelPicker } from "@/components/channels/composer/model-picker";
import { listenForPutBack } from "@/components/channels/composer/put-back";
import {
  noteKeptForTheNextPage,
  StillWorkingError,
} from "@/components/channels/composer/queue";
import { conversationQueueKey } from "@/components/channels/composer/queue-store";
import {
  conversationDraftKey,
  keepWhileAddingBots,
} from "@/components/channels/composer/saved-draft";
import { sendBoxAgain } from "@/components/channels/composer/send-on-open";
import { setUnconfirmedIn } from "@/components/channels/composer/unconfirmed";
import { ConversationIntro } from "@/components/channels/conversation-intro";
import {
  ConversationView,
  queueBehindTurn,
  queueTookBack,
} from "@/components/channels/conversation-view";
import { LostBotNotice } from "@/components/channels/lost-bot-notice";
import { ProgressRow } from "@/components/channels/progress-row";
import { useHeldHint } from "@/components/channels/requests/held-hint";
import { useRequestDock } from "@/components/channels/requests/request-dock";
import { useRunStatus } from "@/components/channels/run-status";
import { StartElsewhereButton } from "@/components/channels/start-elsewhere-button";
import {
  openComposerModelPicker,
  StoppedConnectionNotice,
} from "@/components/channels/stopped-connection-notice";
import {
  seedMessage,
  shownTranscript,
  takeFirstMessage,
  transcriptMessages,
} from "@/components/channels/transcript-messages";
import {
  usePublishCall,
  VoiceCallSlot,
} from "@/components/channels/voice-call-slot";
import { VoiceCallWidget } from "@/components/channels/voice-call-widget";
import { HandoffResumeNotice } from "@/components/computer/handoff-resume-notice";
import { SubthreadFirstView } from "@/components/main-chat/subthread-first-view";
import { useDockTakeOver } from "@/components/main-chat/use-dock-take-over";
import { useMainChatSend } from "@/components/main-chat/use-main-chat-send";
import {
  chatPlaceOf,
  mainChatProps,
  scopeBots,
  useMainChatView,
} from "@/components/main-chat/use-main-chat-view";
import { useSidePanelIfAny } from "@/components/redesign-shell/side-panel/side-panel";
import { StarterSuggestions } from "@/components/starter-tour/starter-suggestions";
import { RedirectBand } from "@/components/tasks/redirect-band";
import { toast } from "@/components/ui/toast";
import { BOT_KEY_REFUSED } from "@/lib/agents/key-link";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  answerPersonQuestionMutationOptions,
  approvalQueueOptions,
  approvalsWaiting,
  callsBeingCarriedOn,
  finishedInConversation,
  type LeftCall,
  leftAnswers,
  leftEndingKind,
  leftInConversation,
  leftStoppedOn,
  useCarryingOnAfterApproval,
  withLeftAnswers,
} from "@/lib/approvals";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { pageLeaving } from "@/lib/cancelled-reads";
import { askAgain, wordsOf } from "@/lib/channels/ask-again";
import { attachmentUrl } from "@/lib/channels/attachments";
import { useCatchUp } from "@/lib/channels/catch-up";
import { botItSitsUnder } from "@/lib/channels/kind";
import { runEndedIn } from "@/lib/channels/mark-read";
import {
  type MessageBoxPlace,
  mentionLabel,
  messagePrompt,
} from "@/lib/channels/message-box-words";
import { serverHasMessage } from "@/lib/channels/message-held";
import {
  carryOnInConversation,
  recordChannelActivityMutationOptions,
  setChannelBusy,
} from "@/lib/channels/mutations";
import {
  type AgentChannel,
  type ChannelSummary,
  type ChannelWork,
  channelKeys,
  conversationWorkNow,
  refusedTurnsQueryOptions,
} from "@/lib/channels/queries";
import {
  keepRefusedMessage,
  refusedMessageKept,
} from "@/lib/channels/refused-messages";
import { withRefusedTurns } from "@/lib/channels/refused-turns";
import { rosterLineMatches, runReply } from "@/lib/channels/run-reply";
import { onBotSaidOffTheList } from "@/lib/channels/said-off-the-list";
import { turnDidWork } from "@/lib/channels/turn-did-work";
import {
  onRunStartedAway,
  onTurnFinishedAway,
  onTurnsAwayChanged,
  runStartedAway,
  turnFinishedAway,
  turnsGoingAway,
  turnsLeftRunning,
  turnsNoLongerAway,
} from "@/lib/channels/turns-finished-away";
import {
  answerLine,
  NOT_SENT,
  NOT_SENT_AGAIN,
  unsentSaid,
} from "@/lib/channels/unsent";
import {
  recordNeverLeft,
  recordUnsentError,
  watchSendStall,
} from "@/lib/channels/unsent-record";
import { readWorkAgain } from "@/lib/channels/work-read-again";
import { useListedBot } from "@/lib/chief-of-staff/coordinator";
import { publishedPlaygroundQueryOptions } from "@/lib/components/queries";
import { useConversationActivity } from "@/lib/computers/activity";
import { showComputerView } from "@/lib/computers/panel-view";
import {
  channelAgentId,
  useActiveBot,
  useActiveBotIs,
} from "@/lib/copilot/active-bot";
import {
  observeApprovalAgent,
  whileObserved,
} from "@/lib/copilot/approval-context";
import { factsFor, offerItsOwnTools } from "@/lib/copilot/bot-offer";
import type { InterruptRunInput } from "@/lib/copilot/bot-raised-interrupts";
import { isBrokenStream, STREAM_BROKE } from "@/lib/copilot/broken-stream";
import {
  awaitHeldTurn,
  endsOnStep,
  followCarriedRun,
  followServerTurn,
  isTurnWork,
  letGoHere,
  serverCarriesTurn,
  serverRunsHere,
  stopCarriedTurn,
  turnAnswered,
  waitsOnPerson,
  withHeldTurn,
} from "@/lib/copilot/carried-turn";
import { ConversationProvider } from "@/lib/copilot/conversation";
import {
  CUT_OFF,
  carriesOn,
  failedTurnWords,
  invitesSendingAgain,
  knownToHaveDoneNothing,
  STOP_FAILED,
} from "@/lib/copilot/failed-turn-words";
import { FAILURE_WORDS } from "@/lib/copilot/failure-words";
import { afterMs, joinWithin } from "@/lib/copilot/join-thread";
import {
  heardRuns,
  joinKept,
  joinsEnded,
  liveJoin,
  useKeptAgent,
} from "@/lib/copilot/kept-agents";
import {
  keepTranscript,
  keptTranscript,
  transcriptEra,
} from "@/lib/copilot/kept-transcripts";
import {
  forgetSettled,
  holdLiveWindow,
  isSettled,
  onSettled,
  settledCount,
  settleOlderPage,
  withSettled,
} from "@/lib/copilot/live-window";
import {
  askRunEnding,
  askRunGoing,
  askRunLiveness,
  asksHowLastRunEnded,
  askTimes,
  endedWhole,
  finishedRunId,
  lastRunFailure,
  type QuietEnding,
  quietRunPeriod,
  RUN_ENDED_UNHEARD,
  RUN_UNREACHABLE,
  SILENT_AFTER_ASKS,
  startedRunId,
  UNANSWERED_TRIES,
  watchQuietRun,
} from "@/lib/copilot/quiet-run";
import { realtimeTrouble } from "@/lib/copilot/realtime-trouble";
import { resumesAtOf } from "@/lib/copilot/reconnecting";
import {
  endRedraw,
  overHeld,
  useRedrawHeld,
} from "@/lib/copilot/redrawn-thread";
import {
  repairUnansweredToolCalls,
  unansweredToolCalls,
  withoutStandIns,
  withStoredAnswers,
} from "@/lib/copilot/repair-history";
import { askRunFailure } from "@/lib/copilot/run-failure";
import { holdPartOfHistory } from "@/lib/copilot/run-parts";
import { useRunUnheard } from "@/lib/copilot/run-truth";
import { releaseServerOwnedInterrupts } from "@/lib/copilot/server-owned-interrupts";
import { watchSnapshotRemovals } from "@/lib/copilot/snapshot-removed";
import { startRun, turnAsked } from "@/lib/copilot/start-run";
import {
  lastAsk,
  useStoppedTurnDismissal,
} from "@/lib/copilot/stopped-dismissed";
import {
  didSomething,
  endingSaying,
  failedRunReason,
  followLastRun,
  laterRunFailure,
  laterRunReason,
  mayHaveStarted,
  type RunFailure,
  refusedForPerson,
  refusedRun,
  requestNotMade,
  runErrorCode,
  runErrorDetails,
  runRefusalKind,
  sendsAgain,
  stoppedReason,
  THREAD_BUSY,
  TURN_STOPPED,
  type TurnEnding,
  threadBusy,
} from "@/lib/copilot/stopped-turn";
import {
  HISTORY_PAGE,
  HISTORY_READ_CEILING_MS,
  meetingNewestPage,
  readOlderThreadMessages,
  readShare,
  readThreadMessages,
  type StoredThread,
  withCurrentA2uiVersions,
  withOlderPage,
} from "@/lib/copilot/thread-messages";
import { handWaitingCallsOver } from "@/lib/copilot/waiting-calls";
import {
  deploymentCapabilitiesQueryOptions,
  useAttachmentLimits,
  useMainChats,
  useMidTurnMessages,
  useNoBotComputers,
  useRedesign,
} from "@/lib/deployment/queries";
import {
  useConnectionLost,
  useReconnected,
} from "@/lib/desktop/connection-lost";
import { botFinish } from "@/lib/finish";
import { useClearWhenHoldEnds } from "@/lib/held-ends";
import { writeInMessageBox } from "@/lib/hotkeys/type-to-focus";
import { stopIfReadOnly } from "@/lib/licence/read-only";
import {
  type Failure,
  failureSaid,
  failureToastType,
  failureWords,
  loadFailure,
} from "@/lib/load-failure";
import { useComputerStepHere } from "@/lib/main-chat/computer-step";
import { waitingFrom } from "@/lib/main-chat/driver";
import { useBoxModelControl } from "@/lib/models/model-control";
import { conversationModelQueryOptions } from "@/lib/models/queries";
import { useConversationModel } from "@/lib/models/run-model";
import type { FirstTaskRun } from "@/lib/onboarding/first-task";
import { sharesOnboardingData } from "@/lib/onboarding/telemetry";
import { stopIfNeedsCard } from "@/lib/plan/queries";
import { useSkillCommands } from "@/lib/plugins/skill-commands";
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import { answerSurface, useWorkDockValue } from "@/lib/requests/drawn-once";
import {
  HELD_QUIETLY,
  type HeldFor,
  HeldForRequestError,
  heldForRun,
  heldOnThePage,
} from "@/lib/requests/held-for";
import {
  readAgain as readRequestsAgain,
  stopRequestWorkMutationOptions,
} from "@/lib/requests/mutations";
import { useConversationJobs } from "@/lib/tasks/conversation-jobs";
import { onTaskEnded } from "@/lib/tasks/finished";
import { type BotTask, jobAtWork } from "@/lib/tasks/queries";
import { redirectDraftKey, useRedirectScope } from "@/lib/tasks/redirect";
import {
  askChannelAgent,
  messageText,
  voiceContext,
  withVoiceContext,
} from "@/lib/voice/agent-bridge";
import {
  cachedVoiceArchive,
  earlierCallsContext,
  loadVoiceArchive,
  useVoiceArchive,
  type VoiceChatEntry,
  voiceArchiveContext,
  withVoiceChats,
} from "@/lib/voice/archive";
import { useVoiceCall } from "@/lib/voice/use-voice-call";
import { busyWaitMs, queryClient } from "@/query-client";
import { newId } from "../../lib/new-id";
import { useFindingHead, withOneFailureNotice } from "./finding-origin";
import { typedHere } from "./typed-here";

/**
 * How long a stalled thread join is worth waiting for before it is ended.
 *
 * Ended, not outrun. See `lib/copilot/join-thread.ts` for what a connect left in flight does to the
 * next message sent.
 */
const JOIN_DEADLINE_MS = 1500;

/** One join's gate (`joinSettled`): open once that join has replayed the thread, or given up. */
type JoinedGate = { promise: Promise<void>; open: () => void };

function joinedGate(): JoinedGate {
  let open: () => void = () => {};
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

/**
 * How long the runtime is given to say whether a turn the roster reports can still be heard, before
 * the join is ended. Shorter than a quiet run's ask: the conversation shows nothing while it waits.
 */
const JOIN_LIVENESS_MS = 5_000;

/** No calls, kept as one array so an empty answer never draws the conversation again. */
const NO_CALLS: LeftCall[] = [];
const NO_IDS: string[] = [];

/** What Continue sends, as the person. */
const CARRY_ON = "Please carry on where you stopped.";

/**
 * Whether the roster says a turn is running in this conversation now: one this tab started from a
 * chat it has since left, or work the server runs with no browser attached.
 */
function rosterSaysWorking(channelId: string): boolean {
  const row = queryClient
    .getQueryData<{ pages: { channels: ChannelSummary[] }[] }>(
      channelKeys.list(),
    )
    ?.pages.flatMap((page) => page.channels)
    .find((channel) => channel.id === channelId);
  return (row?.busy ?? false) || (row?.work?.length ?? 0) > 0;
}

/**
 * Resolves when the roster next changes (the socket patched it, or it was read again), or after `ms`.
 */
function nextRosterChange(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      unsubscribe();
      resolve();
    };
    const timer = setTimeout(done, ms);
    const listKey = JSON.stringify(channelKeys.list());
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (
        event.type === "updated" &&
        JSON.stringify(event.query.queryKey) === listKey
      )
        done();
    });
  });
}

/**
 * How soon after an answer the conversation asks whether the server's run that carries it on is
 * going, and the longest it waits between asks while none is (`carryingOn`).
 */
const CARRY_ON_FIRST_LOOK_MS = 400;
const CARRY_ON_LOOK_CAP_MS = 5_000;

/**
 * How long a join replays a turn the server carried to its end before the stored thread is read
 * instead: no run is going, so a join that brings nothing stays open (`followHeldTurn`).
 */
const CARRIED_REPLAY_MS = 5_000;

/**
 * Backstop for a message typed before the runtime agent exists; it must not be discarded.
 */
const SEND_WITHOUT_RUNTIME_AFTER_MS = 1500;

/**
 * NO SEND FAILS WITHOUT A WORD. A failure already said on screen (the notice under the transcript, a
 * toast, the answer's own error) is marked here where it is thrown, so the one place that says every
 * other failure of a send (`sayUnsaid`) says it once and never twice. Found on staging: a send that
 * first adds a Bot got a 404 on the add, and the message sat in the box with nothing said.
 */
const saidOnScreen = new WeakSet<object>();
function markSaid<T>(error: T): T {
  if (typeof error === "object" && error !== null) saidOnScreen.add(error);
  return error;
}

/**
 * The longest a message drawn as sent waits for its conversation to join its thread before it is
 * queued behind the turn the join found, or said as not sent (`deliver`). Well past a slow join's
 * deadline, liveness ask and history read on a phone's link; short enough that nobody is left
 * looking at "Thinking" over a message that never went.
 */
const SEND_WAITS_FOR_JOIN_MS = 20_000;
/** No turn's refusal drawn: the notice over the box says it for all of them. */
const NO_REFUSALS: ReadonlyMap<string, string> = new Map();
/** An answer to a Bot's own wait that never left this browser (`answerBotWait`). */
const ANSWER_NOT_SENT = FAILURE_WORDS.answerNotSent.words;

type ChannelActivitySignature = {
  agentId: string;
  at: string;
  text: string;
  /** Present for a line that is no message here, so no read of the history ever brings it. */
  notice?: true;
};

function sameActivity(
  left: ChannelActivitySignature | null,
  right: ChannelActivitySignature | null,
): boolean {
  return (
    left !== null &&
    right !== null &&
    left.agentId === right.agentId &&
    left.at === right.at &&
    left.text === right.text
  );
}

/**
 * Whether the transcript still waits behind the placeholder.
 *
 * A channel opened from the roster waits for its whole history: the stored thread (`restoring`) and
 * its voice chats. A channel just started from the compose screen has no history; its first message
 * is already in hand and shows at once, not after a voice-chat request with nothing in it.
 *
 * Exported for its tests.
 */
export function historyIsLoading({
  restoring,
  seeded,
  voicePending,
  voiceWaitedOut = false,
}: {
  restoring: boolean;
  seeded: boolean;
  voicePending: boolean;
  /** The voice chats have had their `VOICE_WAIT_MS` since the thread came in. */
  voiceWaitedOut?: boolean;
}): boolean {
  return restoring || (!seeded && voicePending && !voiceWaitedOut);
}

/**
 * How long, once the thread is in, the conversation waits for its voice chats before showing
 * without them. A slow or failing voice service must not hold up text chat; cards that arrive after
 * this join the transcript where they belong.
 */
export const VOICE_WAIT_MS = 1500;

/**
 * The longest a failed read of what's new waits before each try again: doubling from a second, three
 * times, as TanStack Query retries a failed query by default (1 s, 2 s, 4 s). Each wait is drawn at
 * random up to its ceiling (`fullJitter`), so every tab that failed in the same outage doesn't read
 * again in the same second. Only then is the failure said, with Try again.
 */
export const NEWS_RETRY_DELAYS_MS = [1_000, 2_000, 4_000] as const;

/**
 * The longest a read that answered without the line the list announced waits to ask again, twice:
 * at least half of it, the rest at random (`equalJitter`), so the store has its beat to catch up.
 */
const LAG_RETRY_DELAYS_MS = [750, 1_500] as const;

/**
 * The longest a read for a task's report waits to ask again when the report isn't in yet, doubling
 * (`equalJitter`). A task's end is heard as it happens, and its report is said only once the
 * conversation that asked is free: right after the turn that handed the work out, most often, which
 * can still be ending (the server waits from 2 s, doubling, for a busy conversation: tasks/reports.ts).
 * Past these the report's own line in the list brings it, as any Bot's line does.
 */
const REPORT_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000] as const;

/** A task's report a read of the history waits for: one of its ids not already on screen. */
type AwaitedReport = { taskId: string; before: ReadonlySet<string> };

/**
 * What a read of the history is for. `opening`: the conversation opening. `news`: a Bot's line the
 * list announced. `report`: a task that ended, whose report is said here.
 */
type HistoryAsk = {
  opening?: boolean;
  news?: ChannelActivitySignature;
  report?: AwaitedReport;
};

/** The ids of the reports of this task held in these messages. */
function reportIdsOf(
  messages: readonly { id: string }[],
  taskId: string,
): Set<string> {
  return new Set(
    messages
      .filter(({ id }) => readTaskReport(id)?.taskId === taskId)
      .map(({ id }) => id),
  );
}

/** Whether these messages hold a report of the task that the read began without. */
function holdsReport(
  messages: readonly { id: string }[],
  report: AwaitedReport,
): boolean {
  for (const id of reportIdsOf(messages, report.taskId))
    if (!report.before.has(id)) return true;
  return false;
}

/** Whether `VOICE_WAIT_MS` has passed since `waiting` became true. Reset whenever it is false. */
function useWaitedOut(waiting: boolean, key: string): boolean {
  const [waitedOut, setWaitedOut] = useState<string | null>(null);
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setTimeout(() => setWaitedOut(key), VOICE_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [waiting, key]);
  return waiting && waitedOut === key;
}

export function channelHistoryNotice({
  restoring,
  messageCount,
  lastMessageAt,
  historyAvailability,
  historyReadFailed = false,
  unreadable,
}: {
  restoring: boolean;
  messageCount: number;
  lastMessageAt: string | null;
  historyAvailability: "ready" | "unavailable";
  historyReadFailed?: boolean;
  unreadable: number;
}): string | null {
  if (restoring) return null;

  if (
    historyAvailability === "unavailable" &&
    (historyReadFailed || (messageCount === 0 && lastMessageAt !== null))
  ) {
    return "Couldn't load earlier messages. You can keep using this conversation.";
  }

  if (unreadable > 0) {
    return unreadable === 1
      ? "One earlier message couldn't be read, so it isn't shown. Everything else is here."
      : `${unreadable} earlier messages couldn't be read, so they aren't shown. Everything else is here.`;
  }

  return null;
}

/**
 * Insert missing durable messages before their next shared ID, keeping local content and order.
 * A shorter read can still contain missing turns after unreadable rows are filtered out. Without a
 * following shared anchor, append the missing tail: the store cannot place it among local-only rows.
 * Return the original array when nothing was added so refreshes can wait for the store to catch up.
 *
 * ONE KIND OF LOCAL CONTENT GIVES WAY: a Bot's words, when the store holds them otherwise than the
 * screen. A reply this tab never streamed (a turn the server carried on) is known here only from a
 * read, and a read taken while the platform was still catching up holds it half written. Kept as it
 * was, "...shared with" stayed the reply until the conversation was opened again.
 *
 * AND A REPLY THE SCREEN HOLDS IN PIECES IS THE STORE'S. Coming back to a conversation while its Bot
 * was answering, the join replayed what the gateway had stored of the reply so far, and the gateway
 * stores a batch of pieces out of order: it sent some of them and then dropped every later piece
 * numbered below the highest it had sent. The reply drew as every other fragment of itself ("ight
 * from GitHub. The Impeccable** ... a margin rule and Caslonthly-report vis") and stayed that way,
 * because the store's whole copy did not start with it. So the store's copy wins whenever the two
 * differ, except where the store's is the start of the screen's: that is a store a beat behind a
 * reply this tab is still writing, and the screen's copy is never cut short.
 *
 * READING BACK A BROKEN RUN (`readBack`), MORE OF IT, NOT ONLY MORE AFTER IT. A run whose live stream
 * broke kept some pieces of its reply and not others ("ows httpbin's JSON echo of the second other
 * fields are empty."), while the store holds every piece in order (`broken-stream.ts`). What the
 * stream delivered is always some of the stored pieces, so a longer stored copy is the whole of it
 * even when the screen's is not its beginning. And the same broken stream drew one of the three
 * browser steps a run asked for, its arguments cut short, so a message whose calls the store holds
 * every one of, and more of, takes the stored calls.
 *
 * NOR DOES WHAT A RUN'S OWN SNAPSHOT TOOK AWAY COME BACK (`removed`, `snapshot-removed.ts`). A store
 * a beat behind holds a run as it stood part way through, and a message its snapshot then removed is
 * not missing from the screen: it is gone. Added as missing, an answer streamed under one id and
 * handed back in the snapshot under another sat over a cut-off copy of itself.
 *
 * NEVER A SHORTER COPY. The store writes a run's messages as it takes in the run's events, and on
 * Intelligence staging it trailed a long reply by seconds. A stored copy with less of a reply than
 * the screen has is behind it, whatever else it holds: what was drawn or heard here stands until the
 * store has at least as much, and the store's copy takes its place then (`replacesWords`).
 *
 * Exported for its tests.
 */
export function mergeStoredMessages(
  local: Message[],
  stored: Message[],
  {
    readBack = false,
    removed,
  }: {
    /**
     * Reading back a run whose live stream broke (`broken-stream.ts`): the store's copy of what that
     * stream drew is the whole of it. Only then does a longer stored reply win when the screen's is
     * not its beginning, and a stored message with more of a step's calls take the place of the one
     * drawn. Otherwise a stored reply that is the start of the screen's leaves the screen's copy
     * standing: a store a beat behind holds an older version of a message this tab is still writing.
     */
    readBack?: boolean;
    /** The messages a run made and its own snapshot removed: never added back from the store. */
    removed?: ReadonlySet<string>;
  } = {},
): Message[] {
  const localIds = new Set(local.map((message) => message.id));
  /*
   * The store can name a tool call's message differently from the live turn — `assistant-call_1`
   * where the stream said `call_1` — so a stored message whose every call the live turn already
   * holds is that live message, not a missing one. Added as missing, its card was drawn twice.
   */
  const localByCall = new Map<string, string>();
  for (const message of local) {
    if (message.role !== "assistant") continue;
    for (const call of message.toolCalls ?? [])
      localByCall.set(call.id, message.id);
  }
  /*
   * One the live turn holds some of the calls of is that message too: a broken stream drew only the
   * first of a step's calls. Two live messages sharing its calls is not one message, and is left be.
   */
  const heldAs = (message: Message): string | undefined => {
    if (localIds.has(message.id)) return message.id;
    if (message.role !== "assistant" || !message.toolCalls?.length) return;
    const holders = new Set(
      message.toolCalls
        .map((call) => localByCall.get(call.id))
        .filter((holder) => !readBack || holder !== undefined),
    );
    const [holder] = holders;
    return holders.size === 1 ? holder : undefined;
  };
  const seenStored = new Set<string>();
  const before = new Map<string, Message[]>();
  /** The stored copy of each local message the store holds, by the local id. */
  const storedFor = new Map<string, Message>();
  const localAt = new Map(local.map((message, at) => [message.id, at]));
  /*
   * AN ANCHOR ONLY COUNTS WHEN IT IS FURTHER ON THAN THE LAST ONE. The store does not always list a
   * message where it was said: thinking the browser carries back with a later turn is listed with
   * that turn, at the end of the thread, long after the answer it belongs to. Taken as an anchor,
   * the first such piece pulled everything missing before it (the end of a conversation whose
   * replay was still coming in) up to the top, under the first message: "Turn 0", then turns 53 to
   * 63, then turn 0's answer. A message the screen holds further back than the last anchor is out of
   * place in the store, so what is missing waits for the next anchor that is in place, or goes at
   * the end.
   */
  let lastAnchor = -1;
  let pending: Message[] = [];
  for (const message of stored) {
    if (seenStored.has(message.id)) continue;
    seenStored.add(message.id);
    const held = heldAs(message);
    if (held !== undefined) {
      const at = localAt.get(held) ?? -1;
      if (at > lastAnchor) {
        if (pending.length > 0) before.set(held, pending);
        pending = [];
        lastAnchor = at;
      }
      if ((readBack || held === message.id) && !storedFor.has(held))
        storedFor.set(held, message);
    } else if (!removed?.has(message.id)) {
      pending.push(message);
    }
  }
  let lengthened = false;
  const current = local.map((held) => {
    const later = storedFor.get(held.id);
    const message = withStoredTime(held, later);
    if (message !== held) lengthened = true;
    if (message.role !== "assistant" || later?.role !== "assistant")
      return message;
    const content =
      typeof message.content === "string" &&
      typeof later.content === "string" &&
      replacesWords(message.content, later.content, readBack)
        ? later.content
        : undefined;
    const toolCalls = readBack
      ? moreCalls(message.toolCalls, later.toolCalls)
      : undefined;
    if (content === undefined && toolCalls === undefined) return message;
    lengthened = true;
    return {
      ...message,
      ...(content !== undefined ? { content } : {}),
      ...(toolCalls !== undefined ? { toolCalls } : {}),
    };
  });
  if (!lengthened && before.size === 0 && pending.length === 0) return local;
  return [
    ...current.flatMap((message) => [
      ...(before.get(message.id) ?? []),
      message,
    ]),
    ...pending,
  ];
}

/**
 * The screen's message with the time the store says it was written (`createdAt`), when the screen's
 * copy has none. The same message otherwise.
 *
 * WHEN A MESSAGE WAS WRITTEN IS THE STORE'S WORD, WHOEVER HOLDS ITS WORDS. Seen in real
 * use: no day label over any message, in any chat. A conversation opened while its thread
 * could be joined took its messages from the gateway's snapshot, which carries no times, and the
 * store's copy of each, which does, was read and then dropped because the screen already held that
 * message. With no message timed, nothing says what day it is (`dayStarts`), and the time beside a
 * message was only ever the moment this tab saw it.
 */
function withStoredTime(local: Message, stored: Message | undefined): Message {
  const at = stored && (stored as { createdAt?: unknown }).createdAt;
  if (typeof at !== "string" || (local as { createdAt?: unknown }).createdAt)
    return local;
  return Object.assign({}, local, { createdAt: at });
}

type ToolCalls = Extract<Message, { role: "assistant" }>["toolCalls"];

/**
 * The stored calls, when they are more of the live ones: every live call is among them, and the
 * store has another, or more of one's arguments. Otherwise nothing, and the live calls stand.
 */
function moreCalls(live: ToolCalls, stored: ToolCalls): ToolCalls {
  if (!stored?.length) return undefined;
  const storedById = new Map(stored.map((call) => [call.id, call]));
  const calls = live ?? [];
  if (!calls.every((call) => storedById.has(call.id))) return undefined;
  const longer = calls.some(
    (call) =>
      (storedById.get(call.id)?.function.arguments.length ?? 0) >
      call.function.arguments.length,
  );
  return stored.length > calls.length || longer ? stored : undefined;
}

/**
 * Whether the store's copy of a Bot's words takes the place of the screen's (`mergeStoredMessages`):
 * it holds them otherwise, and has at least as much of them. Reading a broken run back, only a
 * copy with more: the screen's holds some of the store's pieces, so one no longer is no more of it.
 */
function replacesWords(
  shown: string,
  stored: string,
  readBack: boolean,
): boolean {
  if (stored === shown) return false;
  return readBack
    ? stored.length > shown.length
    : stored.length >= shown.length;
}

/**
 * Whether `stored` holds a Bot's words otherwise than the screen, and not as the start of them: a
 * read older than the screen's reply that can't stand in for one taken after it. Not only where the
 * merge would take its copy (`replacesWords`): a shorter one is left out of the merge, and the
 * screen's copy (a replay that drew the reply in pieces) is then left as it was, never put right.
 */
function rewritesReply(local: Message[], stored: Message[]): boolean {
  const storedById = new Map(stored.map((message) => [message.id, message]));
  return local.some((message) => {
    const copy = storedById.get(message.id);
    return (
      message.role === "assistant" &&
      copy?.role === "assistant" &&
      typeof message.content === "string" &&
      typeof copy.content === "string" &&
      copy.content !== message.content &&
      !message.content.startsWith(copy.content)
    );
  });
}

/** How long a read-back waits before each read of the stored thread. */
const READ_BACK_DELAYS_MS = [250, 750, 1500, 3000];

/**
 * The most a read-back of a paged conversation asks for at once: the store's own most (1,000), so a
 * turn of many steps is read back whole in one answer however long the conversation before it.
 */
const READ_BACK_PAGE = 1000;

/**
 * How long a read-back waits before each read again, for a run the server says finished whose
 * stored copy was still behind what was drawn: as an ending the server has not written yet is asked
 * about again (`askRunEnding`). The store writes a run's messages as it takes in the run's events,
 * and on Intelligence staging the whole of a long reply was there only nine seconds after the run.
 */
const lateReadBackDelays = () => [
  askTimes.endingRetryMs,
  askTimes.retryMs,
  askTimes.retryMs,
];

/**
 * How long a turn that was read back waits before each read again, once it is over, while the store
 * catches up with the run (`settleFromThread`): soon, then as often as a quiet run is asked about,
 * for two minutes. The store can trail a run by seconds, and by minutes when it is slow.
 */
const settleDelays = () => [
  askTimes.endingRetryMs,
  ...Array.from({ length: 12 }, () => askTimes.retryMs),
];

/**
 * Whether the store holds this drawn Bot message, and no less of it than was drawn: its words, and
 * each of its calls with its arguments.
 */
function holdsWhole(stored: readonly Message[], drawn: Message): boolean {
  if (drawn.role !== "assistant") return true;
  const calls = drawn.toolCalls ?? [];
  const copy = stored.find(
    (message) =>
      message.role === "assistant" &&
      (message.id === drawn.id ||
        (calls.length > 0 &&
          (message.toolCalls ?? []).some((call) => call.id === calls[0]?.id))),
  );
  if (copy?.role !== "assistant") return false;
  const words = typeof drawn.content === "string" ? drawn.content.length : 0;
  const storedWords =
    typeof copy.content === "string" ? copy.content.length : 0;
  if (storedWords < words) return false;
  const storedCalls = new Map(
    (copy.toolCalls ?? []).map((call) => [call.id, call]),
  );
  return calls.every(
    (call) =>
      (storedCalls.get(call.id)?.function.arguments.length ?? -1) >=
      call.function.arguments.length,
  );
}

/**
 * The uploaded id and filename an `Attachment` carries once it is `ready`, read from the
 * `metadata` the composer's `onUpload` stamped on it — see `composer/attachments.ts`. Not the
 * SDK's own `attachment.id`, which is a client-side handle for the upload placeholder rather than
 * the id this deployment stored the file under.
 */
function uploadedAttachment(attachment: Attachment): {
  attachmentId: string;
  filename?: string;
} {
  const metadata = attachment.metadata as
    | { attachmentId?: unknown; filename?: unknown }
    | undefined;
  const attachmentId = metadata?.attachmentId;
  if (typeof attachmentId !== "string") {
    throw new Error("Attachment is missing its uploaded id.");
  }
  const filename =
    typeof metadata?.filename === "string" ? metadata.filename : undefined;
  return filename ? { attachmentId, filename } : { attachmentId };
}

/**
 * One attachment, turned into the part shape a stored message carries.
 *
 * THE MODALITY COMES FROM THE BYTES, NOT FROM `attachment.type`, AND THIS IS THE ONLY PLACE IT CAN.
 *
 * `attachment.type` is the browser's claim, fixed before the upload and never reconciled with what
 * the file turned out to be. The server stopped trusting it — `resolvePart` decides an attachment's
 * modality with `classifyAttachment` on its own sniffed `mimeType` — but that correction lives on
 * the server and never comes back here. What this function writes IS the stored message, so a
 * `document` written here is what every later render of that message reads, for ever: a screenshot
 * whose part the browser mislabelled drew a grey file card over the picture, and the transcript's
 * document probe then paid a whole-file read per render for the privilege.
 *
 * Narrowed through the source union rather than read straight off, for the reason `parkedTiles` in
 * `chat-transcript.tsx` narrows the same field: a `data` source's `mimeType` is `file.type`, the
 * very claim being refused, and only a `url` source has been past the server. `attachmentModality`
 * falls back to the declared type when there is no corroborated one, so an attachment that somehow
 * arrives unuploaded is written exactly as it used to be.
 *
 * The comment this replaces said only "image" and "document" reach here because the composer's
 * upload config accepts no other kind of file. That reason is no longer true — the config's
 * `accept` is now the wildcard, and it is `screenPickedFiles` that holds the line. The conclusion still
 * holds; the justification had rotted, which is why the modality is now derived rather than cast.
 */
function toAttachmentPart(attachment: Attachment) {
  const { attachmentId, filename } = uploadedAttachment(attachment);
  const { source } = attachment;
  const mimeType =
    source.type === "url" && source.mimeType ? source.mimeType : undefined;
  /*
   * The type the server found and the file's size go with the part, so a transcript decides how to
   * show a picture without fetching it: one over `LARGEST_PICTURE_DRAWN_INLINE` is drawn as its
   * file, where a thumbnail would download all of it (up to 100MB) for every reader.
   */
  const size =
    typeof attachment.size === "number" && Number.isFinite(attachment.size)
      ? attachment.size
      : undefined;
  return {
    type: attachmentModality(attachment.type, mimeType),
    source: {
      type: "url" as const,
      value: attachmentUrl(attachmentId),
      ...(mimeType ? { mimeType } : {}),
    },
    metadata: {
      attachmentId,
      ...(filename ? { filename } : {}),
      ...(size !== undefined ? { sizeBytes: size } : {}),
    },
  };
}

/**
 * A plain string when there is nothing attached, exactly as every message in every channel has
 * always been sent — never a single-element array wrapping the same text, which every existing
 * reader would take a different path for no gain. With attachments, the text goes first as its
 * own part and is left out entirely when empty, since an empty text part is noise the model has
 * to read past.
 *
 * Exported for the test that pins this wire format. Reaching it through `deliver`/`say` would mean
 * standing up `useAgent`'s runtime, the thread join and the ready/join gates around it just to
 * observe a pure string-in-object-out mapping — none of that machinery bears on what this function
 * decides, so a narrow export is the honest way to test the contract without restructuring the
 * module around a test.
 */
export function toMessageContent(
  trimmed: string,
  attachments: readonly Attachment[],
) {
  if (attachments.length === 0) return trimmed;
  const refs = attachments.map(toAttachmentPart);
  return trimmed ? [{ type: "text" as const, text: trimmed }, ...refs] : refs;
}

/** A stored message's files, as the composer holds them: `toMessageContent` the other way. */
export function attachmentsOf(message: Message): Attachment[] {
  if (!Array.isArray(message.content)) return [];
  return message.content.flatMap((part) => {
    if (part.type === "text" || !("source" in part)) return [];
    const metadata = part.metadata as
      | { attachmentId?: string; filename?: string; sizeBytes?: number }
      | undefined;
    if (!metadata?.attachmentId) return [];
    return [
      {
        id: metadata.attachmentId,
        type: part.type,
        source: part.source,
        status: "ready",
        metadata,
        ...(metadata.filename ? { filename: metadata.filename } : {}),
        ...(metadata.sizeBytes !== undefined
          ? { size: metadata.sizeBytes }
          : {}),
      } as Attachment,
    ];
  });
}

/** What the roster's "last thing said" reads when a message carried no caption. */
function describeAttachments(attachments: readonly Attachment[]): string {
  if (attachments.length === 1) {
    const { filename } = uploadedAttachment(attachments[0]);
    return filename ? `Sent ${filename}` : "Sent an attachment";
  }
  return `Sent ${attachments.length} attachments`;
}

/** The components this deployment's people wrote, which a Bot draws as tools of those names. */
function authoredComponents(): ReadonlySet<string> {
  return new Set(
    (
      queryClient.getQueryData(publishedPlaygroundQueryOptions().queryKey) ?? []
    ).map((component) => component.name),
  );
}

/**
 * One channel's conversation with one coworker.
 *
 * The local agent id is channel-scoped so two channels with the same coworker keep separate
 * durable threads.
 */
export function ChannelChat({
  channel,
  runtimeAgentId,
  intro,
}: {
  channel: AgentChannel;
  runtimeAgentId: string;
  /**
   * The top of the transcript in place of the Bot's own (`ConversationIntro`): the Chief of Staff's
   * conversation says what lands in it instead of introducing a Bot already named above it.
   */
  intro?: ReactNode;
}) {
  // The core attaches the frontend tool registry; direct agent runs do not.
  const { copilotkit } = useCopilotKit();
  // Mentions are scoped to the channel's permitted agents.
  const { data: agentProfiles } = useQuery(agentListQueryOptions());
  // Which Bots `@` offers beyond the conversation's own: never the coordinator's (the one rule).
  const listed = useListedBot();
  const botProfile = agentProfiles?.find(
    (profile) => profile.id === runtimeAgentId,
  );
  const mayChangeBot = useMayChangeBot(
    channel.id,
    channel.agentIds.length,
    channel.main,
    // The new design leaves it out of a shared conversation and a subthread its Bot drives.
    useRedesign()
      ? { shared: channel.shared, driver: channel.driver }
      : undefined,
  );
  const localAgentId = channelAgentId(channel.id);
  /*
   * The agent this conversation had the last time it was open, so its join resumes the thread from
   * where it left off and is sent only what is new (`kept-agents.ts`).
   */
  const { agent, isReady } = useKeptAgent({
    agentId: localAgentId,
    runtimeAgentId,
    threadId: channel.threadId,
    person: queryClient.getQueryData(currentUserQueryOptions().queryKey)?.id,
    busyElsewhere: () => turnsGoingAway(channel.id) > 0,
    updates: [
      UseAgentUpdate.OnMessagesChanged,
      UseAgentUpdate.OnRunStatusChanged,
    ],
  });
  /*
   * FOR THE AGENT'S TURNS, NOT THE SCREEN'S. A turn goes on after the person leaves this
   * conversation, and a step a rule asks about is still sent to the gate with this conversation,
   * which needs the run's input captured. Leaving lets the observer go, and it stops once the last
   * turn started here (`whileObserved`, below) is over. It used to stop on leaving, and a run that
   * started after that went to the gate under the previous run's id.
   *
   * And the agent is given its own Bot's offer as it is made, so its runs, here or after the person
   * has left, are offered this Bot's tools and never the screen's (`bot-offer.ts`).
   */
  const queries = useQueryClient();
  useEffect(() => {
    offerItsOwnTools(agent, runtimeAgentId, queries);
    return observeApprovalAgent(agent);
  }, [agent, runtimeAgentId, queries]);
  /*
   * What the offer reads about the Bot, read as the conversation opens. A run waits for any of it
   * never read before, so the first message's run left the browser a round trip or more after Send
   * (four on a new conversation: its Bot, its components, what the person may do, its skills).
   */
  useEffect(() => {
    void factsFor(queries, runtimeAgentId);
  }, [runtimeAgentId, queries]);
  // What the run says about itself, as every screen showing a run hears it (`run-status.tsx`): the
  // Bot waiting to try its model again, said on the turn's live line, and a turn answered on another
  // model or without parts of the Bot that didn't load, said above that answer. Subscribed here,
  // before the join below starts, so a reload's replay draws them again. A move that holds for the
  // conversation is read again by the picker, so it shows the model the next message runs on, and
  // picking any other puts it back.
  const {
    reconnecting,
    fallbacks: modelFallbacks,
    partsNotLoaded,
  } = useRunStatus(agent, () => {
    void queryClient.invalidateQueries({
      queryKey: conversationModelQueryOptions(channel.id).queryKey,
    });
  });

  /**
   * First-message seed from the compose screen. It is taken once per mount and retained until the
   * agent has its own messages because joining a fresh thread can temporarily empty the agent.
   */
  const [first] = useState(() => {
    const pending = takeFirstMessage(channel.id);
    // A first message an earlier page kept is decided on once the thread has been read (the join).
    if (!pending) return null;
    const attachments = [...pending.attachments];
    // Drawn with its files, as `deliver` will send it, so they do not appear only once it runs.
    const seed: Message =
      attachments.length > 0
        ? {
            id: newId(),
            role: "user",
            content: toMessageContent(pending.text.trim(), attachments),
          }
        : seedMessage(pending.text, pending.id ?? newId());
    // A run already started with the conversation is sent as that message (`lib/copilot/first-run.ts`).
    return {
      seed,
      text: pending.text,
      attachments,
      started: pending.id !== undefined,
      firstTaskRun: pending.firstTaskRun,
    };
  });
  const seed = first?.seed ?? null;
  /**
   * The person's messages sent from this screen since it opened, each id taken as it is sent (the
   * compose screen's first message included): the canvas opens only for what answers them. Nothing
   * kept from an earlier visit, a pending question or a run that seems to go counts.
   */
  const sentHere = useRef<Set<string>>(new Set(seed ? [seed.id] : undefined));

  /*
   * A CONVERSATION THIS PAGE HAS JUST MADE SENDS ITS FIRST MESSAGE AT ONCE. Its thread is new, so
   * there is nothing to join, no history to read and no voice chat to bring in, and waiting for them
   * held the message in this page for a second or two after it showed as sent. A phone locked or a
   * tab closed in that time lost it: the conversation was made, and opened later empty, with no run
   * in its thread. So the first message leaves before any of that (`deliver`), and the join is not
   * made at all (the join effect): the run streams the turn here itself.
   */
  const fresh = first !== null;
  const firstOfFresh = useRef(fresh);

  /**
   * What this conversation showed the last time it was open, drawn while its history is read again
   * (`lib/copilot/kept-transcripts.ts`). Taken once per mount. None for a conversation just started
   * from the compose screen: it has no history, and its first message is already drawn.
   */
  const [kept] = useState(() =>
    seed === null ? keptTranscript(channel.threadId) : null,
  );

  /** Cleared by the send-on-mount effect without restarting it. */
  const seedRef = useRef(first);

  /** Promise gate for ordering the first message after the thread join when possible. */
  const openJoinGate = useRef<() => void>(() => {});
  const joinGate = useRef<Promise<void> | null>(null);
  if (joinGate.current === null) {
    joinGate.current = new Promise<void>((resolve) => {
      openJoinGate.current = resolve;
    });
  }
  const joinGatePromise = joinGate.current;
  /*
   * How many sends are waiting on the join, and how to end the join's replay for them: see the join
   * effect's `sendWaiting`. And how many times the join has read the store onto the agent, so a send
   * that waited through one doesn't read the same store again (`deliver`).
   */
  const sendsWaitingForJoin = useRef(0);
  const cutJoinForSend = useRef<() => void>(() => {});
  /** Whether the roster said a turn was going here as the latest message was sent (`say`). */
  const workingWhenSent = useRef(false);
  const joinReads = useRef(0);

  /**
   * Opened once the join has replayed the thread, or given up, and before history is read. Every
   * read of the store waits for it; see `pull` below.
   *
   * ONE GATE PER JOIN, AND THE WAIT IS FOR THE NEWEST. The join below can run more than once as
   * the conversation opens: in development React runs it twice on mount (StrictMode, main.tsx), and
   * the conversation's agent is kept and ready at once (`useKeptAgent`), so both runs join the
   * thread; the agent changing, or OpenBot answering again (`joins`), runs it again too. The first
   * join, given up for the second, is over at once, and a gate it opened let a read through before
   * the second had replayed the thread. FOUND BY THE STOCK AG-UI APPROVAL JOURNEY, reloaded a moment
   * after the Bot answered: the sidebar's list arrived and its read merged the whole stored history
   * onto the agent; the second join's replay then rebuilt the agent from the thread's first run and
   * was cut at its deadline before the second, which held the answer; and the opening's own read had
   * been taken over by the list's, so nothing read the store again. The answer was on screen for half
   * a second, then gone until the conversation was opened again. Each join now has a gate of its own,
   * and `joinSettled` waits until the newest join's gate is open.
   */
  const joined = useRef<JoinedGate | null>(null);
  if (joined.current === null) joined.current = joinedGate();
  const joinSettled = useCallback(async () => {
    for (;;) {
      const gate = joined.current;
      if (!gate) return;
      await gate.promise;
      if (joined.current === gate) return;
    }
  }, []);

  /** Promise gate so messages typed before runtime readiness wait instead of being discarded. */
  const openReadyGate = useRef<() => void>(() => {});
  const readyGate = useRef<Promise<void> | null>(null);
  if (readyGate.current === null) {
    readyGate.current = new Promise<void>((resolve) => {
      openReadyGate.current = resolve;
    });
  }
  const readyGatePromise = readyGate.current;
  const isReadyRef = useRef(isReady);
  isReadyRef.current = isReady;

  /*
   * THE AGENT IS READ WHEN IT IS USED, NEVER CAPTURED BEFORE A WAIT. `useAgent` hands back a
   * provisional agent until the proxied one is registered, and a different object afterwards. The
   * stale one still runs and still reaches the thread, so the answer is stored and shows up on the
   * next reload while the rendered agent sits empty. `say` waits, so it spans that swap.
   */
  const agentRef = useRef(agent);
  agentRef.current = agent;
  /**
   * What a run's own snapshot took away in this conversation, kept across the agent `useAgent`
   * swaps in, so no read of the store adds it back (`snapshot-removed.ts`).
   */
  const snapshotRemoved = useRef(new Set<string>());
  /**
   * The reads of this conversation's history that share one request while it is on its way: the
   * opening's, the one after a slow join and the refreshes (`HISTORY_READ_CEILING_MS`).
   */
  const [historyShare] = useState(readShare);
  useEffect(
    () => watchSnapshotRemovals(agent, snapshotRemoved.current),
    [agent],
  );
  /*
   * A LONG CONVERSATION OPENS AT ITS NEWEST MESSAGES. Where the server puts a run's left-out history
   * back (`runHistoryByReference`), the history is read a page at a time: the newest
   * {@link HISTORY_PAGE} messages as it opens, and each older page as the person scrolls back to it
   * (`loadOlder`). Read at the moment of each read, so a server that hasn't said yet is read whole,
   * as before.
   */
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions()).data;
  const pageSizeRef = useRef<number | undefined>(undefined);
  pageSizeRef.current =
    capabilities?.runHistoryByReference === true ? HISTORY_PAGE : undefined;
  // Whether the conversation is shared, read when a kept message is asked of the server.
  const sharedRef = useRef(channel.shared);
  sharedRef.current = channel.shared;
  /**
   * Where the older messages begin when the agent holds only the newest part of the conversation
   * (`olderThan` of the read that brought it): what the next older page is read before. Undefined
   * once the agent holds the conversation from its first message.
   */
  const [olderThan, setOlderThanState] = useState<string | undefined>(
    undefined,
  );
  const olderThanRef = useRef<string | undefined>(undefined);
  /** This screen, as the one holding part of the conversation's history (`holdPartOfHistory`). */
  const [historyHolder] = useState(() => ({}));
  const setOlderThan = useCallback(
    (next: string | undefined) => {
      olderThanRef.current = next;
      setOlderThanState(next);
      // Its runs carry only what it holds, and the server puts the rest back (`run-parts.ts`).
      holdPartOfHistory(channel.threadId, next !== undefined, historyHolder);
    },
    [channel.threadId, historyHolder],
  );
  useEffect(
    () => () => holdPartOfHistory(channel.threadId, false, historyHolder),
    [channel.threadId, historyHolder],
  );
  /*
   * A CONVERSATION FOLLOWED LIVE KEEPS ITS OLDER STEPS' RESULTS SHORT: a long result a page of
   * messages back is cut to what its line reads of it, and read back whole when its step is opened
   * (`live-window.ts`). Where the server puts a run's left-out history back. A turn of 1,712 steps
   * crashed the tab that followed it (the nightly soak).
   */
  useEffect(
    () =>
      holdLiveWindow(agent, {
        allowed: () => pageSizeRef.current !== undefined,
        threadId: channel.threadId,
        agentId: runtimeAgentId,
      }),
    [agent, channel.threadId, runtimeAgentId],
  );
  /*
   * ITS OLDER STEPS SETTLE OFF THE AGENT once a turn has made many of them, and are drawn in front of
   * what the agent holds (`live-window.ts`, `withSettled`): drawn again when they change, and let go
   * when this screen closes.
   */
  useSyncExternalStore(onSettled, settledCount);
  /** How many messages of the older pages read so far could not be read: said with the newest's. */
  const olderUnreadable = useRef(0);
  /*
   * A paged read merged onto the agent: the stored page put in with what the agent holds, as every
   * read is, and where the older messages begin now. A page that reached the first message leaves
   * nothing older. One that meets what the agent holds leaves the agent's own beginning as it was.
   * One that doesn't meet it (the agent held nothing, or only the start of a join's replay) is where
   * the conversation on screen begins, and nothing older than it stays (`meetingNewestPage`).
   */
  const mergeRead = useCallback(
    (held: Message[], stored: StoredThread, merged: Message[]): Message[] => {
      if (stored.availability !== "ready") return merged;
      if (stored.olderThan === undefined) {
        if (olderThanRef.current !== undefined) setOlderThan(undefined);
        return merged;
      }
      const first = stored.messages[0];
      const meets =
        first !== undefined && held.some((message) => message.id === first.id);
      if (meets && held.length > 0) return merged;
      // Or meets the steps settled before what the agent holds (`live-window.ts`).
      if (first !== undefined && isSettled(channel.threadId, first.id))
        return merged;
      olderUnreadable.current = 0;
      // A newest page apart from the steps settled before it: read back from as a fresh opening is.
      forgetSettled(channel.threadId);
      setOlderThan(stored.olderThan);
      return meetingNewestPage(merged, held, stored.messages);
    },
    [setOlderThan, channel.threadId],
  );
  const voiceArchive = useVoiceArchive(channel.id);
  const [voiceContextNotice, setVoiceContextNotice] = useState<string | null>(
    null,
  );

  /**
   * History has been asked for and has not arrived. True for a channel opened from the roster, where
   * an empty transcript is also a real answer; false for one started from the compose screen, which
   * already has the message that started it.
   */
  const [restoring, setRestoring] = useState(seed === null);
  /**
   * The join is replaying the thread's history, and has not found a turn still going in it.
   *
   * `connectAgent` holds `agent.isRunning` true for the whole replay whether or not anything is
   * running, so a Stop drawn from it showed for as long as a conversation took to load, with no run
   * for it to reach. Cleared when the join turns out to carry the Bot's answer (`onAnswering`), which
   * is a run Stop does reach, and when the join is over.
   */
  const [replaying, setReplayingState] = useState(false);
  /** `replaying` as of now, for `say`, which decides before the next render. */
  const replayingRef = useRef(false);
  const setReplaying = useCallback((now: boolean) => {
    replayingRef.current = now;
    setReplayingState(now);
  }, []);
  /**
   * The person's message sent and not yet on the agent: drawn at the end of the transcript from the
   * frame it is sent until `deliver` has put it on the agent, or let it go. See `say`.
   */
  const [outgoing, setOutgoing] = useState<Message | null>(null);
  /**
   * The stored history, read alongside the join and drawn while the join replays the thread.
   *
   * A slow replay used to leave a conversation that already had something to show blank until the
   * replay was over. It is kept here rather than on the agent because the join empties the agent
   * when it starts, and anything put on the agent before the replay ends has its replayed text
   * appended to it a second time. It is let go when the join turns out to carry the Bot's answer,
   * and otherwise only once the history that replaces it is on the agent: let go when the join
   * ended, it left the half-replayed agent on screen until that read landed, and the history then
   * came back as if it had just arrived, every reply typed out again.
   */
  const [earlyHistory, setEarlyHistory] = useState<Message[] | null>(null);
  /**
   * How many stored turns this app could not read.
   *
   * Held rather than derived, because the transcript is the running agent's once history is handed
   * over: `agent.messages` is what was restored, and what was dropped on the way in is not
   * recoverable from it.
   */
  const [unreadable, setUnreadable] = useState(0);
  const [historyAvailability, setHistoryAvailability] = useState<
    "ready" | "unavailable"
  >("ready");
  const [historyReadFailed, setHistoryReadFailed] = useState(false);
  /**
   * Every try at reading what's new failed, with the history on screen: said over the bottom of the
   * view with Try again (`newsRetry`), never as earlier messages lost. See `pull`.
   */
  const [newerReadFailed, setNewerReadFailed] = useState(false);
  const newsRetry = useRef<(() => void) | null>(null);
  /**
   * Why the last run ended without an answer, drawn under the transcript.
   *
   * Set by a turn of this mount that fails, and on joining the thread when the history it replays
   * ends in a failed run (`followLastRun`), so the failure is still there after a reload. Cleared by
   * the next turn.
   */
  /*
   * Its sentence, or the server's refusal kept whole when it is OpenBot holding off (drawn calmly),
   * with the RUN_ERROR's code where it carried one (`BOT_KEY_REFUSED` draws the way to the key).
   */
  const [runError, setRunError] = useState<RunFailure | null>(null);
  /**
   * The way on a send the server refused for good offers (`sayUnsaid`, `sendRefused`): a new
   * conversation with the Bots the message was for, carrying its words. Drawn only while the ending
   * it was said with (`for`) is the one shown.
   */
  const [refusedWay, setRefusedWay] = useState<{
    for: RunFailure;
    botIds: string[];
    text: string;
  } | null>(null);
  /**
   * The person's message whose turn they stopped with Stop, so the turn says it was stopped once it
   * is over. A later turn starts from another message, so it is said only under the turn stopped.
   */
  const [stoppedByPerson, setStoppedByPerson] = useState<string | null>(null);
  /**
   * The message of the last turn that failed before any run began, its words back in the box: Try
   * again sends them from there and takes this copy off the screen. Cleared by the next turn.
   */
  const [unsentTurn, setUnsentTurn] = useState<string | null>(null);
  // The same, for a look at the thread that outlives a render (`watchForLateArrival`).
  const unsentTurnRef = useRef(unsentTurn);
  unsentTurnRef.current = unsentTurn;
  /**
   * The id the next message sent from here goes under: Try again's, the id the message that never
   * reached the server first went under. Sent again under it, a copy the server did get after all
   * (its request arrived as the page went) is one it can tell, and refuses.
   */
  const sendAgainAs = useRef<string | null>(null);
  /**
   * Whether Stop was pressed before any message of the conversation was in, so the turn it ended has
   * no message to name yet. It is named once the history is in, and forgotten if a turn starts first.
   */
  const [stoppedUnread, setStoppedUnread] = useState(false);
  /** When the turn the person stopped would have gone on at a usage limit's reset (`stopResume`). */
  const [stoppedResume, setStoppedResume] = useState<number | null>(null);
  // A hold is about now: said until the organization answers again, then gone (lib/held-ends.ts).
  useClearWhenHoldEnds(runError, () =>
    setRunError((shown) => (shown === runError ? null : shown)),
  );
  /*
   * A turn that failed reads the conversation again: if the person lost its Bot meanwhile (its share
   * taken, or deleted), the server says so on the conversation (`unavailableBot`): a notice over the
   * box to write in names the Bot and who to ask, and the box turns off.
   */
  useEffect(() => {
    if (runError)
      void queryClient.invalidateQueries({
        queryKey: channelKeys.detail(channel.id),
      });
  }, [runError, channel.id]);
  /**
   * The turns of this mount the server refused for the person, by the id of the person's message:
   * the sentence it said (`refusedForPerson`). Unlike `runError`, the next turn doesn't clear one:
   * each stays under its own message. Two refused in a row drew one notice, the second's, and the
   * first message was left looking as if it had never been answered.
   */
  /** The refused messages sent again from here (`sendAgain`). */
  const [sentAgain, setSentAgain] = useState<ReadonlySet<string>>(new Set());
  const [refusals, setRefusals] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  /** The person's message the turn going here sent: where a refusal of it is drawn. */
  const turnMessageId = useRef<string | null>(null);
  /** The watch on the send going here until its run starts on the server (`watchSendStall`). */
  const sendStall = useRef<ReturnType<typeof watchSendStall> | null>(null);
  // Mount reads and Bot refreshes share one ordering: only the newest read owns the notice.
  const historyReadVersion = useRef(0);
  useEffect(() => {
    if (isReady) openReadyGate.current();
  }, [isReady]);

  /**
   * WHEN OPENBOT ANSWERS AGAIN, A CONVERSATION THAT HAD NO ANSWER FILLS IN BY ITSELF. Inside OpenBot
   * Desktop connected to an OpenBot somewhere else, a conversation opened while that OpenBot did not
   * answer has nothing to show: its join and the read of its history both came back from the relay.
   * It used to stay that way until the person opened another conversation and came back. Now, when
   * the connection line clears, a conversation whose join or read had no answer asks again: with an
   * empty transcript it joins its thread again (`joins` reruns the join below), which also brings the
   * runtime's connection back; with a transcript, it reads the stored history again and merges it,
   * so a replay is never laid over messages already on screen.
   */
  const [joins, setJoins] = useState(0);
  /**
   * How many times the message box has been opened again: once for a first message put back after
   * it first opened, which it reads from its draft only as it opens.
   */
  const [composerOpenings, setComposerOpenings] = useState(0);
  // And once more for words put back by Cancel on "Which task?" (`put-back.ts`).
  useEffect(
    () =>
      listenForPutBack(channel.id, () =>
        setComposerOpenings((count) => count + 1),
      ),
    [channel.id],
  );
  const unanswered = useRef(false);
  const connection = useConnectionLost();
  useReconnected(() => {
    if (!unanswered.current) return;
    unanswered.current = false;
    if (agentRef.current.messages.length === 0) setJoins((count) => count + 1);
    else pullHistoryRef.current?.();
  });

  // Join the gateway socket, restore durable history, then release the first-message gate. `joins`
  // is the join asked for again when OpenBot answers again.
  useEffect(() => {
    if (!isReady) return;
    // Just made here: nothing to join or read, and the first message is not held for it (`fresh`).
    // Asked again when OpenBot answers again (`joins`), it is joined as any conversation is.
    if (fresh && joins === 0) {
      joined.current?.open();
      openJoinGate.current();
      return;
    }
    let current = true;
    /*
     * THE AGENT KEPT FROM LAST TIME IS STILL JOINED, ITS BOT STILL ANSWERING (`liveJoin`): what it
     * holds is the conversation as it is, and it goes on streaming in. So it is drawn as it stands,
     * and nothing is joined or read over it. Joined again, the stored copy drawn meanwhile has the
     * command the Bot is running but not its end, and read "Run a command, interrupted" until the
     * new join caught up. Once that join is over, the conversation joins as any does, from where it
     * left off, which brings in anything it did not hear and reads the history.
     */
    if (liveJoin(agent)) {
      setRestoring(false);
      joined.current?.open();
      openJoinGate.current();
      void joinsEnded(agent).then(() => {
        if (current) setJoins((count) => count + 1);
      });
      return () => {
        current = false;
      };
    }
    const version = ++historyReadVersion.current;
    // This join's own gate: reads wait for this join, not one an earlier run of this effect made
    // (`joinSettled`). Whoever waits on the earlier gate is let through once this one opens.
    const previousGate = joined.current;
    const gate = joinedGate();
    joined.current = gate;
    if (previousGate) void gate.promise.then(previousGate.open);
    /*
     * A MESSAGE WAITING TO GO ENDS THE REPLAY THEN, NOT AT THE DEADLINE. The store's copy of the
     * history is what a join cut short is followed by anyway (the read below), and a message waiting
     * was held for the rest of the replay for nothing: every send from Home waited the whole
     * `JOIN_DEADLINE_MS` behind a long main chat's replay, then the read, before its run left (1.8 s
     * in Chromium, 2 s in WebKit, measured). Only the wait ends sooner: a join carrying a turn the Bot
     * is still writing is kept exactly as at the deadline (`answering`), and the message waits as
     * queued behind it. A turn this page hasn't heard of yet (a page just loaded, opened from a link,
     * a run started on another device) is not waited for: the server refuses the message's run as
     * busy (`lockRefused`), the turn is followed here to its end (`followRefusingRun`), and the
     * message waits as queued and goes once the Bot is free, after its reply
     * (send-into-unseen-turn.test.tsx). See `deliver`.
     */
    const sendWaiting = new Promise<void>((resolve) => {
      cutJoinForSend.current = resolve;
      if (sendsWaitingForJoin.current > 0) resolve();
    });
    // Before the connect: it is handed the subscribers the agent has when it starts.
    const lastRun = followLastRun(agent);
    /*
     * An agent kept from the last time this conversation was open resumes the thread, and is sent
     * only what it has not had: a join that brings no run says nothing of how the last one ended.
     * The agent heard that run itself, whenever it was, so that is asked instead.
     */
    const story = () =>
      lastRun.runId() === null ? (heardRuns(agent) ?? lastRun) : lastRun;
    setReplaying(true);
    /*
     * THE STORED HISTORY IS ASKED FOR WITH THE JOIN, NOT AFTER IT, so a conversation shows what it
     * holds while a slow replay is still on its way. Only drawn from `earlyHistory`, never set on the
     * agent: see there. Not drawn once the join has found the Bot answering, whose replay is then the
     * screen's, nor once the join is over, nor when a later read has taken over the notice.
     */
    let joinOver = false;
    let answering = false;
    // Ended at the deadline with a run the replay had open and none going on the server (`reachable`).
    let replayOpenButOver = false;
    // This run's stored copy is on screen, so the cleanup has it to take down.
    let earlyUp = false;
    // Shared, so every read of this opening is this one request: see `HISTORY_READ_CEILING_MS`.
    // Only what is newer than what was kept, when anything was (`historyAnchor`).
    const opening = {
      share: historyShare,
      known: kept?.messages,
      knownUnreadable: kept?.unreadable,
      knownOlderThan: kept?.olderThan,
      pageSize: pageSizeRef.current,
    };
    const early = readThreadMessages(channel.threadId, runtimeAgentId, opening);
    void early.then((stored) => {
      if (
        current &&
        !joinOver &&
        !answering &&
        version === historyReadVersion.current &&
        stored.availability === "ready"
      ) {
        // A read that worked owns the notice, or an earlier failure is said above the history.
        setUnreadable(stored.unreadable);
        setHistoryAvailability("ready");
        setHistoryReadFailed(false);
        // An empty store has nothing to show early: the conversation goes on loading as before.
        if (stored.messages.length === 0) return;
        earlyUp = true;
        setEarlyHistory(withCurrentA2uiVersions(stored.messages));
        setRestoring(false);
      }
    });

    void (async () => {
      let joined: "connected" | "deadline" | "gave up" = "deadline";
      // How a kept join's turn was found to have ended, and how to stop watching it.
      let keptEnded: QuietEnding | null = null;
      // The run the join last heard start, to ask how it ended.
      let keptRunId: string | null = null;
      let stopKept = () => {};
      try {
        // Bounded, and finished when it returns; `join-thread.ts` has why that matters.
        joined = await joinWithin({
          // A turn too: restoring a thread can run the calls it left unanswered.
          connect: whileObserved(agent, () => joinKept(copilotkit, agent)),
          deadline: Promise.race([afterMs(JOIN_DEADLINE_MS), sendWaiting]),
          detach: () => agent.detachActiveRun(),
          /*
           * A Bot still answering keeps the join, which streams the rest of its reply in. Heard from
           * the replay, or from the roster when the replay is slower than the deadline: a step of
           * 20 lookups replays its calls and the answers so far, and ended at the deadline, the 9
           * still running never reached this screen, the composer sent the next message at once,
           * and it went out saying those 9 had been interrupted. The gateway ends the join itself
           * once the thread's run is over, so a roster that is late to clear cannot hold it open.
           */
          /*
           * NOT THIS PAGE'S OWN MESSAGE WAITING TO GO. A message sent as the conversation opens
           * (Home's Send, a new subthread's first) lights the roster's row at once (`duringTurn`), and
           * read as a Bot answering it kept the join for a turn that could not start until the join
           * was over: the message waited, drawn as sent, with "Thinking" under it.
           */
          answering: () =>
            lastRun.running() ||
            (turnsRef.current === 0 && rosterSaysWorking(channel.id)) ||
            /*
             * NOR A TURN THE ROSTER KNEW OF BEFORE THIS PAGE'S OWN MESSAGE WAS SENT, WHEN THAT
             * MESSAGE ENDS THE REPLAY EARLY. The replay may not have reached the run going yet, so
             * it is asked about as the roster's turn always is (`reachable`): live, the join is
             * kept and the message queues behind it, as when the replay got there first.
             */
            (sendsWaitingForJoin.current > 0 && workingWhenSent.current),
          /*
           * A turn the replay has carried is being heard. One only the roster knows of is checked
           * with the server, which is asked the way a quiet run is: when it cannot answer, nothing
           * is coming down this join, and keeping it kept the conversation shut for good.
           */
          /*
           * BUT A RUN THE REPLAY HAS OPEN MAY BE HISTORY STILL ON ITS WAY. Seen in the nightly soak,
           * opening a conversation with one long turn (thirty meetings read in 1,650 parts, a run for
           * each of thirty DMs' approvals, 13,000 events, 40 MB): at the deadline the replay was part
           * way through one of the turn's old runs, so the join was kept as for a Bot answering. The
           * stored copy, answer and all, was taken down for the half-replayed thread, and the rest of
           * the replay was drawn event by event for minutes, each event copying the whole thread
           * (AG-UI's apply), with the Bot shown working. The answer had not come back when the tab
           * gave out.
           *
           * So a run the replay has open is checked with the server too, as one only the roster knows
           * of is. In a conversation with no run going, nor one the roster knows of, the join is
           * ended at the deadline, as a slow one is: the stored copy stays up and the history read
           * takes its place, the whole thread in one read. A run that will never end (its server
           * stopped under it) is said so as before: see `replayOpenButOver`.
           */
          reachable: async () => {
            const replayOpen = lastRun.running();
            const liveness = await askRunLiveness(channel.id, {
              answerMs: JOIN_LIVENESS_MS,
            });
            if (
              replayOpen &&
              liveness === "over" &&
              !rosterSaysWorking(channel.id)
            ) {
              replayOpenButOver = true;
              return false;
            }
            /*
             * NOR ONE ONLY THE ROSTER KNOWS OF, WHEN THE SERVER SAYS NONE IS GOING ("over"). Kept
             * for it, the join waited for the whole replay, or for the quiet watch when the replay
             * never ended, and a message sent as the conversation opened waited behind it (seen in
             * real use: a replay 3 s slow held Home's send until it ended).
             */
            return replayOpen || liveness === "live";
          },
          onAnswering: () => {
            answering = true;
            if (current) {
              earlyUp = false;
              setRestoring(false);
              setReplaying(false);
              setEarlyHistory(null);
            }
          },
          /*
           * A turn kept for is watched as a turn sent from here is: gone quiet, the server is asked
           * whether the conversation still has a run, and a run that is over, or a server that can't
           * say, ends the join with a notice. See `keptUntil`.
           */
          keptUntil: () => {
            const quiet = watchQuietRun({
              ask: (asked) => askRunLiveness(channel.id, asked),
              quietMs: quietRunPeriod.ms,
              // Going on the server with nothing heard here: followed by a join of its own below.
              silentAfter: SILENT_AFTER_ASKS,
              // Its socket gone, which can't come back on its spent token: the same, at once.
              realtime: realtimeTrouble(agent),
              // What the server says of the run elsewhere reaches this watch too (`run-truth.ts`).
              conversationId: channel.id,
            });
            const hearing = agent.subscribe({
              onEvent: ({ event }) => {
                if (
                  event.type === EventType.RUN_FINISHED ||
                  event.type === EventType.RUN_ERROR
                )
                  quiet.rest();
                else quiet.heard();
              },
            });
            stopKept = () => {
              quiet.stop();
              hearing.unsubscribe();
            };
            return quiet.over.then((outcome) => {
              keptEnded = outcome;
              hearing.unsubscribe();
            });
          },
        });
      } catch {
        /*
         * A join that throws is a join that is over. It must not take the gate with it: everything
         * typed afterwards waits on that gate, so a throw here would silence the conversation
         * rather than degrade it. History is restored below either way.
         */
        unanswered.current = true;
      } finally {
        stopKept();
        keptRunId = story().runId();
        lastRun.stop();
        joinOver = true;
        // The stored copy stays up until the history below is on the agent: see `earlyHistory`.
        if (current) setReplaying(false);
        gate.open();
      }
      /*
       * A JOIN ENDED WITH A RUN THE REPLAY HAD OPEN AND NONE GOING ON THE SERVER: HISTORY, OR A RUN
       * THAT WILL NEVER END. The stored history tells them apart: where its turn has its answer, the
       * replay was only part way through the thread's past. Where it has none, the run stopped under
       * its server (found on a person's 1.1.2 Desktop: Docker started the server again mid-turn), and
       * it is said so exactly as a join kept for it says once its quiet watch finds it over.
       */
      if (replayOpenButOver && keptEnded === null) {
        const stored = await early;
        if (stored.availability !== "ready" || !turnAnswered(stored.messages))
          keptEnded = "over" as QuietEnding;
      }
      /*
       * The turn the join was kept for had ended without a word reaching here: say so, unless the
       * server says its run finished. Its reply is then the one the history read below brings in.
       */
      // What this join said of a turn that ended unheard, for a turn it then finds went on.
      let saidStopped: Failure | null = null;
      if (
        keptEnded !== null &&
        keptEnded !== "silent" &&
        current &&
        turnsRef.current === 0
      ) {
        setRestoring(false);
        // Finished, or waiting on the person's answer on a card: neither stopped (`endedWhole`).
        const ending =
          keptEnded === "over" && keptRunId !== null
            ? await askRunEnding(channel.id, keptRunId)
            : null;
        const finished = ending !== null && endedWhole(ending);
        // Not a turn the server says it is still carrying on: see `carriedByServer`.
        if (
          !finished &&
          current &&
          turnsRef.current === 0 &&
          !carriedByServerRef.current
        ) {
          // One that failed is said in the words the server keeps for it (`run-failure.ts`).
          const why =
            ending === "stopped" && keptRunId !== null
              ? await askRunFailure(channel.id, keptRunId)
              : null;
          if (
            why !== "refused" &&
            current &&
            turnsRef.current === 0 &&
            !carriedByServerRef.current
          ) {
            // A run that was stopped is said as a stop, never as one cut off (`RunEnding`).
            saidStopped =
              ending === "cancelled"
                ? ({ message: TURN_STOPPED, ending: "stopped" } as TurnEnding)
                : (why ?? {
                    message:
                      keptEnded === "over"
                        ? RUN_ENDED_UNHEARD
                        : RUN_UNREACHABLE,
                  });
            setRunError(saidStopped);
          }
        }
      }
      /*
       * The last run failed, so say so again, as the turn did when it failed. Only from a replay
       * that finished: one ended at the deadline may stop short of the run that answered. Not over
       * a turn already waiting to go, which clears it the moment it starts.
       */
      /*
       * And how it ended whatever way it did: a failure in its own words, its model declining, or a
       * stop, each said again as the turn said it live.
       */
      const ended = joined === "connected" ? story().ending() : null;
      if (ended !== null && current && turnsRef.current === 0)
        setRunError((shown) => shown ?? ended);

      /*
       * A READ THAT FAILED ON OPENING IS ASKED AGAIN BEFORE IT IS ANNOUNCED. Its deadline is short so
       * the message waiting behind it is not held up, and a read that was only slow (a link busy
       * with a large picture going up or coming down) used to say "Couldn't load earlier messages"
       * about a conversation that had lost nothing. So a failed read here releases the gate as
       * before and hands over to the refresh below, which tries again the same way it does for a
       * Bot's turn and says the history is unavailable only when every try has failed.
       */
      let askAgain = false;
      try {
        /*
         * The read taken with the join, when it worked and the join was not kept for a turn still
         * going, which has added to the store since. Not `keptRunId`, which names the last run the
         * replay heard start, finished or not, and so is set for nearly every thread.
         */
        const held = answering ? null : await early;
        /*
         * IT IS OLDER THAN THE REPLAY, so it stands in for a read after it only where merging it
         * changes no reply the replay drew. A turn still going when it was taken is in it only in
         * part, and where the replay drew that reply in pieces (the gateway drops some), the
         * store's copy wins the merge: the reply was left cut short at the early read's part.
         * Such a read is the screen's only when the store can't be read again.
         */
        const usable =
          held?.availability === "ready" &&
          !(
            joined === "connected" &&
            rewritesReply(agent.messages, held.messages)
          )
            ? held
            : null;
        /*
         * THE OPENING'S READ IS THE HISTORY, WHETHER THE REPLAY FINISHED OR WAS CUT AT THE DEADLINE.
         * A replay that finished leaves nothing the usable read lacks. One cut short at the deadline
         * used to be followed by a second read of the same newest page, in case a turn that ended
         * just before opening was not in the store yet when the first was taken.
         *
         * FOUND IN A COLD LOAD MEASURED IN CHROMIUM AND WEBKIT (1 Jan 2027): every long
         * main chat's replay is slower than the deadline, so every cold open read its newest page
         * twice, the second a moment after the first had drawn it, holding one of the page's few
         * places (`REQUESTS_AT_ONCE`) for nothing. A store still behind is what the roster's line
         * is for: a line the history doesn't hold is read after it, with retries while the store
         * catches up (`pull`, the news below). Asked again only when there is no usable read: the
         * join was kept for a turn still going, or the opening's read failed.
         */
        const fresh =
          usable !== null
            ? usable
            : // The opening's read, if it is still on its way: asked again, a long history is
              // built again from the start.
              await readThreadMessages(
                channel.threadId,
                runtimeAgentId,
                opening,
              );
        // A read that worked counts: one failing after it does not say the history is lost.
        const stored =
          fresh.availability === "unavailable" && usable !== null
            ? usable
            : fresh;
        const isCurrent = current && version === historyReadVersion.current;
        if (isCurrent) {
          // The gateway snapshot can lag the store. Keep its valid local rows even when the
          // corresponding stored row is unreadable, while restoring other readable additions.
          // The snapshot's interfaces are read in the A2UI version CopilotKit reads now, as the
          // store's are (thread-messages.ts), or the local copy kept here would not draw.
          const held = withCurrentA2uiVersions(agent.messages);
          const messages = mergeRead(
            held,
            stored,
            mergeStoredMessages(held, stored.messages, {
              removed: snapshotRemoved.current,
            }),
          );
          if (messages !== agent.messages) agent.setMessages(messages);
          /*
           * A call the newest turn left waiting on the person reaches its card, whether the join
           * finished (the SDK has handed it over already, and nothing is done twice) or was ended at
           * its deadline and the store's copy took its place. See `waiting-calls.ts`.
           */
          handWaitingCallsOver(copilotkit, agent);
        }
        /*
         * Said on screen rather than only counted. A turn the history store holds and this app cannot
         * parse is left out of the transcript, and a record people read back must not have a hole in
         * it that nothing accounts for. Set even when nothing was restored: a thread whose every turn
         * is unreadable is exactly the case where silence would read as "this conversation is empty".
         */
        if (isCurrent && stored.availability === "unavailable") {
          askAgain = true;
          // Still an unanswered read for the reconnect to ask again about, whatever the retries do.
          unanswered.current = true;
        } else if (isCurrent) {
          // The store, read just now and on the agent: a send that waited on this join doesn't read it again.
          joinReads.current += 1;
          setUnreadable(stored.unreadable);
          setHistoryAvailability("ready");
          setHistoryReadFailed(false);
          /*
           * A FIRST MESSAGE AN EARLIER PAGE KEPT GOES BACK IN THE BOX ONLY IF THE SERVER NEVER GOT IT.
           * Its page can die after the server has started the run and before the run's start reaches
           * it, and the words then came back under their own answer, asking to be sent twice. So it is
           * decided now the thread has been read: a message of the person's in it, stored or
           * replayed by the join, is the server having it (a run it took carries the message), and
           * the kept copy is let go. See `kept-first-message.ts`.
           */
          const delivered =
            stored.messages.some((message) => message.role === "user") ||
            agent.messages.some((message) => message.role === "user");
          /*
           * Never one a page still open is sending: a tab closed in the middle leaves it to the next
           * page, another tab still sending keeps it. One this page waited on is decided on the
           * thread read again, as the one read here is older than its page going.
           */
          const still = () => current;
          // The newest page again, as the opening reads it: never the whole conversation.
          const readAgain = async () => {
            const again = await readThreadMessages(
              channel.threadId,
              runtimeAgentId,
              { pageSize: pageSizeRef.current },
            );
            return again.availability === "ready" ? again.messages : null;
          };
          /*
           * A kept message not in that page, when the page is not the whole conversation (it moved on
           * past the message, from a phone, say): the server is asked for that one message, so a
           * message it has is never offered to send again (`serverHasMessage`).
           */
          const askServer =
            stored.olderThan !== undefined
              ? (id: string) =>
                  serverHasMessage(
                    { id: channel.id, shared: sharedRef.current },
                    runtimeAgentId,
                    id,
                  )
              : undefined;
          void putBackFirstMessage(
            channel.id,
            delivered,
            still,
            readAgain,
          ).then((putBack) => {
            if (putBack && still()) setComposerOpenings((count) => count + 1);
          });
          /*
           * AND ANY MESSAGE AN EARLIER PAGE DREW AS SENT AND WAS GONE BEFORE IT LEFT (`keepUnsent`):
           * back in the box, said as not sent, unless the thread has it: the message under its own
           * id, never one whose words only match it.
           */
          const inThread = new Set(
            [...stored.messages, ...agent.messages].map(({ id }) => id),
          );
          // What a failed send put in the box while its page went away, when the server had the
          // message after all: out of the box again, by its id (`takeBackDelivered`). Never while
          // the page that put it there is still open, as above.
          void takeBackDelivered(
            channel.id,
            inThread,
            still,
            readAgain,
            askServer,
          ).then((changed) => {
            if (changed && still()) setComposerOpenings((count) => count + 1);
          });
          void putBackUnsent(
            channel.id,
            inThread,
            still,
            readAgain,
            askServer,
          ).then((unsent) => {
            if (unsent === null || !still()) return;
            if (unsent.said === "put back")
              setComposerOpenings((count) => count + 1);
            const said = turnsRef.current === 0;
            if (said) {
              // Try again sends it under the id it first went under (`sendUnsentAgain`).
              unsentTurnRef.current = unsent.id;
              setUnsentTurn(unsent.id);
              setRunError((shown) => shown ?? { message: NOT_SENT });
              // The server never had it: nothing there says so (`recordNeverLeft`).
              recordNeverLeft("earlier_page_lost");
            }
            /*
             * One read said it never arrived, but a request that left just before its page went can
             * land after that read: the thread is looked at again, for a while, and a message that
             * shows is taken back out of the box and no longer said as not sent. Never once Try
             * again sent it, nor once the box changed (`watchForLateArrival`).
             */
            const { putBack } = unsent;
            if (!putBack) return;
            void watchForLateArrival(
              channel.id,
              putBack,
              readAgain,
              () => still() && (!said || unsentTurnRef.current === putBack.id),
            ).then((arrived) => {
              if (!arrived || !still()) return;
              if (said) {
                unsentTurnRef.current = null;
                setUnsentTurn(null);
                setRunError((shown) =>
                  shown?.message === NOT_SENT ? null : shown,
                );
              }
              if (arrived.tookOut) setComposerOpenings((count) => count + 1);
              pullHistoryRef.current?.();
            });
          });
        }
      } finally {
        // Cleared on failure too: placeholders over an empty transcript promise messages that are
        // never coming. The stored copy goes in the same commit as the history takes its place.
        // EXCEPT A READ STILL ON ITS WAY, which the refresh below waits for: the history of a long
        // conversation is coming, and the placeholder says so until it is here or every try has
        // failed (`pull`). Taken down here, the conversation showed as empty in the meantime.
        /*
         * NOR WHEN A LATER READ HAS TAKEN THE HISTORY OVER: it puts what it reads on the agent and
         * takes the placeholder and the stored copy down itself (`pull`). Taken down here, a reload of
         * a long conversation showed it empty until that read landed: the line the conversation list
         * brought in a moment after the conversation opened was read for while this read was out.
         */
        const takenOver = version !== historyReadVersion.current;
        if (current) earlyUp = false;
        if (current && !takenOver) {
          if (!(askAgain && pullHistoryRef.current)) setRestoring(false);
          setEarlyHistory(null);
        }
        // Release even on join/restore failure; the gate orders messages, not withholds them.
        openJoinGate.current();
      }
      if (askAgain && current) pullHistoryRef.current?.({ opening: true });
      /*
       * A FAILURE THIS PAGE HEARD ITSELF IS NOT FORGOTTEN BECAUSE THE JOIN WAS SLOW. FOUND ON OPENBOT
       * CLOUD, 2026-12-04: a person left a conversation on his phone while its Bot worked, the
       * Bot's model connection dropped two minutes in and the run ended in a RUN_ERROR, and he came
       * back to the Bot's last line, "I'll check options for both days so the drafts are clear.",
       * with no notice, no Continue and nothing working. The agent kept for the conversation had
       * heard that RUN_ERROR, but the join that resumed the thread took longer than its deadline,
       * and a failure is said above only from a join that finished.
       *
       * AND A RELOAD ON A SLOW LINK. With no agent kept (a reload, a page opened again) the join is
       * the only record of how the last run ended, and one cut at its deadline may not have reached
       * it: the conversation opened on its history with nothing said, as above.
       *
       * So when the join did not finish, the server is asked how the thread's last run ended
       * (`lastRun` on the join token, as a thread's status says whether its last run failed). A last
       * run that failed is said again: in its own words where this page heard them (the replay, or
       * the kept agent) or the server keeps them (`run-failure.ts`), otherwise as a turn that
       * stopped part way, with Continue. A server from
       * before `lastRun` is asked about the run the kept agent heard fail. Asked after the history
       * is in, so the conversation is never held for it.
       */
      /*
       * NOR WHEN THE REPLAY NEVER HEARD HOW THE LAST RUN ENDED. SEEN IN REAL USE, 12 DEC 2026: the
       * service that carries a run's events stalled, the server failed the run because it could not
       * deliver them ("Timed out trying to durably deliver runner events"), and the run's end was
       * never written. Live, the page asked the server and said "The Bot stopped before it finished";
       * reloaded, the replay ended on the run's last words with no end, and nothing was said. The
       * server keeps how the run ended either way, so it is asked here too, and the notice is the same
       * live and after a reload.
       */
      // And when the join failed, or brought no run at all: one rule (`asksHowLastRunEnded`).
      if (
        asksHowLastRunEnded({
          joined: joined === "connected",
          broke: lastRun.broke(),
          running: lastRun.running(),
          heardRun: lastRun.runId(),
          saidFromReplay: ended !== null,
          saidFromKept: keptEnded !== null || saidStopped !== null,
        }) &&
        current &&
        turnsRef.current === 0
      ) {
        // What this page heard of the last run: the join's own, or else the kept agent's.
        const replayHeard = lastRun.runId() !== null;
        const heard = replayHeard ? lastRun : (heardRuns(agent) ?? lastRun);
        const said = await lastRunFailure({
          conversationId: channel.id,
          heardByKeptAgent: !replayHeard,
          heardRun: heard.runId(),
          heardFailure: heard.failure(),
          heardCode: heard.failureCode(),
          // Kept from a turn the server refused: drawn under its message (`refusedRun`).
          refusedAt: async () => {
            try {
              const turns = await queryClient.fetchQuery(
                refusedTurnsQueryOptions(channel.id),
              );
              return turns.map((turn) => turn.createdAt);
            } catch {
              return [];
            }
          },
          why: askRunFailure,
        });
        if (
          said !== null &&
          current &&
          turnsRef.current === 0 &&
          !carriedByServerRef.current
        )
          setRunError((shown) => shown ?? said);
      }
      /*
       * A TURN THE SERVER IS STILL CARRYING ON IS FOLLOWED FROM HERE. The join above streams the run
       * going when the conversation opened, and ends with it; the server then carries the turn on in
       * a run of its own past one run's step limit or deadline (`carried-turn.ts`). Opened part way
       * through such a turn, the conversation showed the steps up to there, no working dot and no
       * answer, until it was opened again. So a turn the Bot has not answered asks the server for a
       * run going, and follows each one to the answer, saying it is working while it does.
       */
      if (
        current &&
        turnsRef.current === 0 &&
        keptEnded !== "unreachable" &&
        !turnAnswered(agent.messages) &&
        !waitsOnPerson(agent)
      ) {
        let following = false;
        const followed = await followServerTurn({
          agent,
          conversationId: channel.id,
          // A run this join stopped hearing is followed too, by a join of its own.
          heard: keptEnded === "silent" ? null : keptRunId,
          join: () => {
            if (!following) {
              following = true;
              void setChannelBusy({ channelId: channel.id, busy: true });
              /*
               * A RUN GOING IS FOLLOWED WITH STOP UP, SO WHAT THIS JOIN SAID OF THE LAST ONE GIVES WAY.
               * SEEN IN REAL USE, 12 DEC 2026: "The Bot stopped before it finished" stayed up
               * over the run the server had carried the turn on in, with Stop beside it. Said again
               * below if that run ends without finishing.
               */
              const said = saidStopped;
              if (said !== null)
                setRunError((shown) => (shown === said ? null : shown));
            }
            return whileObserved(agent, () => joinKept(copilotkit, agent));
          },
          quietMs: quietRunPeriod.ms,
          stopped: () => !current || turnsRef.current > 0,
        });
        if (following && turnsRef.current === 0)
          void setChannelBusy({ channelId: channel.id, busy: false });
        /*
         * A turn this join said had stopped went on to its answer: it no longer says so. One whose
         * followed run ended short says so again, unless that run's own ending is said already.
         */
        if (followed !== null && saidStopped !== null && current) {
          const said = saidStopped;
          const how = await askRunEnding(channel.id, followed);
          if (endedWhole(how))
            setRunError((shown) => (shown === said ? null : shown));
          else if (following && (heardRuns(agent)?.ending() ?? null) === null) {
            // Why the run followed failed, not the one before it.
            const why =
              how === "stopped"
                ? await askRunFailure(channel.id, followed)
                : null;
            if (why !== "refused" && current && turnsRef.current === 0)
              setRunError((shown) => shown ?? why ?? said);
          }
        }
      }
    })();

    return () => {
      current = false;
      /*
       * A join given up part way (the agent changed, the runtime stopped being ready) takes its
       * stored copy down with it, or the screen kept it, read-only, until a join that might not
       * come. What was loading goes on loading, as it did before the stored copy was drawn.
       */
      setReplaying(false);
      if (earlyUp) {
        setEarlyHistory(null);
        setRestoring(true);
      }
    };
  }, [
    copilotkit,
    agent,
    isReady,
    channel.id,
    channel.threadId,
    runtimeAgentId,
    joins,
    fresh,
    historyShare,
    // Taken once per mount, so it never restarts the join; read by the history reads above.
    kept,
    // Stable: made once.
    setReplaying,
    // Stable for the thread.
    mergeRead,
  ]);

  /*
   * A turn nobody here streamed, surfaced while the channel is open.
   *
   * A relayed handoff answer runs on the server and lands in this thread with no browser attached.
   * The roster hears about it — the activity socket patches the channel-list cache — but this
   * transcript restores history once, on mount, and would show the new turn only after leaving and
   * coming back. So it watches that same cache: when this channel's `lastMessageAt` advances to a
   * moment a Bot authored, the durable history is read again. Riding the roster's own cache rather
   * than a second subscription means "the sidebar updated" and "the transcript refreshes" are the
   * one signal, and cannot drift apart.
   *
   * The same merge as mount places a recovered durable prefix before its shared local anchors,
   * preserving current content and local-only messages in both the transcript and the next run.
   *
   * Retried briefly, because the roster is patched when the turn is on record with the runner and
   * the platform's read of the thread can be a beat behind it.
   */
  /* The read below, for a turn that ends without the roster saying so: see `carryingOn`. */
  const pullHistoryRef = useRef<((asked?: HistoryAsk) => void) | null>(null);
  /*
   * NOT WHILE THIS TAB'S OWN TURN IS GOING. A Bot's line said here from elsewhere can land while a
   * turn of this tab's is still reaching it: a task the Bot handed off finishes and its result is
   * said the moment the turn lets go of the conversation, before the turn's last events are here.
   * Merged in then, the line was gone again when the turn ended, because a run ends by handing back
   * the thread as it saw it (ag-ui-langgraph sends that snapshot on every run), and the conversation
   * showed the task's card as Done with no result under it until it was opened again. So that read
   * waits for the turn to be over, and the turn's end asks for it (`say`).
   *
   * WITH WHAT IT WAITED FOR. The read held back was for a line the list announced, or a task's
   * report, which the store can be a beat behind on: read for it, it is asked again until it is in.
   * Held as a plain "read once more", the turn's end read the store once, a beat early, found
   * nothing new and stopped, and the result and its artifact card stayed off the screen until the
   * conversation was opened again (SEEN IN REAL USE).
   */
  const readAfterTurn = useRef<HistoryAsk | null>(null);
  useEffect(() => {
    const authoredActivity = (): ChannelActivitySignature | null => {
      const cache = queryClient.getQueryData<{
        pages: { channels: ChannelSummary[] }[];
      }>(channelKeys.list());
      const summary = cache?.pages
        .flatMap((page) => page.channels)
        .find((row) => row.id === channel.id);
      // Only a Bot's turn is news here; a person's own line arrives through the run that sent it.
      if (
        !summary ||
        summary.lastMessageAgentId === null ||
        summary.lastMessageAt === null ||
        summary.lastMessage === null
      ) {
        return null;
      }
      return {
        agentId: summary.lastMessageAgentId,
        at: summary.lastMessageAt,
        text: summary.lastMessage,
        ...(summary.lastMessageIsNotice ? { notice: true as const } : {}),
      };
    };

    const initialActivity = authoredActivity();
    let lastSeen = initialActivity;
    let cancelled = false;

    /**
     * Whether the transcript's newest Bot line is the one the list announced. The list keeps a reply
     * as plain text on one line, cut at 200 characters, so the two are compared by their letters
     * and digits (`rosterLineMatches`).
     */
    const holdsLine = (activity: ChannelActivitySignature) =>
      rosterLineMatches(
        runReply(agentRef.current.messages, new Set(), authoredComponents())
          ?.text ?? "",
        activity.text,
      );

    /*
     * `opening`: read for the opening, whose own read may still be on its way and is joined. Any
     * other read is for news (a Bot's turn, a turn finished away, OpenBot answering again), which a
     * read begun before it may not hold, so it asks the store again.
     *
     * `news`: the Bot's line the list announced, when that is what the read is for. A read that
     * answers is the last one, unless it doesn't hold that line yet: the store can be a beat behind
     * the list, and only then is it asked again. It used to be asked three times whenever the first
     * answer brought nothing new to the screen, which for a line already on screen is always, so a
     * long conversation's whole history was built three times for every Bot reply. A notice is on
     * the list only, so there is no line to wait for: read once, for what the turn left before it.
     */
    const pull = ({
      opening = false,
      news,
      // A task's report still waited for goes with every read until one brings it: a read for
      // something else that takes over from the one waiting for it waits for it too.
      report = awaitedReport ?? undefined,
    }: HistoryAsk = {}) => {
      // News may be a refusal (a routine's, refused as this page sat open). The opening reads them
      // itself.
      if (!opening)
        void queryClient.invalidateQueries({
          queryKey: channelKeys.refusedTurns(channel.id),
        });
      const version = ++historyReadVersion.current;
      const isCurrent = () =>
        !cancelled && version === historyReadVersion.current;
      const refresh = async () => {
        /*
         * NOT BEFORE THE JOIN HAS REPLAYED THE THREAD. The join (above) rebuilds the transcript by
         * replaying the thread's events onto the messages the agent holds when it starts, and a Bot's
         * reply is built there by adding each piece of text to the message of its id. A read merged in
         * first put that reply on the agent whole, so the replay added it again behind itself: "...
         * I'll wait for your answer.I've asked: ... I'll wait for your answer." in one bubble, until a
         * reload. The roster can announce a Bot's turn at any moment, the moment the conversation
         * opens included, so every read waits for the join to be over.
         */
        await joinSettled();
        // Nor while a run of a turn going on in a chat that closed is joined: see `rejoining`.
        await rejoining.current;
        if (!isCurrent()) return;
        // Nor while this tab's own turn is going: read when it ends. See `readAfterTurn`.
        const ownTurnGoing = () => {
          if (turnsRef.current === 0) return false;
          // What this read waited for, kept with anything another held-back read waited for.
          const held = readAfterTurn.current;
          const line = news ?? held?.news;
          const awaited = report ?? held?.report;
          readAfterTurn.current = {
            ...(line ? { news: line } : {}),
            ...(awaited ? { report: awaited } : {}),
          };
          return true;
        };
        if (ownTurnGoing()) return;
        let sawReady = false;
        /*
         * A READ FOR WHAT'S NEW, WITH THE HISTORY ON SCREEN ALREADY, THAT FAILS IS TRIED AGAIN BY ITSELF.
         * Found on a 3,300-message conversation: a reply sent from another tab came in only through
         * this read, the store was busy and gave no answer in its 15 seconds, and the conversation said
         * "Couldn't load earlier messages" under a working history, never read again, and the reply
         * never showed. Nothing earlier was missing: what failed was the read of what's new. So it is
         * tried again after a wait that doubles each time ({@link NEWS_RETRY_DELAYS_MS}), as a query is
         * and as Claude Code retries a request that dropped, and only once every try has failed does
         * the conversation say so, in its own words and with Try again (`newerReadFailed`), floating
         * over the view so no row moves. A read with nothing on screen yet is the opening's: said as
         * the history it is, as before.
         */
        const forNews = !opening && agentRef.current.messages.length > 0;
        let failures = 0;
        let lagTry = 0;
        for (let delayMs = 0; ; ) {
          if (delayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, delayMs));
          }
          if (!isCurrent()) return;
          /*
           * WAITED FOR, HOWEVER LONG A LONG HISTORY TAKES, and the opening's read joined rather than
           * asked again: nothing here holds a message back, so a read that is only slow is not a
           * failure. "Unavailable" is now the store refusing, or not answering in all that time.
           */
          /*
           * Paged, only what follows what the agent holds already: the newest turn and on, read
           * after the message before it (`historyAnchor`), which is what news is. Read whole where
           * the server doesn't page, as before.
           */
          const paged = pageSizeRef.current;
          const read = () =>
            readThreadMessages(channel.threadId, runtimeAgentId, {
              share: historyShare,
              fresh: !opening,
              deadlineMs: HISTORY_READ_CEILING_MS,
              ...(paged !== undefined
                ? {
                    pageSize: paged,
                    known: agentRef.current.messages,
                    knownUnreadable: unreadableRef.current,
                    knownOlderThan: olderThanRef.current,
                  }
                : {}),
            });
          let stored = await read();
          /*
           * REFUSED FOR TOO MANY REQUESTS (429), IT IS ASKED AGAIN, NOT SAID TO BE GONE. Nothing is
           * lost: the store says to come back a little later. The next read waits the Retry-After it
           * gave, doubled for each refusal in a row (`sharedRead`), for as long as it is refused, and
           * what is on screen stays. It used to count as a failed try, and three tries inside one
           * Retry-After said "Couldn't load earlier messages" about a conversation that had lost
           * nothing, and never read it again.
           */
          while (stored.tooManyRequests && isCurrent()) stored = await read();
          if (!isCurrent()) return;
          // A turn of this tab's began while the read was out: it is read again once that ends.
          if (ownTurnGoing()) return;
          if (stored.availability === "unavailable") {
            if (forNews && !sawReady) {
              const wait = NEWS_RETRY_DELAYS_MS[failures];
              failures += 1;
              if (wait !== undefined) {
                delayMs = fullJitter(wait);
                continue;
              }
              // Every try failed: said over the view, with Try again, and asked again on reconnect.
              newsRetry.current = () =>
                pull({
                  ...(news ? { news } : {}),
                  ...(report ? { report } : {}),
                });
              setNewerReadFailed(true);
              unanswered.current = true;
              return;
            }
            // Only an exhausted refresh with no successful read is a failure to announce. Keep the
            // last known ready notice when the store already answered this refresh cycle. A store
            // that gave no answer in all that time is not asked again at once: it would only build
            // the same history again, behind the one it is still building.
            const lastTry = lagTry >= LAG_RETRY_DELAYS_MS.length;
            if ((lastTry || stored.noAnswer) && !sawReady) {
              setHistoryAvailability("unavailable");
              setHistoryReadFailed(true);
              unanswered.current = true;
            }
            if (stored.noAnswer || lastTry) return;
            delayMs = equalJitter(LAG_RETRY_DELAYS_MS[lagTry] ?? 0);
            lagTry += 1;
            continue;
          }
          sawReady = true;
          // A ready read owns the notice even when every readable id is already on screen.
          setUnreadable(stored.unreadable + olderUnreadable.current);
          setHistoryAvailability("ready");
          setHistoryReadFailed(false);
          setNewerReadFailed(false);
          const current = agentRef.current;
          const held = withCurrentA2uiVersions(current.messages);
          const messages = mergeRead(
            held,
            stored,
            mergeStoredMessages(held, stored.messages, {
              removed: snapshotRemoved.current,
            }),
          );
          const brought = messages !== current.messages;
          if (brought) {
            current.setMessages(messages);
            // A call it brought in that waits on the person reaches its card (`waiting-calls.ts`).
            handWaitingCallsOver(copilotkit, current);
          }
          // A task's report waited for and not in yet: the store is asked again, longer, until it is.
          if (report && !holdsReport(agentRef.current.messages, report)) {
            if (lagTry >= REPORT_RETRY_DELAYS_MS.length) return;
            delayMs = equalJitter(REPORT_RETRY_DELAYS_MS[lagTry] ?? 0);
            lagTry += 1;
            continue;
          }
          if (brought) return;
          // Nothing new, and the line it was for is on screen already: nothing more to read.
          if (!news || news.notice || holdsLine(news)) return;
          // The store can be a beat behind the list: asked again, a little later, twice.
          if (lagTry >= LAG_RETRY_DELAYS_MS.length) return;
          delayMs = equalJitter(LAG_RETRY_DELAYS_MS[lagTry] ?? 0);
          lagTry += 1;
        }
      };
      void (async () => {
        try {
          await refresh();
        } finally {
          // The placeholder an opening left up for this read (see the join's `finally`) comes
          // down with it, whatever it found. A later read that took over takes it down itself. So
          // does the stored copy, when this read took the history over from the opening's.
          if (isCurrent()) {
            setRestoring(false);
            setEarlyHistory(null);
            awaited = null;
            awaitedReport = null;
          }
        }
      })();
    };

    /*
     * NEWS HEARD BEFORE THE OPENING IS OVER IS THE OPENING'S TO BRING IN. On a reload the conversation
     * list loads a moment after the conversation opens, and the Bot's last line it carries looked
     * like news: a second read of the same newest page went out beside the opening's, and took the
     * history over from it, so the opening dropped its loading state with nothing to show (an empty
     * conversation for seconds on a long one). So anything heard before the opening is over waits for
     * it, the newest of it kept, and is read for only if the opening didn't bring it, joining a read of
     * the opening's still on its way (see `openedWith` below).
     */
    let openingOver = false;
    /*
     * THE NEWEST REPLY ANNOUNCED AND NOT READ FOR YET. A notice can follow a reply at once ("Skipped a
     * step ..." after what the Bot said), before the store holds the reply. The notice's read takes
     * over from the reply's, so it goes on waiting for the reply.
     */
    let awaited: ChannelActivitySignature | null = initialActivity?.notice
      ? null
      : initialActivity;
    let heardWhileOpening: ChannelActivitySignature | null = initialActivity;
    let finishedAwayWhileOpening = false;
    /** A task asked for here that ended, whose report no read has brought in yet (`onTaskEnded`). */
    let awaitedReport: AwaitedReport | null = null;
    const hear = (activity: ChannelActivitySignature) => {
      if (sameActivity(selfReportedBotActivity.current, activity)) return;
      if (!activity.notice) awaited = activity;
      const news = awaited ?? activity;
      if (!openingOver) heardWhileOpening = news;
      else pull({ news });
    };
    const unsubscribe = queryClient.getQueryCache().subscribe(() => {
      const activity = authoredActivity();
      if (activity && !sameActivity(activity, lastSeen)) {
        lastSeen = activity;
        hear(activity);
      }
    });
    /*
     * A turn of this channel that outlived the chat it was started in, finished now. Its reply was stored and never
     * streamed here, so it is read: see `turns-finished-away.ts`.
     */
    const offFinishedAway = onTurnFinishedAway(channel.id, () => {
      if (!openingOver) finishedAwayWhileOpening = true;
      else pull();
    });
    /*
     * A Bot's line in this conversation that the list has no row to carry: a task's thread, kept
     * out of the list. Read as a listed conversation's is, and not when it is this tab's own
     * report coming back. See `said-off-the-list.ts`.
     */
    const offSaidOffTheList = onBotSaidOffTheList(channel.id, (line) => {
      if (sameActivity(line, lastSeen)) return;
      lastSeen = line;
      hear(line);
    });
    /*
     * A task asked for here ended (lib/tasks/finished.ts): its report is said here, with what it
     * made, so the history is read until that report is in, whatever the list says or doesn't.
     */
    const offTaskEnded = onTaskEnded(channel.id, (taskId) => {
      const report = {
        taskId,
        before: reportIdsOf(agentRef.current.messages, taskId),
      };
      awaitedReport = report;
      if (openingOver) pull({ report, ...(awaited ? { news: awaited } : {}) });
    });
    pullHistoryRef.current = pull;
    /*
     * THE BOT'S LINE THE ROSTER HAD ON OPENING IS READ FOR ONLY WHEN OPENING DIDN'T BRING IT. Opening
     * reads the store with the join, so reading it again for that line read the same history three
     * more times over the retries, which go on while a read brings nothing new, as it nearly never
     * does. The conversation list keeps the reply as plain text on one line, cut at 200 characters,
     * so the two are compared by their letters and digits. A transcript whose newest Bot line is the
     * list's already holds that turn. One that isn't is a turn that ended just before opening, which
     * the store can be a beat behind on, or a line this check can't match (a turn that only drew, or
     * a reply whose list line drops other text, such as link addresses and list numbers): read for
     * as before, which is safe. A notice is no message, so there is nothing to read for.
     */
    const openedWith = (line: ChannelActivitySignature) =>
      line.notice || holdsLine(line);
    void (async () => {
      await joinGatePromise;
      if (cancelled) return;
      openingOver = true;
      const heard = heardWhileOpening;
      if (
        heard &&
        !sameActivity(selfReportedBotActivity.current, heard) &&
        !openedWith(heard)
      ) {
        pull({ opening: true, news: heard });
      } else {
        awaited = null;
        const ended = awaitedReport;
        if (ended && holdsReport(agentRef.current.messages, ended))
          awaitedReport = null;
        if (finishedAwayWhileOpening || awaitedReport) pull({ opening: true });
      }
    })();
    return () => {
      cancelled = true;
      unsubscribe();
      offFinishedAway();
      offSaidOffTheList();
      offTaskEnded();
      pullHistoryRef.current = null;
    };
  }, [
    channel.id,
    channel.threadId,
    copilotkit,
    joinGatePromise,
    joinSettled,
    runtimeAgentId,
    historyShare,
    mergeRead,
  ]);

  /*
   * WHAT WAS SAID WHILE THIS PAGE HEARD NOTHING. Everything above learns of news from the live
   * socket, through the conversation list's row. A socket can go quiet without closing (a laptop
   * asleep, a network that changed, a server replaced under a long-open tab), and a row can be off
   * the pages the list holds: the page then never heard, and a conversation left open since Friday
   * still showed Friday's morning brief on Monday while its header, read on its own, was current
   * (found in dogfooding, 14 Dec 2026). So the conversation also asks its own read when it was last
   * spoken in, on the moments every client of a live service checks for what it missed: when the
   * page is seen again, on reconnect, and now and then while it is on screen (`catch-up.ts`). Said
   * later than what this page last knew, the history is read for what's new.
   */
  useCatchUp(channel.id, () => pullHistoryRef.current?.());
  /** The conversation read again for what's new (`pull`): for a message the Bot read unseen here. */
  const readAgainForNews = useCallback(() => {
    pullHistoryRef.current?.();
  }, []);

  /*
   * A RUN OF A TURN GOING ON IN A CHAT THAT CLOSED, JOINED HERE AS IT STARTS. The join above carries a run only if one
   * was live on the thread when it opened, and the turn left behind is often between runs then: its message still on
   * its way to the server, or a browser step being taken in this tab. Joined again the moment a run starts, the run
   * streams in here as it goes, the person's message with it, instead of the conversation sitting empty until the
   * turn is over. Not over a turn of this chat's own, which streams here already, nor over a join still open.
   */
  const rejoining = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    let current = true;
    const off = onRunStartedAway(channel.id, () => {
      const previous = rejoining.current;
      rejoining.current = (async () => {
        await joinSettled();
        await previous;
        const target = agentRef.current;
        if (!current || turnsRef.current > 0 || target.isRunning) return;
        try {
          await whileObserved(target, () => joinKept(copilotkit, target));
        } catch {
          // A join that fails leaves the read at the turn's end (`onTurnFinishedAway`) to bring its answer in.
        }
      })();
    });
    return () => {
      current = false;
      off();
    };
  }, [channel.id, copilotkit, joinSettled]);

  // Tool calls from this conversation act on this coworker's own computer.
  useActiveBot(runtimeAgentId);
  // The calls in what was kept are drawn for this Bot only once it is the one declared (`useActiveBotIs`).
  const declared = useActiveBotIs(runtimeAgentId);
  // And what they did there is what the Activity pane beside its screen lists, whichever way they ran.
  useConversationActivity(
    runtimeAgentId,
    withSettled(channel.threadId, agent.messages),
  );

  const skillCommands = useSkillCommands(runtimeAgentId);
  const attachmentLimits = useAttachmentLimits();
  const midTurnMessages = useMidTurnMessages();
  /*
   * The model this conversation's Bot answers on. Only a Bot that runs inside OpenBot uses OpenBot's
   * model, so only it gets a picker; a Bot on its own framework picks its own model.
   */
  // This conversation's list: only what its Bot allows, where Bot Admin narrows it. The box's control
  // is the one rule every box shares (`useBoxModelControl`): a Bot that hands work out takes the pick
  // for its own turn, as any Bot inside OpenBot does.
  const modelControl = useBoxModelControl(botProfile, {
    conversationId: channel.id,
  });
  const picksModel = modelControl.taking === "pick";
  const runModel = useConversationModel(channel.id, modelControl.pickFrom);
  /*
   * History is the snapshot, the stored thread AND the voice archive. The transcript shows none of
   * it until all three are in, so it lands once at the bottom instead of drawing the conversation
   * and then splicing call cards into it; the notice waits for the same moment, so it appears in
   * the commit that shows the history rather than a render later, shrinking the view under it.
   */
  const voiceWaitedOut = useWaitedOut(
    !restoring && seed === null && voiceArchive.pending,
    channel.id,
  );
  const historyLoading = historyIsLoading({
    restoring,
    seeded: seed !== null,
    voicePending: voiceArchive.pending,
    voiceWaitedOut,
  });

  /*
   * Kept on leaving, for the next time it is opened: what the agent holds once its history is in.
   * Not when the history never came in (still loading, unavailable, or only the stored copy drawn over
   * a replay still going): what the agent holds then is part of the conversation, and the picture
   * kept before is the better one.
   */
  const historyInRef = useRef(false);
  historyInRef.current =
    !historyLoading && earlyHistory === null && historyAvailability === "ready";
  /*
   * NOT WHILE ITS BOT IS WORKING. What is on screen of a turn still going is part way, and drawn
   * again from memory nothing would be running on that screen yet: a command still running on the
   * computer read "Run a command, interrupted" until the join caught up with the turn. Such a
   * conversation loads as one never kept, and what was kept before it is let go.
   */
  const workingRef = useRef(false);
  /*
   * And how many of its stored messages could not be read, so a conversation opened again still says
   * so: its next read is of the whole history rather than only what is new (`knownUnreadable`).
   */
  const unreadableRef = useRef(unreadable);
  unreadableRef.current = unreadable;
  /** Into the store it opened in: signing out empties it before this conversation closes. */
  const openedInRef = useRef<number | null>(null);
  if (openedInRef.current === null) openedInRef.current = transcriptEra();
  useEffect(() => {
    const threadId = channel.threadId;
    const channelId = channel.id;
    const openedIn = openedInRef.current ?? transcriptEra();
    return () => {
      if (!historyInRef.current) return;
      keepTranscript(
        threadId,
        workingRef.current
          ? []
          : [...withSettled(threadId, agentRef.current.messages)],
        {
          openedIn,
          channelId,
          unreadable: unreadableRef.current,
          ...(olderThanRef.current !== undefined
            ? { olderThan: olderThanRef.current }
            : {}),
        },
      );
    };
  }, [channel.threadId, channel.id]);
  // The steps settled off the agent are let go once this screen closes, after it kept what it drew.
  useEffect(() => () => forgetSettled(channel.threadId), [channel.threadId]);
  // While the connection line shows, it says why the history is missing; this does not repeat it.
  const historyNotice = connection.lost
    ? null
    : channelHistoryNotice({
        restoring: historyLoading,
        messageCount: agent.messages.length,
        lastMessageAt: channel.lastMessageAt,
        historyAvailability,
        historyReadFailed,
        unreadable,
      });

  const awaitingReply = useRef(false);
  /**
   * WHY THIS TURN ENDED WITHOUT AN ANSWER, KEPT WHERE `deliver` CAN STILL SEE IT — because the one
   * thing that knows is a subscriber, and the one thing that has to act on it is an `await`.
   *
   * `copilotkit.runAgent` DOES NOT REJECT ON A FAILED RUN. `CopilotKitCore.runAgent` catches
   * everything the agent throws, reports it through `emitError` as `AGENT_RUN_FAILED`, and returns
   * `{ result: undefined, newMessages: [] }` — a value indistinguishable from a run that finished
   * with nothing to say. So a gateway 503, a stream that dies, a model that refuses the request:
   * every one of them arrived here as a resolved promise, and `say` reported success for a turn
   * that never reached the server.
   *
   * WHAT THAT COST, WHICH IS THE REASON THIS EXISTS. `say` resolving is what every caller reads as
   * "it went". The composer clears the box and gives up the chips it was riding; the queue empties
   * into a draft nothing retries; `conversation-view.tsx` never runs either of the failure paths it
   * has written for exactly this. The person is left with the failed turn in the transcript and a
   * notice under it, the words unretryable, and the files behind them staged rows that nothing on
   * any screen points at any more. The notice is honest and everything under it was not.
   *
   * READ OFF THE SAME `fail` THE NOTICE IS, and deliberately not from a second subscription of its
   * own. `fail` already answers the one question a separate subscriber would get wrong: a turn the
   * PERSON stopped also reaches `onRunFailed`, with an abort, and `onStop` clears `awaitingReply`
   * before it — so Stop is not a failure here and nothing restores a draft somebody chose to end.
   *
   * ONE SLOT FOR ONE TURN AT A TIME, the same assumption `awaitingReply` beside it already makes.
   * Two overlapping turns — a component button pressed during a composer send — would have the
   * second clear the first's reason, which reports the earlier turn as successful. That is the
   * pre-existing shape of `awaitingReply`, not a new one, and narrowing it means giving a run a
   * handle that `copilotkit.runAgent` does not hand back.
   */
  const turnFailure = useRef<string | null>(null);
  /**
   * The turn going here failed because OpenBot's server refused it for the person, on a rule sending
   * again won't change (`refusedForPerson`): a model their teams don't allow, a switch an admin
   * turned off. Its message stays sent, as a conversation's first message refused the same way
   * does, and the box is left empty: handed back with Send ready, it only asked to be refused again.
   */
  const turnRefused = useRef(false);
  /**
   * THE TURN'S FIRST RUN WAS REFUSED BECAUSE THE CONVERSATION STILL HAD A RUN GOING (`threadBusy`).
   *
   * Nothing ran, so nothing is said and nothing is kept: `deliver` takes the message off the screen
   * and throws `StillWorkingError`, and the message waits as queued, faded, with Remove, until the
   * conversation is free, then goes by itself. This is how Claude Code, GitHub Copilot's SDK, Codex
   * and Open WebUI treat a message sent while a turn is still going.
   *
   * FOUND ON OPENBOT CLOUD, 2026-12-05. Send now stopped a turn and sent the queued message the
   * moment the turn ended here, while a run on the server, carrying the stopped turn on, held the
   * conversation for six seconds. The person read "Thread <id> is locked" under their message, the
   * message stayed on screen as if sent, and a second copy waited as queued; removing that copy left
   * the first looking sent.
   */
  const lockRefused = useRef(false);
  /**
   * THE TURN'S FIRST RUN WAS HELD FOR A REQUEST (`REQUEST_WAITING`, lib/requests/held-for.ts): a
   * message that only agrees, sent while the Bot waits on the person. Nothing ran and nothing was
   * posted, so nothing is said as a failure and nothing is kept: `deliver` takes the message off the
   * screen and throws `HeldForRequestError`, the words go back in the box, and the request comes
   * forward in the dock (`requestDock.messageSent`). Only the card answers or grants (R50).
   */
  const heldRun = useRef<HeldFor | null>(null);
  /**
   * Ask the server whether a run is still going before the next turn is sent: after a Stop, and
   * after a run was refused because one was. A run still going is waited for with the message
   * queued, and the message is never drawn as sent in between.
   */
  const askFreeFirst = useRef(false);
  /**
   * The run going now already said why it failed, in its RUN_ERROR. The runtime's client then fails
   * the run as well (`onRunFailed`, carrying the same words), which for a turn still counted here
   * said the failure a second time and, said without the RUN_ERROR's code, dropped the way on that
   * code draws: found in OpenBot Cloud's real product, where a Bot's agent refusing its key ended
   * the turn with no link to the key. Cleared as each run starts.
   */
  const runErrorSaid = useRef(false);
  /** A run of the turn going here failed because its stream reached this browser out of shape. */
  const streamBroke = useRef(false);
  /** The person stopped the turn going here (Stop, or Send now): a run it aborted is not a failure. */
  const stoppedHere = useRef(false);
  const assistantMessagesBeforeRun = useRef<Set<string>>(new Set());
  /** The reply this turn last told the roster about, so a later run of the turn says only what's new. */
  const reportedReply = useRef<string | null>(null);

  /*
   * TWO DIFFERENT FACTS ABOUT ONE TURN, AND NEITHER OF THEM IS `agent.isRunning`.
   *
   * `turnsInFlight` counts what a person would call the Bot having the turn: from the moment `say`
   * is entered until the whole thing has come back, browser actions in the middle included. It is
   * what decides whether the next thing typed is sent or parked, and what tells the queue its wait
   * is over.
   *
   * `runsInFlight` counts what Stop can actually reach: the run `copilotkit.runAgent` opens, and
   * nothing before it. A turn can be in flight for a second and a half before that, while `say`
   * waits for the runtime agent, and a Stop drawn in that window aborts a controller nobody has
   * made yet.
   *
   * `agent.isRunning` looks like both and is neither. It reports the run on the wire, and a turn
   * that touches the browser is several runs in a row: the Bot asks for a click, the run ENDS so
   * the browser can answer it, and another run starts carrying the answer. The agent reports itself
   * idle in every one of those gaps — the truth about the wire and a lie about the turn. OpenBot
   * registers every computer tool as a frontend tool, so the gaps open on ordinary work rather than
   * on some edge case, and anything keyed on the turn ending fires in the middle of one instead.
   *
   * Counters rather than booleans because nothing stops a second turn being started from a
   * component button while the first is still going, and two overlapping turns must not have the
   * first one to finish declare the conversation idle.
   */
  const [turnsInFlight, setTurnsInFlight] = useState(0);
  /* Authoritative once this screen unmounts, where `setTurnsInFlight` becomes a no-op. */
  const turnsRef = useRef(0);
  /** Whether this chat is still on screen, for a turn that finishes after it closed. */
  const onScreen = useRef(true);
  /**
   * The older page being read as the person scrolls back, or why the last one wasn't: shown at the
   * top of the transcript, a failed one with a way to try again.
   */
  const [olderRead, setOlderRead] = useState<"idle" | "reading" | "failed">(
    "idle",
  );
  const olderReading = useRef(false);
  /*
   * THE PAGE BEFORE WHAT THE AGENT HOLDS, PUT IN FRONT OF IT, WHEN THE PERSON SCROLLS BACK TO THE TOP
   * OF WHAT IS DRAWN. Not while a turn is going: a run hands the thread back as it saw it, and a page
   * put in under it would go again when it ends. It is asked for again once the turn is over, since
   * the transcript asks for it whenever the person is at the top with older messages still to come.
   */
  const loadOlder = useCallback(async () => {
    const before = olderThanRef.current;
    const target = agentRef.current;
    if (
      before === undefined ||
      olderReading.current ||
      turnsRef.current > 0 ||
      target.isRunning
    )
      return;
    olderReading.current = true;
    setOlderRead("reading");
    try {
      let page = await readOlderThreadMessages(
        channel.threadId,
        runtimeAgentId,
        before,
      );
      // Refused for too many requests: asked again once the wait it gave is over, as a read is.
      for (
        let times = 1;
        page.outcome === "failed" && page.tooManyRequests;
        times++
      ) {
        await afterMs(busyWaitMs(page.tooManyRequests.retryAfterMs, times));
        if (!onScreen.current) return;
        page = await readOlderThreadMessages(
          channel.threadId,
          runtimeAgentId,
          before,
        );
      }
      // The conversation changed under the read (another opened, or the window reset): not this one's.
      if (
        !onScreen.current ||
        agentRef.current !== target ||
        olderThanRef.current !== before
      )
        return;
      if (page.outcome !== "read") {
        setOlderRead("failed");
        return;
      }
      if (turnsRef.current > 0 || target.isRunning) {
        setOlderRead("idle");
        return;
      }
      // In front of the steps settled off the agent, where there are some; on the agent otherwise.
      if (!settleOlderPage(channel.threadId, page.messages))
        target.setMessages(withOlderPage(target.messages, page.messages));
      olderUnreadable.current += page.unreadable;
      if (page.unreadable > 0)
        setUnreadable((count) => count + page.unreadable);
      setOlderThan(page.olderThan);
      setOlderRead("idle");
    } finally {
      olderReading.current = false;
    }
  }, [channel.threadId, runtimeAgentId, setOlderThan]);
  /** This chat's turns still going, each its own token, for the chat open next (`turns-finished-away.ts`). */
  const turnTokens = useRef(new Set<object>());
  useEffect(() => {
    onScreen.current = true;
    // Back on screen before its turns ended: React runs a chat's effects twice in development.
    turnsNoLongerAway(channel.id, turnTokens.current);
    return () => {
      onScreen.current = false;
      turnsLeftRunning(channel.id, turnTokens.current);
    };
  }, [channel.id]);
  /**
   * Turns of this conversation still going in a chat that has closed: this conversation, opened again before they
   * ended. The Bot is working on them, so this chat says so and holds what is typed until they are over, as it does
   * for its own.
   */
  const turnsAway = useSyncExternalStore(
    useCallback(
      (changed: () => void) => onTurnsAwayChanged(channel.id, changed),
      [channel.id],
    ),
    () => turnsGoingAway(channel.id),
  );
  const [runsInFlight, setRunsInFlight] = useState(0);

  /*
   * THE THIRD FACT: THE SERVER HAS THE TURN. When the person answers an approval, the run that asked
   * has already ended here (it stopped on the interrupt), and the server runs the action and carries
   * the conversation on in a turn no browser streams. Neither counter above sees it and neither does
   * `agent.isRunning`, so the conversation sat idle, with no "Thinking" and no Stop, for as long as
   * the Bot went on working: found on the Mac, after Allow once on a Google Maps step.
   *
   * Read from the approval itself, which the server marks `completed` only once that turn has ended,
   * so it is the same record whichever tab or device decided it. Not polled: the server announces the
   * decision and the end (its `approvals` hint), and the queue is read again on each.
   *
   * THE SERVER'S OWN LIST IS THE BETTER WORD, WHERE IT GIVES ONE. A step allowed while the Bot is busy
   * waits for the conversation, up to half an hour, and this counts ten minutes: the conversation
   * then read as at rest over a step still to come. A server that lists the step in the
   * conversation's work until it is done with it (`carriedByServer` below) keeps the conversation
   * working for exactly that long. This stays for a server from before that.
   */
  const carryingOn = useCarryingOnAfterApproval(channel.threadId);
  /*
   * When the server's turn ends, what it wrote is read, whether or not the roster says the Bot
   * replied. A turn the person stopped has no reply to announce, and what it said before the Stop
   * would otherwise appear only when the conversation was opened again.
   */
  const wasCarryingOn = useRef(false);
  useEffect(() => {
    if (wasCarryingOn.current && !carryingOn) pullHistoryRef.current?.();
    wasCarryingOn.current = carryingOn;
  }, [carryingOn]);
  /*
   * AND WHEN ONE FINISHED WITHOUT THIS TAB SEEING IT CARRIED ON. A short carried-on turn can be over
   * before the queue is next read, so "carrying on" above never turns true and never turns back:
   * the conversation kept the step it stopped on, with neither the card the Bot asked next nor its
   * reply, until a reload (PX-45). Any request of this conversation newly `completed` reads it
   * again. Not on the first read, which only says what had finished before this tab opened.
   */
  const finished =
    useQuery({
      ...approvalQueueOptions(),
      select: (queue) => finishedInConversation(queue, channel.threadId),
    }).data ?? null;
  const lastFinished = useRef<string | null>(null);
  useEffect(() => {
    if (finished === null) return;
    if (lastFinished.current !== null && lastFinished.current !== finished)
      pullHistoryRef.current?.();
    lastFinished.current = finished;
  }, [finished]);
  /*
   * AND FOLLOWED HERE WHILE IT GOES. The server carries the conversation on in a run of its own,
   * and this tab only read the thread once that turn had ended: for as long as it went on, the
   * conversation said "Thinking" and nothing else, then showed it all at once. Found in the parity
   * runs on staging (PX-08, PX-28, PX-51): every answer looked as if it needed a reload, because a
   * reload opens the conversation, and opening it joins the run going (`followServerTurn` in the
   * join above). Three commands after Allow once took 38 seconds there, with none of their steps
   * shown in the tab that answered while a tab opened meanwhile streamed them. So the tab that
   * answered joins the thread too, as soon as the server's run is going, and follows it as a page
   * opened mid-turn does: its steps, its words and the next card stream in as they happen.
   *
   * Asked for a run going soon after the answer and less often the longer none is (the server
   * carries the action out first), for as long as the conversation is carrying on. A run followed
   * to its end reads the approvals again, which then say whether the turn is over.
   */
  const carryingOnRef = useRef(carryingOn);
  carryingOnRef.current = carryingOn;
  useEffect(() => {
    if (!carryingOn || !isReady) return;
    let current = true;
    void (async () => {
      await joinSettled();
      let heard: string | null = null;
      let waitMs = CARRY_ON_FIRST_LOOK_MS;
      while (current && carryingOnRef.current) {
        const target = agentRef.current;
        // This tab's own turn, or a join already going, hears the run itself.
        const busyHere = turnsRef.current > 0 || target.isRunning;
        const followed: string | null = busyHere
          ? null
          : await followServerTurn({
              agent: target,
              conversationId: channel.id,
              heard,
              join: () =>
                whileObserved(target, () => joinKept(copilotkit, target)),
              quietMs: quietRunPeriod.ms,
              stopped: () =>
                !current || !carryingOnRef.current || turnsRef.current > 0,
            });
        if (!current) return;
        if (followed !== null) {
          heard = followed;
          waitMs = CARRY_ON_FIRST_LOOK_MS;
          void queryClient.invalidateQueries({ queryKey: ["approvals"] });
          continue;
        }
        // Spread at random under the doubling wait, so every tab that answered doesn't ask at once.
        await new Promise((resolve) =>
          setTimeout(resolve, equalJitter(waitMs)),
        );
        waitMs = Math.min(waitMs * 2, CARRY_ON_LOOK_CAP_MS);
      }
    })();
    return () => {
      current = false;
    };
  }, [carryingOn, isReady, channel.id, copilotkit, joinSettled]);
  /*
   * THE SERVER GAVE THE TURN UP. It did what the person decided, and could not carry the
   * conversation on after it (the conversation's lock held by another run, or the platform down, for
   * longer than it waits), so it ended the request as `left`. The step says what came of the action;
   * the turn itself stopped part way, so it is said as a turn cut off part way is, with Continue.
   * Found in the nightly soak: it read "Send direct message" turning under "Allowed once" for good.
   */
  const leftCalls =
    useQuery({
      ...approvalQueueOptions(),
      select: (queue) => leftInConversation(queue, channel.threadId),
    }).data ?? NO_CALLS;
  /** The steps the person answered that the server still has to finish: drawn as going on. */
  const carriedCalls =
    useQuery({
      ...approvalQueueOptions(),
      select: (queue) => callsBeingCarriedOn(queue, channel.threadId),
    }).data ?? NO_IDS;

  /*
   * THE FOURTH: THE SERVER IS CARRYING THE PERSON'S TURN ON, between one run and the next too. It
   * hands a long turn to a fresh run when the server running it leaves, and in the moment between
   * the two no run is going, so a page that asked then heard "no run" and its turn ended: no working
   * dot, and a page that slept through it said "The Bot stopped before it finished". The
   * conversation's work says so the whole time (`turn`, `carried-turn.ts`), so while it does the
   * conversation reads as working, Stop is up, and the next run is joined as it appears.
   */
  /*
   * The carried turn the person stopped from here, by its work's key: over at once on this screen,
   * though the conversation's work still lists it until the server's word that it is gone arrives.
   */
  const [stoppedCarried, setStoppedCarried] = useState<string | null>(null);
  /*
   * The person's turn the server holds, as this page read it afresh after the turn's run was cut off
   * (`awaitHeldTurn`), while this page waits for the run that carries it on. The server that died
   * says nothing more, so the conversation's work, as the socket last said it, may not list it.
   */
  const [heldTurn, setHeldTurn] = useState<ChannelWork | null>(null);
  /*
   * WHETHER THIS PAGE IS STILL ASKING IF THE SERVER HOLDS A TURN JUST CUT OFF. A cut-off is heard the
   * moment the run's stream says so ("Runner connection dropped"), and whether the server still holds
   * the turn only once the conversation is read afresh. Found in the two-server kill journey, in
   * WebKit: for the 50 ms between the two, the notice and its Continue were on the screen over a
   * turn the other server went on to answer. A dropped connection is a disconnect, not a failed
   * turn: the leaders' chat clients resume a stream before they say anything failed (the AI SDK's
   * `useChat` treats a dropped connection as a disconnect and resumes; TanStack AI retries from the
   * last offset). So a cut-off's Continue waits for that read: shown when the server does not hold
   * the turn, and, when it does, left to the turn's own wait on it (`followHeldTurn`). `heldAsk`
   * counts the asks, so an answer that lands after that wait has ended changes nothing.
   */
  const [askingHeld, setAskingHeld] = useState(false);
  const heldAsk = useRef(0);
  const runsInFlightRef = useRef(runsInFlight);
  runsInFlightRef.current = runsInFlight;
  /** The ask is over: what was cut off is said, unless the server carries the turn on. */
  const doneAskingHeld = useCallback(() => {
    heldAsk.current += 1;
    setAskingHeld(false);
  }, []);
  // And once nothing of the turn is in flight here, nothing is left to wait for.
  useEffect(() => {
    if (runsInFlight === 0) doneAskingHeld();
  }, [runsInFlight, doneAskingHeld]);
  /**
   * Ask whether the turn cut off in run `cut` goes on without the person: the server holds it, a
   * run is going in the conversation, or a newer run than `cut` has already carried it and ended.
   * See `askingHeld`.
   */
  const askHeld = useCallback(
    (cut: string | null) => {
      const ask = ++heldAsk.current;
      setAskingHeld(true);
      void Promise.all([
        conversationWorkNow(channel.id),
        askRunGoing(channel.id).catch(() => null),
      ]).then(([now, going]) => {
        if (heldAsk.current !== ask) return;
        const goesOn =
          (now?.some(isTurnWork) ?? false) ||
          going?.liveness === "live" ||
          (cut !== null && !!going?.lastRun && going.lastRun.id !== cut);
        // With the turn still in flight here, its own wait on it says when it is over.
        if (goesOn && runsInFlightRef.current > 0) return;
        doneAskingHeld();
      });
    },
    [channel.id, doneAskingHeld],
  );
  const work = withHeldTurn(channel.work, heldTurn);
  const carriedByServer = serverCarriesTurn(
    work?.filter((entry) => entry.key !== stoppedCarried),
  );
  const carriedByServerRef = useRef(carriedByServer);
  carriedByServerRef.current = carriedByServer;
  /*
   * A RUN THE SERVER SAYS IS GOING THAT NOTHING OF REACHES HERE IS SAID ON THE LIVE LINE, not left on
   * "Thinking" (`run-truth.ts`). SEEN IN REAL USE, 12 DEC 2026: the service that carries a run's
   * events stalled for five minutes, and the turn read "Thinking" for all of them with nothing said.
   * "Reconnecting…" until anything of the run arrives, as the Bot's own retries are said.
   */
  const unheard = useRunUnheard(
    channel.id,
    agent,
    (agent.isRunning && !replaying) ||
      turnsInFlight > 0 ||
      turnsAway > 0 ||
      carryingOn ||
      carriedByServer,
  );
  // What the canvas opens for (`CanvasHost`): only what answers a send from this screen.
  const sentNow = useCallback(() => sentHere.current, []);
  // The last of the server's runs this conversation followed, which says how its carried turn ended.
  const lastCarriedRun = useRef<string | null>(null);
  /*
   * A RUN NOBODY TYPED, STREAMED HERE AS A PERSON'S OWN TURN IS. Besides the turn above, the server
   * runs a routine firing into this conversation, which its work lists as the routine it is. Found in
   * the end-to-end test of the Chief of Staff: while the server ran a turn in an open conversation,
   * the page showed at most that it was working.
   */
  /*
   * AND A JOB'S RUN, IN ITS SUBTHREAD, WHILE THE JOB IS AT WORK. The server runs a job's turns on its
   * own queue, which the conversation's work doesn't list, so a subthread open as a turn of its job
   * started never joined it: only one opened mid-turn streamed. SEEN IN REAL USE:
   * after Hand back, the Bot's next step appeared only once it was done. Read from the job's state,
   * the same rule that reads a step cut off at its end as under way (`jobAtWork`).
   */
  // Each job as its own read holds it, not as a row of the whole list (`useConversationJobs`).
  const jobAtWorkHere = jobAtWork(
    (
      useConversationJobs(
        { channelId: channel.id },
        Boolean(channel.originConversationId),
      ) ?? []
    ).reduce<BotTask | undefined>(
      (last, task) =>
        last === undefined || task.updatedAt > last.updatedAt ? task : last,
      undefined,
    ),
  );
  const serverRuns =
    serverRunsHere(work?.filter((entry) => entry.key !== stoppedCarried)) ||
    jobAtWorkHere;
  const serverRunsRef = useRef(serverRuns);
  serverRunsRef.current = serverRuns;
  useEffect(() => {
    if (!serverRuns || !isReady) return;
    let current = true;
    void (async () => {
      // After the conversation has joined its thread: a run going then streams in through that join.
      await joinSettled();
      let waitMs = CARRY_ON_FIRST_LOOK_MS;
      // When the conversation was last read from the server, or a run of it last heard here.
      let lastSure = Date.now();
      while (current && serverRunsRef.current) {
        const target = agentRef.current;
        // This tab's own turn follows the server's runs itself (`deliver`), and a join is a run.
        const busyHere = turnsRef.current > 0 || target.isRunning;
        const followed = busyHere
          ? null
          : await followServerTurn({
              agent: target,
              conversationId: channel.id,
              heard: null,
              join: () =>
                whileObserved(target, () => joinKept(copilotkit, target)),
              quietMs: quietRunPeriod.ms,
              stopped: () =>
                !current || !serverRunsRef.current || turnsRef.current > 0,
            });
        if (!current) return;
        if (followed !== null) {
          if (carriedByServerRef.current) lastCarriedRun.current = followed;
          waitMs = CARRY_ON_FIRST_LOOK_MS;
          lastSure = Date.now();
          continue;
        }
        /*
         * THE SERVER SAYS NO RUN IS GOING: ITS WORK IS READ AGAIN, NOT TAKEN ON TRUST. The work said
         * the server was carrying the turn, and only the socket's word that it was over ended it
         * here. Found on OpenBot Cloud (Sofía, 2026-12-11): the server carried a turn on once Notion
         * was ready, answered in 22 seconds and let go of it, and the conversation went on saying the
         * Bot was working for as long as anybody looked, the answer folded into its steps and "try
         * now", typed meanwhile, never sent. This loop asked the server every five seconds whether a
         * run was going, heard no each time, and still waited on a word that never came. So once the
         * server says no run is going, the work is read again, no oftener than
         * `CARRY_ON_LOOK_CAP_MS` (`readWorkAgain`): between two runs of a turn it still lists the
         * turn and the conversation goes on working; a turn that is over is over here too.
         */
        if (!busyHere && Date.now() - lastSure >= CARRY_ON_LOOK_CAP_MS) {
          lastSure = Date.now();
          void readWorkAgain(queryClient, channel.id);
        }
        /*
         * NOTHING TO JOIN YET: ASKED AGAIN SOON. The server says it is running the turn as the turn
         * starts, before the Bot is built and its run begins, so a page that asks at once hears that
         * no run is going. It used to ask again only when the roster next changed or a quiet period
         * (45 s) went by, and a Chief of Staff's whole first look could stream nothing for that long.
         * Asked again soon and less often the longer none is, as the carry-on after an approval is,
         * or at once when the roster changes.
         */
        // Spread at random under the doubling wait, so every open tab doesn't ask at once.
        await nextRosterChange(equalJitter(waitMs));
        waitMs = Math.min(waitMs * 2, CARRY_ON_LOOK_CAP_MS);
      }
      // The turn is over: what the server wrote is read, its answer among it.
      if (current) pullHistoryRef.current?.();
    })();
    return () => {
      current = false;
    };
  }, [serverRuns, isReady, channel.id, copilotkit, joinSettled]);
  /*
   * A TURN CUT OFF HERE THAT THE SERVER CARRIED TO ITS ANSWER NO LONGER SAYS IT STOPPED. Its notice
   * is put away while the server works (`stoppedTurn`), and comes back once the server is done only
   * when the last of its runs followed here did not finish, with its Continue.
   */
  const wasCarriedByServer = useRef(carriedByServer);
  useEffect(() => {
    const was = wasCarriedByServer.current;
    wasCarriedByServer.current = carriedByServer;
    if (!was || carriedByServer) return;
    const last = lastCarriedRun.current;
    lastCarriedRun.current = null;
    if (last === null) return;
    let current = true;
    void askRunEnding(channel.id, last).then((ending) => {
      if (current && endedWhole(ending))
        setRunError((shown) =>
          shown !== null &&
          // Or an earlier run's reason, read back: the turn went on past it.
          (carriesOn(shown.message) ||
            ("ofRun" in shown && shown.ofRun !== last))
            ? null
            : shown,
        );
    });
    return () => {
      current = false;
    };
  }, [carriedByServer, channel.id]);
  /*
   * A TURN THAT WENT ON BY ITSELF AT A USAGE LIMIT'S RESET IS NO LONGER ENDED BY THE LIMIT. Once the
   * server carries it again, the notice that said when it would go on is put away for good: the turn
   * is going, and how it ends is the server's run's to say.
   */
  useEffect(() => {
    if (!carriedByServer) return;
    setRunError((shown) =>
      shown !== null && (shown as TurnEnding).resumesAt !== undefined
        ? null
        : shown,
    );
  }, [carriedByServer]);

  /**
   * Tell the roster what was just said. Failures here must not block the conversation.
   */
  const recordActivity = useMutation(recordChannelActivityMutationOptions());
  const selfReportedBotActivity = useRef<ChannelActivitySignature | null>(null);

  // Whether the server keeps which message each line is, so a search that finds it opens there.
  const namesActivityMessage =
    capabilities?.conversationActivityMessageId === true;
  const report = (
    text: string,
    agentId: string | null,
    /** The message said, as the conversation's messages name it. */
    messageId?: string,
  ) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const at = new Date().toISOString();
    if (agentId !== null) {
      selfReportedBotActivity.current = { agentId, at, text: trimmed };
    }
    recordActivity.mutate({
      agentId,
      at,
      channelId: channel.id,
      text: trimmed,
      ...(messageId && namesActivityMessage ? { messageId } : {}),
    });
  };
  const reportRef = useRef(report);
  reportRef.current = report;

  /**
   * Read a run whose stream broke here back from the stored thread, and say whether it was there.
   *
   * The server's run goes on after the browser's copy of it fails, so the store can be a moment
   * behind: read again, a little later each time, until it holds every Bot message this turn drew
   * and none of them shorter than drawn here. A read that never gets there still merges what it has.
   *
   * Each read is given as long as an ask about the run is (`askTimes`), not the moment a message
   * waiting to be sent can spare. Found on OpenBot Cloud with the server taking 10 to 30 seconds to
   * answer anything: a run that finished could not be read back in a second and a half, four times
   * over, and the turn said the Bot had stopped.
   */
  const readBackFromThread = async (
    target: typeof agent,
    before: ReadonlySet<string>,
    delays: readonly number[] = READ_BACK_DELAYS_MS,
  ): Promise<boolean> => {
    for (const delayMs of delays) {
      await afterMs(delayMs);
      if (await readBackOnce(target, before)) return true;
    }
    return false;
  };

  /**
   * One read of the stored thread, merged: whether the store holds every Bot message this turn drew,
   * none of them shorter than drawn, judged by what was drawn before the merge. And the store's copy
   * of what the turn added, to tell whether the next read holds any more of it (`settleFromThread`).
   */
  const readBackOnce = async (
    target: typeof agent,
    before: ReadonlySet<string>,
  ): Promise<{ copy: string } | null> => {
    /*
     * Paged, what follows the message before this turn, and as much of it as the store will send in
     * one answer: the turn's own messages, however many steps it took, without the conversation
     * before it.
     */
    const stored = await readThreadMessages(channel.threadId, runtimeAgentId, {
      deadlineMs: askTimes.answerMs,
      ...(pageSizeRef.current !== undefined
        ? {
            pageSize: READ_BACK_PAGE,
            known: target.messages,
            knownUnreadable: unreadableRef.current,
            knownOlderThan: olderThanRef.current,
          }
        : {}),
    });
    if (stored.availability !== "ready") return null;
    const drawn = target.messages.filter(
      (message) => message.role === "assistant" && !before.has(message.id),
    );
    const merged = mergeStoredMessages(target.messages, stored.messages, {
      readBack: true,
      removed: snapshotRemoved.current,
    });
    if (merged !== target.messages) target.setMessages(merged);
    const added = stored.messages.filter((message) => !before.has(message.id));
    return drawn.every((message) => holdsWhole(stored.messages, message))
      ? { copy: JSON.stringify(added) }
      : null;
  };

  /**
   * A STORED COPY THAT HOLDS WHAT WAS DRAWN MAY STILL BE BEHIND THE RUN. Found by the nightly soak
   * against Intelligence staging: a page hidden mid-reply asked about the run once it was over, and
   * read the reply back while the store, which writes a run's messages as it takes in its events,
   * still trailed it. The store held more than the page had drawn and less than the Bot wrote, and
   * that copy was counted whole: the reply stayed cut short, mid-sentence, until the conversation
   * was opened again. A page that never heard the run end can't tell a whole copy from one still
   * coming in, and one that heard it may hold it in pieces the store puts right.
   *
   * So after a turn that was read back, the thread is read again now and then while the conversation
   * stays open and nothing else is going: until the store's copy holds everything drawn here and,
   * when the run's end never reached this browser, two reads in a row find no more of it. Each read
   * merges as a read-back does, so the reply only ever grows, and settles on the store's copy.
   */
  const settleFromThread = async (
    target: typeof agent,
    before: ReadonlySet<string>,
    heardEnd: boolean,
  ) => {
    const turn = turnMessageId.current;
    const left = () =>
      turnMessageId.current !== turn ||
      agentRef.current !== target ||
      !onScreen.current;
    const reply = () =>
      runReply(
        target.messages,
        assistantMessagesBeforeRun.current,
        authoredComponents(),
      );
    let reported = reply()?.text;
    let last: string | null = null;
    for (const delayMs of settleDelays()) {
      await afterMs(delayMs);
      if (left()) return;
      // Not while a turn or a join is going: what it streams is the screen's, and read after it.
      if (turnsRef.current > 0 || target.isRunning) continue;
      const read = await readBackOnce(target, before);
      if (left()) return;
      // The roster's line for the conversation is the reply as it reads now, as a run's end says it.
      const now = reply();
      if (now && now.text !== reported) {
        reported = now.text;
        reportedReply.current = now.id;
        reportRef.current(now.text, runtimeAgentId, now.messageId);
      }
      if (read === null) {
        last = null;
        continue;
      }
      if (heardEnd || read.copy === last) return;
      last = read.copy;
    }
  };

  /**
   * The thread being replayed to learn how a turn this browser stopped hearing went on: a run that
   * failed along the way is not the turn's last word, and is not said as one (see `fail`).
   */
  const quietReplay = useRef(false);

  /**
   * How the last run that replay brought ended, when it failed: the words its RUN_ERROR kept, as
   * `fail` would have said them. Null when that run did not fail, or no replay brought one.
   *
   * THE SERVER'S WORDS, NOT A RUN WHOSE END NOBODY KEPT. Found through a wedged port forward: the
   * model provider refused a run while its socket passed nothing, the turn was read back from the
   * thread, and it ended "The Bot stopped before it finished" with Continue, though the thread kept the
   * run's RUN_ERROR in the provider's words and a reload showed them. The replay that judges the turn
   * brings that RUN_ERROR; it is not said as it comes (`quietReplay`), but kept here, and said as the
   * turn's last word when the server says the run it judged by stopped.
   */
  const replayedFailure = useRef<{
    message: string;
    code?: string;
    refused: boolean;
  } | null>(null);

  /** Join the thread on this agent, as a turn of its own: see `carried-turn.ts`. */
  const joinThread = (target: typeof agent) => () =>
    whileObserved(target, () => joinKept(copilotkit, target));

  /** Whether the person stopped the turn since `stops`, or left the conversation it is in. */
  const stoppedSince = (stops: number) => () =>
    stopEpoch.current !== stops || !onScreen.current;

  /**
   * The follow of the run a message was refused for (`followRefusingRun`), while it goes: the
   * conversation is free for the next message only once it is over (`freeToSend`).
   */
  const followingRefused = useRef<Promise<void> | null>(null);

  /**
   * A RUN REFUSED BECAUSE ANOTHER WAS GOING IS FOLLOWED TO ITS END HERE, AND ITS REPLY READ IN, BEFORE
   * THE MESSAGE GOES AGAIN. A refusal is the server saying a turn is going that this page hasn't
   * heard: a page just loaded or opened from a link, whose join was let go before it heard the run
   * (`sendWaiting`), or a run started on another device. The message waited as queued and went once
   * the server was free, but nothing here followed the turn it waited for: its reply never reached
   * the screen, and the message went to the Bot without it, as if the Bot had never answered. So the
   * run going is joined as a run the server carries on is (`followServerTurn`), streaming its reply
   * in, and the stored thread is read back after it for anything the stream did not bring. Claude
   * and ChatGPT, opened on a reply still being written, stream the rest of it in the same way.
   */
  const followRefusingRun = (target: typeof agent) => {
    if (followingRefused.current) return;
    const stops = stopEpoch.current;
    const before = new Set(target.messages.map((message) => message.id));
    const left = () => stoppedSince(stops)() || agentRef.current !== target;
    const follow = (async () => {
      try {
        await followServerTurn({
          agent: target,
          conversationId: channel.id,
          heard: null,
          join: joinThread(target),
          quietMs: quietRunPeriod.ms,
          stopped: left,
        });
        if (!left()) await readBackFromThread(target, before);
      } catch {
        // Nothing followed or read is no reason to hold the message: the server is asked as before.
      } finally {
        followingRefused.current = null;
      }
    })();
    followingRefused.current = follow;
  };

  /** The reply a read-back put right, for the roster, as a run's end would have told it. */
  const reportReadBack = (target: typeof agent) => {
    const reply = runReply(
      target.messages,
      assistantMessagesBeforeRun.current,
      authoredComponents(),
    );
    if (!reply || reply.id === reportedReply.current) return;
    reportedReply.current = reply.id;
    reportRef.current(reply.text, runtimeAgentId, reply.messageId);
  };

  /**
   * Everything `say` does once it has something worth sending, split out so the counter it is
   * wrapped in covers every way out of here, a throw included.
   */
  const deliver = async (
    trimmed: string,
    attachments: Attachment[],
    sent?: Message,
    firstTaskRun?: FirstTaskRun,
    /** The task the person replied to, when they wrote in a reply aimed at one task. */
    replyTo?: string,
  ) => {
    // Whose turn this is, before anything it waits on (lib/copilot/start-run.ts).
    const askedIn = turnAsked();
    /*
     * NO READ WAITS BEHIND ANOTHER IN FRONT OF THE RUN. As Claude and ChatGPT send, the request leaves
     * as soon as what it carries is known, and everything else the page does catches up beside it.
     * A send from Home used to wait for the join, then the voice chats, then the stored thread, one
     * after another. So every read the run needs starts here, together: the voice chats and the
     * onboarding answer now, beside the join; the join itself is ended for this message rather than
     * left to replay to its deadline (`sendWaiting`); and the stored thread the join has just read
     * onto the agent is not read again. What the run carries is exactly what it carried before.
     * send-leaves-at-once.test.tsx holds it, and send-reads-together.test.ts keeps a read from being
     * put in front of the run again.
     */
    const joinReadsBefore = joinReads.current;
    // The first message of a conversation just made here: no call has been had in it (`fresh`).
    const first = firstOfFresh.current;
    const voiceRead: Promise<VoiceChatEntry[]> | null = first
      ? null
      : loadVoiceArchive(channel.id);
    // Not yet a rejection nobody hears: it is awaited below, or the send has failed before then.
    voiceRead?.catch(() => undefined);
    const onboardingRead = firstTaskRun
      ? sharesOnboardingData()
      : Promise.resolve(false);
    // Where this send stands, should it stall before its run starts (`watchSendStall`).
    const stall = sendStall.current;
    stall?.at("waiting_runtime");
    // Wait briefly for the runtime agent instance before adding the message.
    if (!isReadyRef.current) {
      await Promise.race([
        readyGatePromise,
        afterMs(SEND_WITHOUT_RUNTIME_AFTER_MS),
      ]);
    }

    /*
     * EVERY TURN WAITS FOR THE JOIN, not just the first of a new channel: a message added while the
     * connect is in flight is erased by it either way. Unbounded only in appearance — the join
     * effect bounds itself and opens this gate from a `finally`. If that effect never ran there is
     * no runtime agent, and no connect in flight to wait on.
     */
    if (isReadyRef.current) {
      /*
       * BOUNDED HERE TOO. The join bounds itself, but one kept for a turn it took to be going waits
       * on that turn's quiet watch, and the history read after it has its own retries: a message
       * drawn as sent waited behind all of it with nothing said. Past `SEND_WAITS_FOR_JOIN_MS` it
       * is never left drawn as sent: behind a turn going, it waits as queued, kept and shown, and
       * goes once the turn is over; otherwise it is said as not sent and its words go back in the box.
       */
      let joinedInTime = false;
      stall?.at("waiting_join");
      // The join's replay ends for this message now (`sendWaiting`), unless it carries a turn.
      sendsWaitingForJoin.current += 1;
      cutJoinForSend.current();
      try {
        await Promise.race([
          joinGatePromise.then(() => {
            joinedInTime = true;
          }),
          afterMs(SEND_WAITS_FOR_JOIN_MS),
        ]);
      } finally {
        sendsWaitingForJoin.current -= 1;
      }
      if (!joinedInTime) {
        if (agentRef.current.isRunning) throw new StillWorkingError();
        turnFailure.current = NOT_SENT;
        setRunError({ message: NOT_SENT });
        recordNeverLeft("join_timeout");
        throw markSaid(new Error(NOT_SENT));
      }
    }
    // Sent while a long history is still on its way (`pull`): the turn shows rather than waiting
    // behind the placeholder, and the history is read again once the turn is over.
    setRestoring(false);
    stall?.at("reading_history");

    // Every wait is behind us, so this is the agent the screen is actually rendering. Read once and
    // used throughout, so the message, the repair and the run cannot land on two different agents.
    // Give initial voice history time to restore, while keeping ordinary chat usable on failure.
    setVoiceContextNotice(null);
    firstOfFresh.current = false;
    /*
     * Started with the send, above, and given as long from here as it always was: a read that came
     * in by then is in the run as it was, and one slower than that is left out as it was.
     */
    let voiceHistoryTimer: ReturnType<typeof setTimeout> | undefined;
    const priorCalls =
      voiceRead === null
        ? []
        : await Promise.race([
            voiceRead,
            new Promise<never>((_resolve, reject) => {
              voiceHistoryTimer = setTimeout(
                () => reject(new Error("Voice history timed out")),
                2000,
              );
            }),
          ])
            .catch(() => {
              setVoiceContextNotice(
                "Couldn’t bring in what was said on the call. You may need to repeat it.",
              );
              return cachedVoiceArchive(channel.id);
            })
            .finally(() => clearTimeout(voiceHistoryTimer));
    const target = agentRef.current;
    /*
     * A call this screen holds no answer for is answered from the stored thread first, so the repair
     * further down only ever explains a call nothing answered. Before this message is added, so each
     * answer goes in beside its call rather than after the person's words. See `withStoredAnswers`.
     *
     * Not when the join this send waited on has just read the store onto the agent: every answer the
     * store holds is on the agent from that read, and asking again only held the run one more read.
     */
    if (
      unansweredToolCalls(target.messages).size > 0 &&
      joinReads.current === joinReadsBefore
    ) {
      const stored = await readThreadMessages(
        channel.threadId,
        runtimeAgentId,
        // Paged, only from the newest turn on, which is where a call left unanswered is.
        pageSizeRef.current !== undefined
          ? {
              pageSize: READ_BACK_PAGE,
              known: target.messages,
              knownUnreadable: unreadableRef.current,
              knownOlderThan: olderThanRef.current,
            }
          : {},
      ).catch(() => null);
      if (stored?.availability === "ready") {
        const answered = withStoredAnswers(target.messages, stored.messages);
        if (answered !== target.messages) target.setMessages(answered);
      }
    }
    const existingMessageIds = new Set(
      target.messages.map((message) => message.id),
    );

    setRunError(null);
    turnFailure.current = null;
    turnRefused.current = false;
    lockRefused.current = false;
    heldRun.current = null;
    stoppedHere.current = false;
    // A Stop from here on is this turn's: it ends any run of the server's the turn follows.
    const stops = stopEpoch.current;
    reportedReply.current = null;
    assistantMessagesBeforeRun.current = new Set(
      target.messages
        .filter((message) => message.role === "assistant")
        .map((message) => message.id),
    );
    awaitingReply.current = true;

    /*
     * NO SKILL ROW. A `/` skill stays at the start of the person's words as `/<command>`, and the
     * server gives the Bot that skill's stored instructions in the instructions it writes for the run
     * (the server). A system row added here never reached a Bot as an
     * instruction: a built-in Bot's runtime drops it, and every harness reads one the browser wrote
     * as conversation data.
     */

    const voiceHistory = voiceArchiveContext(priorCalls);
    const reportOnboarding = firstTaskRun && (await onboardingRead);
    // Older development calls used a system row, which built-in agents discard.
    const previousVoiceContextId = `voice-history:${channel.id}`;
    if (
      target.messages.some((message) => message.id === previousVoiceContextId)
    )
      target.setMessages(
        target.messages.filter(
          (message) => message.id !== previousVoiceContextId,
        ),
      );

    const turnMessage = sent ?? {
      content: toMessageContent(trimmed, attachments),
      id: newId(),
      role: "user" as const,
    };
    turnMessageId.current = turnMessage.id;
    sentHere.current.add(turnMessage.id);
    target.addMessage(turnMessage);
    // The agent draws it from here on (`outgoing`).
    setOutgoing((drawn) => (drawn?.id === turnMessage.id ? null : drawn));
    report(trimmed || describeAttachments(attachments), null, turnMessage.id);

    // Providers reject later turns if prior tool calls have no result; repair before sending.
    const repaired = repairUnansweredToolCalls(
      target.messages,
      undefined,
      leftAnswers(queryClient.getQueryData(approvalQueueOptions().queryKey)),
    );
    if (repaired !== target.messages) {
      target.setMessages(repaired as typeof target.messages);
    }

    // A wait the server already answered must not hold this message back. See the module.
    releaseServerOwnedInterrupts(target);
    /*
     * Whether the run got past the agent's own checks and left the browser. One refused there (an
     * interrupt something else still waits on) never reaches a subscriber's `onRunFailed`, and
     * `copilotkit.runAgent` resolves as if it had answered, so without this the message was counted
     * as sent: the box emptied, and the words were gone on the next reload.
     */
    let started = false;
    // Whether the server began a run with it (RUN_STARTED heard): until then the Bot never had it.
    let began = false;
    // The runs whose end reached this browser, down a run's own stream or a join that followed it.
    const endsHeard = new Set<string>();
    stall?.at("run_requested");
    const watching = target.subscribe({
      onRunInitialized: () => {
        started = true;
        // Built from here in this browser (its Bot's offer, its parts), until its request goes
        // (`runLeaving`, lib/copilot/run-parts.ts).
        stall?.at("run_building");
      },
      onEvent: ({ event }) => {
        if (event.type !== EventType.RUN_FINISHED) return;
        const ended = finishedRunId(event);
        if (ended) endsHeard.add(ended);
      },
      // Live on the thread now: if this chat has closed, the one open for this conversation joins the run.
      onRunStartedEvent: () => {
        began = true;
        stall?.over();
        // The server has the conversation's first message: no page needs to put it back now.
        if (first) forgetFirstMessage(channel.id);
        // Nor any other message this turn sent (`keepUnsent`).
        forgetUnsent(channel.id, turnMessage.id);
        // Its receipt: a correction waiting behind it no longer says it isn't confirmed.
        setUnconfirmedIn(channel.id, null);
        if (!onScreen.current) runStartedAway(channel.id);
      },
    });
    streamBroke.current = false;
    setRunsInFlight((count) => count + 1);
    try {
      /*
       * A RUN WHOSE STREAM BROKE HERE IS READ BACK FROM THE THREAD, AND CARRIED ON ONCE. The run
       * went fine on the server and the thread holds it whole; only what reached this browser was
       * out of shape (`broken-stream.ts`). Its reply drew with pieces missing, and the browser steps
       * it asked for were never taken, so the turn stopped on "Not completed" with nothing said.
       * The stored copy puts the reply right, and steps never taken are answered as not run and the
       * Bot asked again, as a person typing "carry on" did. Never more than once: a second break
       * says so under the turn rather than looping.
       */
      for (let carriedOn = false; ; carriedOn = true) {
        /*
         * A RUN THAT GOES QUIET IS ASKED ABOUT, and ended here only on the runtime's answer: no run
         * going, or no answer (`quiet-run.ts`). Its events reach this browser by a service that can
         * stall, and a run the server gave up then looked like one still thinking: "Running" and
         * Stop, for good. A browser step taken between this turn's runs is quiet of its own, so the
         * watch covers one run at a time.
         */
        // The run this browser last heard start, to ask how it ended if its end is never heard.
        let heardRunId: string | null = null;
        // A run the server carries this turn on in, found going while this one had gone quiet.
        let carried: string | null = null;
        const quiet = watchQuietRun({
          /*
           * A RUN GOING THAT IS NOT THE ONE HEARD HERE is the server carrying the turn on in a run of
           * its own (`carried-turn.ts`). This run's stream won't bring it, so the watch ends and the
           * turn follows that run below.
           */
          ask: async (asked) => {
            const going = await askRunGoing(channel.id, asked);
            if (
              going.liveness === "live" &&
              going.runId &&
              heardRunId !== null &&
              going.runId !== heardRunId
            ) {
              carried = going.runId;
              return "over";
            }
            return going.liveness;
          },
          quietMs: quietRunPeriod.ms,
          // This run going on the server with nothing of it heard here: joined again below.
          silentAfter: SILENT_AFTER_ASKS,
          // And at once when its socket is gone, which can't come back on the token it spent.
          realtime: realtimeTrouble(target),
          // What the server says of the run elsewhere reaches this watch too (`run-truth.ts`).
          conversationId: channel.id,
        });
        const hearing = target.subscribe({
          /*
           * The browser starting the turn's next run (with a step's result) ends the rest, before a
           * word of it arrives. Found on WebKit with the server killed right after the next run was
           * sent: nothing of it ever came, the watch was still resting from the run before, and the
           * server saying it had no run going read as the step still being taken. "Thinking" for good.
           */
          onRunInitialized: () => {
            // A new run: how the last one ended says nothing about this one.
            heardRunId = null;
            quiet.heard();
          },
          onEvent: ({ event }) => {
            if (event.type === EventType.RUN_STARTED)
              heardRunId = startedRunId(event) ?? heardRunId;
            // Between the server's runs the turn is this browser's (a step it takes, a card the
            // person answers), and quiet there is not a run gone missing.
            if (
              event.type === EventType.RUN_FINISHED ||
              event.type === EventType.RUN_ERROR
            )
              quiet.rest();
            else quiet.heard();
          },
        });
        /*
         * THE TURN GOES ON ON THE SERVER WHEN THE SERVER STILL HOLDS IT (`awaitHeldTurn`). Waited on
         * while the server holds it, the conversation reading as working; then the run that carries it
         * on is followed to its end, or, when that run came and went between two looks, the thread is
         * joined and replayed once the server says it finished. True when the turn went on there: whatever was
         * said of the run cut off here is not this turn's last word. `going` is told just before a run
         * going is followed.
         */
        const followHeldTurn = async (going: () => void): Promise<boolean> => {
          const held = await awaitHeldTurn({
            conversationId: channel.id,
            stopped: stoppedSince(stops),
            onHeld: setHeldTurn,
            // The run cut off here, as this browser heard it start: any newer one carried the turn.
            cut: heardRunId,
          });
          try {
            if (held.state === "going") {
              going();
              await followServerTurn({
                agent: target,
                conversationId: channel.id,
                heard: null,
                join: joinThread(target),
                quietMs: quietRunPeriod.ms,
                stopped: stoppedSince(stops),
              });
              return true;
            }
            if (
              held.state === "carried" &&
              endedWhole(await askRunEnding(channel.id, held.runId))
            ) {
              /*
               * Joined, as opening the conversation does: the thread as the server keeps it replaces
               * this turn's copy, without what the cut-off run had drawn of an answer it redid. For a
               * moment only (`CARRIED_REPLAY_MS`): no run is going, so a join that brings nothing
               * stays open until a quiet run's watch gives up on it, 45 seconds on.
               */
              const replayed = followCarriedRun({
                agent: target,
                join: joinThread(target),
                conversationId: channel.id,
                quietMs: quietRunPeriod.ms,
              });
              const replayedInTime = await Promise.race([
                replayed.then(() => true),
                afterMs(CARRIED_REPLAY_MS).then(() => false),
              ]);
              if (!replayedInTime) {
                await target.detachActiveRun().catch(() => undefined);
                await replayed.catch(() => undefined);
              }
              /*
               * AND READ BACK WHEN THE JOIN BROUGHT NO ANSWER. Found in the two-server kill test in
               * WebKit: the join of a thread with no run going brought nothing and stayed open, and
               * the answer the server had stored stayed off the screen past the test's bound. The
               * stored thread is read, and read again once the turn is over, as a turn whose stream
               * broke here is.
               */
              if (!turnAnswered(target.messages)) {
                const whole = await readBackFromThread(
                  target,
                  existingMessageIds,
                );
                if (whole) reportReadBack(target);
                readAfterTurn.current ??= {};
              }
              return true;
            }
            return false;
          } finally {
            setHeldTurn(null);
            // The wait on the turn the server held is over: a cut-off it did not carry on is said.
            doneAskingHeld();
          }
        };
        const run = withVoiceContext(
          copilotkit,
          target.agentId,
          voiceHistory,
          () =>
            whileObserved(target, () =>
              startRun(
                copilotkit,
                {
                  agent: target,
                  ...(!carriedOn && firstTaskRun
                    ? { runId: firstTaskRun.runId }
                    : {}),
                  ...(!carriedOn && (reportOnboarding || replyTo)
                    ? {
                        forwardedProps: {
                          ...(reportOnboarding
                            ? { openbotOnboarding: firstTaskRun }
                            : {}),
                          /*
                           * A REPLY AIMED AT ONE TASK SAYS SO (R33): written in the dock's reply to
                           * that task's request, so the server refuses to pass it on to, or stop, any
                           * other task, and the Bot asks which the person meant. This message only.
                           */
                          ...(replyTo
                            ? { [REPLY_TO_PROP]: { taskId: replyTo } }
                            : {}),
                        },
                      }
                    : {}),
                },
                askedIn,
              ),
            ),
        );
        const ended = await Promise.race([
          run.then(() => "ran" as const),
          quiet.over,
        ]).finally(() => {
          quiet.stop();
          hearing.unsubscribe();
        });
        if (ended !== "ran") {
          /*
           * THIS RUN IS GOING ON THE SERVER AND NOTHING OF IT REACHES HERE (`SILENT_AFTER_ASKS`).
           * Not stopped: its stream is let go of, and the thread is joined again below, which
           * replays what this browser missed and streams the rest of the run in.
           */
          const silent = ended === "silent";
          // The run is let go of here; whatever it does later is not this turn's any more.
          run.catch(() => undefined);
          /*
           * And a step the browser is still taking is stopped with it. Left running, a save whose
           * request came back after the server did started the turn's next run under a notice that
           * said the turn was over. What it says now is this turn's last word, so nothing after it
           * is reported as a failure of its own.
           */
          stoppedHere.current = true;
          // Not while the server carries the turn on: a stop reaches the thread's run, which is its.
          // Nor a run going that this browser only stopped hearing: it is followed below.
          if (carried === null && !silent) {
            try {
              copilotkit.stopAgent({ agent: target });
            } catch {
              // Nothing left to stop.
            }
          } else letGoHere(copilotkit, target);
          const detached = target.detachActiveRun().catch(() => undefined);
          awaitingReply.current = false;
          // Whether the follow below ended on asks the server did not answer.
          let lostTouch = false;
          // Whether the server keeps the run as stopped (`cancelled`), by the person or on the server.
          let cancelledOnServer = false;
          // The run the server says failed, to ask why where nothing here heard it.
          let failedOnServer: string | null = null;
          // What the thread holds is what was saved: read back when the runtime can be asked.
          if (ended === "over" || silent) {
            // A run still going has no ending yet: it is asked for once the run is followed to it.
            let ending =
              heardRunId && !silent
                ? await askRunEnding(channel.id, heardRunId)
                : "unknown";
            // The run `ending` is about.
            let endingOf: string | null =
              heardRunId && !silent ? heardRunId : null;
            /*
             * A TURN THE SERVER CARRIED ON IS FOLLOWED, AND JUDGED BY ITS LAST RUN. The server runs a
             * Bot's computer steps itself and carries a turn on in runs of its own: past a run's step
             * limit or deadline, or on another server after the one running it stopped. A phone that
             * slept through that woke to "The Bot stopped before it finished" under a turn the server
             * had carried to its answer, because the run it last heard was the one that stopped. So
             * when a run is going, or the run heard here did not finish, the thread is joined: what
             * ran meanwhile is replayed, a run still going streams in to its end, and the turn is
             * judged by the last run the thread holds. What a replay says of a run that failed
             * along the way is not this turn's last word, so it is not said (`quietReplay`).
             */
            if (carried !== null || silent || ending !== "finished") {
              await detached;
              replayedFailure.current = null;
              quietReplay.current = true;
              let last: string | null = null;
              try {
                /*
                 * A RUN STILL GOING IS FOLLOWED AGAIN, NOT SAID TO HAVE STOPPED. Found on OpenBot
                 * Cloud: a Bot's subagents worked for minutes with nothing of the run reaching the
                 * page, the server too slow meanwhile to answer the page's asks in time, and the
                 * follow ended on the asks it could not answer. The run was asked how it ended while
                 * it was still going, and the turn said "The Bot stopped before it finished" over a
                 * run that went on to succeed. A run the server says has no ending yet, followed by a
                 * join that lost touch with it, is followed again, as often as a quiet run is asked
                 * about (`UNANSWERED_TRIES`), each time as long as the server answers.
                 */
                for (let round = 1; ; round += 1) {
                  const replayed = await followCarriedRun({
                    agent: target,
                    join: joinThread(target),
                    conversationId: channel.id,
                    /*
                     * A RUN THE SERVER SAYS IS OVER, WITH NONE CARRYING IT ON, IS ONLY REPLAYED: the
                     * join is asked about as soon as a carried turn's replay is (`CARRIED_REPLAY_MS`).
                     * SEEN IN REAL USE, 12 DEC 2026: with the service that carries a run's events
                     * stalled, the replay of a run the server had failed brought nothing, and the
                     * turn read "Thinking" for another quiet period after the server had said so.
                     */
                    quietMs:
                      ended === "over" && carried === null
                        ? Math.min(quietRunPeriod.ms, CARRIED_REPLAY_MS)
                        : quietRunPeriod.ms,
                  });
                  last = replayed.runId ?? last;
                  lostTouch = replayed.ended === "unreachable";
                  if (
                    replayed.ended === "joined" &&
                    !turnAnswered(target.messages)
                  )
                    last =
                      (await followServerTurn({
                        agent: target,
                        conversationId: channel.id,
                        heard: last ?? heardRunId,
                        join: joinThread(target),
                        quietMs: quietRunPeriod.ms,
                        stopped: stoppedSince(stops),
                      })) ?? last;
                  // The run the turn is judged by: the last one the thread holds.
                  const judged: string | null =
                    last ?? carried ?? (silent ? heardRunId : null);
                  if (judged === null || (judged === heardRunId && !silent))
                    break;
                  ending = await askRunEnding(channel.id, judged);
                  endingOf = judged;
                  if (
                    !(lostTouch && ending === "going") ||
                    round >= UNANSWERED_TRIES ||
                    stoppedSince(stops)()
                  )
                    break;
                }
              } finally {
                quietReplay.current = false;
              }
              // The server says the run stopped: that is what is said, in touch or not.
              if (ending === "stopped" || ending === "cancelled")
                lostTouch = false;
              // Stopped, not cut off: said as a stop (`RunEnding`).
              cancelledOnServer = ending === "cancelled";
            }
            if (ending === "stopped") failedOnServer = endingOf;
            let whole = await readBackFromThread(target, existingMessageIds);
            /*
             * A STORED COPY BEHIND THE SCREEN IS NOT A RUN THAT STOPPED. Found by the nightly soak
             * against Intelligence staging, in WebKit at a phone's width: the page was hidden
             * mid-reply and shown again with no network for six seconds, joined the thread again,
             * and heard the reply through to the run's end. The store writes a run's messages as it
             * takes in the run's events, and held 3,352 of the reply's 5,117 characters when the run
             * finished and all of it nine seconds later, after the reads above. So a reply whole on
             * screen ended "The Bot stopped before it finished", with Continue, on a run the server
             * said had succeeded. A run whose end reached this browser was drawn whole as it ran, so
             * the store has nothing to add to it. One whose end didn't is read again for longer.
             */
            const endHeard = endingOf !== null && endsHeard.has(endingOf);
            if (ending === "finished" && !whole && !endHeard)
              whole = await readBackFromThread(
                target,
                existingMessageIds,
                lateReadBackDelays(),
              );
            if (whole) reportReadBack(target);
            const unrun = unansweredToolCalls(target.messages).size > 0;
            // Carried on below, once: see the next run's own read-back.
            const carryOn =
              ending === "finished" &&
              (whole || endHeard) &&
              unrun &&
              !carriedOn;
            // A copy that may still be behind the run is read again until it settles.
            if (!carryOn && (!whole || !endHeard))
              void settleFromThread(target, existingMessageIds, endHeard);
            /*
             * A RUN THAT FINISHED IS SHOWN AS FINISHED, though its end never reached here, and
             * whether or not its stored copy has caught up: the server says how it ended, and it
             * finished. Its reply is the one drawn here or read back from the thread, and nothing is
             * left for this browser to do. A run that stopped part way, or one the server can't say
             * about, keeps the notice and its Continue. See `askRunEnding`.
             */
            if (ending === "finished" && !unrun) break;
            /*
             * A RUN THAT ENDED TO ASK THE PERSON IS WAITING, NOT STOPPED: its card is on the screen,
             * and their answer carries the turn on (on the server, or in this browser for a card the
             * browser answers). No notice and no Continue, and its waiting step is not answered here.
             */
            if (ending === "waiting") break;
            /*
             * A RUN THAT FINISHED ON A STEP THIS BROWSER NEVER HEARD IS CARRIED ON, ONCE. Found on
             * OpenBot Cloud, in a phone's web view, on a long task at the highest reasoning level:
             * the Bot's run finished on the server by handing this browser a command to run on its
             * computer, as every run does that needs the computer. The phone was not listening when
             * it ended, so the command never ran, and the turn ended "The Bot stopped before it
             * finished". Continue brought the next run, which ended on the next command the same way,
             * three times in one conversation. The run did nothing wrong and this browser was never
             * asked: the step is answered as not run and the Bot asked again, as the person pressing
             * Continue did, and as a run whose stream broke here is. Never more than once a turn: a
             * second time keeps the notice and its Continue.
             */
            if (carryOn) {
              await detached;
              const answered = repairUnansweredToolCalls(target.messages);
              if (answered !== target.messages)
                target.setMessages(answered as typeof target.messages);
              stoppedHere.current = false;
              continue;
            }
          }
          /*
           * Nor while the server says it is still carrying the turn on, between one run and the next:
           * the conversation follows its next run as it appears (`carriedByServer`).
           */
          if (carriedByServerRef.current) break;
          /*
           * Nor while the server still holds the turn, its server having died, though the work this
           * page was told of does not list it: the server that died says nothing more. Found in the
           * two-server kill test, killed mid-step: the run went quiet here with no word of its end, and
           * the turn said it was interrupted while another server carried it to its answer.
           */
          if (await followHeldTurn(() => undefined)) {
            replayedFailure.current = null;
            break;
          }
          /*
           * A RUN THE SERVER SAYS STOPPED, WHOSE RUN_ERROR THE REPLAY BROUGHT, ENDS IN ITS OWN WORDS
           * (`replayedFailure`), as it would have had this browser heard it. A turn the server keeps
           * as refused is drawn under its message from that record, so its words are not said again.
           */
          const failure = replayedFailure.current;
          replayedFailure.current = null;
          if (ended !== "unreachable" && !lostTouch && failure !== null) {
            if (failure.refused)
              void queryClient.invalidateQueries({
                queryKey: channelKeys.refusedTurns(channel.id),
              });
            else
              setRunError({
                message: failure.message,
                ...(failure.code ? { code: failure.code } : {}),
              });
            break;
          }
          // One whose end nothing here heard is said in the words the server keeps for it.
          const why =
            failedOnServer !== null && ended !== "unreachable" && !lostTouch
              ? await askRunFailure(channel.id, failedOnServer)
              : null;
          if (why === "refused") {
            void queryClient.invalidateQueries({
              queryKey: channelKeys.refusedTurns(channel.id),
            });
            break;
          }
          /*
           * A run this browser lost touch with is not said to have stopped unless the server says it
           * did: OpenBot lost touch with it, which is what happened.
           */
          setRunError(
            cancelledOnServer && ended !== "unreachable" && !lostTouch
              ? ({ message: TURN_STOPPED, ending: "stopped" } as TurnEnding)
              : (why ?? {
                  message:
                    ended === "unreachable" || lostTouch
                      ? RUN_UNREACHABLE
                      : RUN_ENDED_UNHEARD,
                }),
          );
          break;
        }
        /*
         * A STREAM LOST HERE IS NOT A TURN THAT FAILED while the server still has a run going. A
         * phone's connection drops, or the server the run's events came through leaves, and this
         * run's stream ends in an error while the run goes on, or another server carries the turn on
         * in a run of its own. When the server says a run is going, the failure is not said: the
         * turn rejoins the thread and follows that run, and its own end says how the turn went.
         *
         * AND NOT WHILE THE SERVER STILL HOLDS THE TURN. The server running it died: its run was cut
         * off ("Runner connection dropped"), and another server takes the turn up only once it sees
         * the first is gone, so at first no run is going. The page waits while the conversation's
         * work lists the turn, reading as working with no notice, and follows the run as it starts
         * (`followHeldTurn`). The notice is said only once the server no longer holds the turn.
         */
        if (
          turnFailure.current !== null &&
          !turnRefused.current &&
          !stoppedHere.current
        ) {
          const lost = turnFailure.current;
          const putAway = () => {
            turnFailure.current = null;
            awaitingReply.current = false;
            setRunError((shown) => (shown?.message === lost ? null : shown));
          };
          if (await followHeldTurn(putAway)) putAway();
        }
        /*
         * A RUN THAT ENDED BEFORE THE BOT ANSWERED MAY NOT BE THE END OF THE TURN. The server carries
         * a turn on in a run of its own when the server running it leaves (`carried-turn.ts`), and
         * this run's stream ends without it, on the last step it answered. The turn follows that
         * run here, the working dot staying on, its steps and its answer streaming in. Not a turn
         * waiting on the person, whose next run starts only when they answer. Asked once, at once: a
         * turn that ended without words is not held up waiting to see whether one comes. When no
         * run is going, the thread is read again once the turn is over, for anything the server
         * wrote that this stream did not bring.
         */
        if (
          endsOnStep(target.messages) &&
          !streamBroke.current &&
          turnFailure.current === null &&
          !stoppedHere.current &&
          !waitsOnPerson(target)
        ) {
          await followServerTurn({
            agent: target,
            conversationId: channel.id,
            heard: heardRunId,
            join: joinThread(target),
            quietMs: quietRunPeriod.ms,
            stopped: stoppedSince(stops),
          });
        }
        if (!streamBroke.current || turnFailure.current !== null) break;
        streamBroke.current = false;
        awaitingReply.current = false;
        /*
         * The server may still be running the run whose stream broke here, or carrying the turn on
         * in its next one: followed to its end before the thread is read back, so a turn still going
         * is not answered as cut off and asked again beside the server's own run. A turn the server
         * holds with no run going yet, its server having died, is waited for (`followHeldTurn`).
         */
        if (!(await followHeldTurn(() => undefined)))
          await followServerTurn({
            agent: target,
            conversationId: channel.id,
            heard: null,
            join: joinThread(target),
            quietMs: quietRunPeriod.ms,
            stopped: stoppedSince(stops),
          });
        const whole = await readBackFromThread(target, existingMessageIds);
        if (whole) reportReadBack(target);
        const unrun = unansweredToolCalls(target.messages).size > 0;
        // A copy that may still be behind the run is read again until it settles, as above.
        const heardEnd = heardRunId !== null && endsHeard.has(heardRunId);
        if (!(whole && unrun && !carriedOn) && (!whole || !heardEnd))
          void settleFromThread(target, existingMessageIds, heardEnd);
        if (whole && !unrun) break;
        if (whole && !carriedOn) {
          const answered = repairUnansweredToolCalls(target.messages);
          if (answered !== target.messages)
            target.setMessages(answered as typeof target.messages);
          continue;
        }
        setRunError({ message: STREAM_BROKE });
        break;
      }
    } finally {
      watching.unsubscribe();
      setHeldTurn(null);
      setRunsInFlight((count) => count - 1);
    }
    /*
     * REFUSED BECAUSE A RUN WAS STILL GOING: nothing ran, so the message was never part of the
     * conversation. It comes off the screen, and the throw parks it as queued to go again by itself
     * once the conversation is free (`conversation-view.tsx`). See `lockRefused`.
     */
    /*
     * HELD FOR A REQUEST: nothing ran and nothing was posted, so the message was never part of the
     * conversation. It comes off the screen, and the throw puts the words back in the box while the
     * request comes forward in the dock (`heldRun`).
     */
    if (heldRun.current) {
      const held = heldRun.current;
      heldRun.current = null;
      awaitingReply.current = false;
      turnFailure.current = null;
      target.setMessages(
        target.messages.filter((message) => existingMessageIds.has(message.id)),
      );
      throw new HeldForRequestError(held);
    }
    if (lockRefused.current) {
      lockRefused.current = false;
      awaitingReply.current = false;
      askFreeFirst.current = true;
      target.setMessages(
        target.messages.filter((message) => existingMessageIds.has(message.id)),
      );
      // The turn it was refused for is followed here, its reply read in (`followRefusingRun`).
      followRefusingRun(target);
      throw new StillWorkingError();
    }
    if (!started && turnFailure.current === null && awaitingReply.current) {
      awaitingReply.current = false;
      // It never left this browser, so it is not part of the conversation: the words go back in the box.
      target.setMessages(
        target.messages.filter((message) => existingMessageIds.has(message.id)),
      );
      turnFailure.current = NOT_SENT;
      setRunError({ message: NOT_SENT });
      recordNeverLeft("run_never_started");
    }

    /*
     * A TURN THAT DID NOT HAPPEN FAILS THE SEND, which is the only way anything upstream can tell.
     * See `turnFailure` for why the resolved promise above says nothing about that.
     *
     * AFTER the `finally`, not inside the `try`: the run is over either way, so the counter that
     * draws the Stop button must come down before this throws. Throwing from inside would leave
     * `runsInFlight` high for a run that has already ended.
     *
     * WHAT THE THROW REACHES, so it is clear this is a message and not a crash. It is thrown only for
     * a turn whose run never began (below). The composer's `catch` puts the words and the chips back;
     * `conversation-view.tsx` puts a drained queue back as retryable entries carrying their files.
     * Nothing here reports the failure — `runError` was already set from the same `fail` that set
     * this, and the transcript already draws it — so this adds a retry, not a second sentence.
     *
     * THE MESSAGE STAYS ON SCREEN. `deliver` added it above and nothing takes it away: it is what
     * the failed turn WAS, it is what the notice under it is about, and removing it would delete a
     * partial answer that a mid-stream failure had already produced. The retry is the notice's Try
     * again: for a run that never began, the words back in the box (`sendUnsentAgain`); for one that
     * began and did nothing, the same message run again under its own id (`tryTurnAgain`).
     */
    /*
     * EXCEPT A TURN THAT HAD ALREADY DONE SOMETHING. Its message was sent and acted on, so it is
     * not handed back to be sent again: run again, it would repeat what already ran. The notice
     * under it says what went wrong. See `turnDidWork`.
     */
    /*
     * NOR A TURN THAT WAS CUT OFF. Its message reached the Bot, whose connection was then cut (its
     * backend stopped answering, its model's connection dropped), and the notice under it offers
     * Continue, which picks the turn up with the message in front of the Bot. Found on a Cloud
     * dogfood: a turn cut before it did anything put the words back in the box as if nothing had
     * been sent, under a notice that said nothing of it.
     */
    /*
     * NOR A TURN THE SERVER REFUSED FOR THE PERSON. See `turnRefused`: the notice under it says
     * why and who can change it, and the same words sent again are refused again.
     */
    /*
     * NOR ANY TURN THE SERVER BEGAN (RUN_STARTED heard). The server took the message and keeps it in
     * the conversation, whatever the run came to after, so the box empties and nothing is kept to
     * send again (`forgetUnsent` ran as it began). SEEN IN REAL USE: a run began, then
     * ended in a RUN_ERROR before it did anything, and its words went back in the box; sent again,
     * the conversation held the message twice. Claude and ChatGPT keep a message they accepted in the
     * conversation when its answer fails, with the box empty, and offer a retry under it: here the
     * notice's Try again runs the same message again, once (`tryTurnAgain`).
     */
    if (
      turnFailure.current !== null &&
      !began &&
      !turnRefused.current &&
      !carriesOn(turnFailure.current) &&
      !turnDidWork(target.messages, existingMessageIds, turnMessage.id)
    ) {
      /*
       * NO RUN BEGAN, SO THE BOT NEVER HAD IT: the run was asked for and the server began none
       * (its runtime down, the request lost). The notice offers Try again, which sends the words
       * from the box once and takes this copy of the message off the screen (`sendUnsentAgain`).
       */
      setUnsentTurn(turnMessage.id);
      // Said already: `runError` was set by the same `fail` that set `turnFailure`.
      throw markSaid(new Error(turnFailure.current));
    }
    return target.messages
      .filter(
        (message) =>
          message.role === "assistant" && !existingMessageIds.has(message.id),
      )
      .map(messageText)
      .filter(Boolean)
      .join("\n\n");
  };

  /**
   * Whether the conversation is free for the next message: at once, unless a Stop or a refused run
   * left a run that may still be going on the server, when the server is asked (`askFreeFirst`).
   * A server that can't be asked counts as free, so a message is never held for want of an answer.
   * And not while the run a message was refused for is still followed here, its reply not yet in
   * (`followRefusingRun`): the message waits as queued behind it.
   */
  const freeToSend = (): boolean | Promise<boolean> => {
    const following = followingRefused.current;
    if (following) return following.then(freeToSend);
    if (!askFreeFirst.current) return true;
    return askRunGoing(channel.id).then((going) => {
      if (going.liveness === "live") return false;
      askFreeFirst.current = false;
      return true;
    });
  };

  /**
   * Send a user turn through the channel, including activity reporting and history repair.
   *
   * Every user turn in this channel goes through here — what the composer sends, the seed from the
   * compose screen, and a button inside a rendered component. That is what makes the counter worth
   * keeping here rather than in the view: the view sees only the turns it started itself, and a
   * queue that drains on the wrong one of those posts a correction into the middle of an answer.
   */
  const say = async (
    text: string,
    attachments: Attachment[] = [],
    /** The message to send for `text`, when it is more than the words: an answer to a question. */
    sent?: Message,
    firstTaskRun?: FirstTaskRun,
    /** The task the person replied to, when they wrote in a reply aimed at one task (R33). */
    replyTo?: string,
    /** The id a message typed in the box is kept under already (`onSubmit`). */
    keptAs?: string,
  ) => {
    const trimmed = text.trim();
    // A pasted screenshot with no caption is still a message to send: `canSendDraft` already
    // unlocks the button for exactly this case, so refusing it here would leave the button
    // enabled and inert.
    if (!trimmed && attachments.length === 0 && !sent) return "";

    /*
     * Voice and typed requests share this turn boundary, including gaps between frontend tools.
     *
     * NOT WHILE THE JOIN ONLY REPLAYS THE THREAD (`replaying`). The agent says it is running then
     * with nothing running, and a message sent in a conversation just opened was parked as queued
     * behind no turn at all: "Queued" under it, no "Thinking", for as long as the replay took (a
     * second or more on OpenBot Cloud). It is a turn now, drawn at once (`outgoing`), and `deliver`
     * waits for the join as every turn does. A join that finds the Bot answering clears `replaying`
     * at once, so a message sent into a real turn still waits as queued.
     */
    const running = agentRef.current.isRunning && !replayingRef.current;
    if (
      turnsRef.current > 0 ||
      running ||
      turnsGoingAway(channel.id) > 0 ||
      // And while the server carries the last turn on: the next message waits for it to be over.
      carriedByServerRef.current
    ) {
      // Its own kind, so a drained queue tries again once the Bot is free (`StillWorkingError`).
      throw new StillWorkingError();
    }
    /*
     * AFTER A STOP, OR A RUN REFUSED BECAUSE ONE WAS GOING, THE SERVER IS ASKED FIRST. A stopped run
     * can go on for a while on the server before it lets go of the conversation, and a message sent
     * into that is refused. Asked first, the message waits as queued and is never drawn as sent in
     * between. A server that can't be asked is no reason to hold it: it goes.
     */
    if (askFreeFirst.current) {
      if (!(await freeToSend())) throw new StillWorkingError();
      if (
        turnsRef.current > 0 ||
        (agentRef.current.isRunning && !replayingRef.current) ||
        turnsGoingAway(channel.id) > 0 ||
        carriedByServerRef.current
      )
        throw new StillWorkingError();
    }

    /*
     * THE MESSAGE IS ON SCREEN IN THE FRAME IT IS SENT, with "Thinking" under it (`turnsInFlight`),
     * as Claude, ChatGPT and Gemini draw a sent message. `deliver` may still wait for the runtime's
     * agent and for the join before it puts the message on the agent; until then it is drawn from
     * here (`outgoing`), under the same id, so nothing moves when the agent has it.
     */
    const message: Message = sent ?? {
      content: toMessageContent(trimmed, attachments),
      // Try again's message goes under the id it first went under (`sendUnsentAgain`).
      id: keptAs ?? newId(),
      role: "user" as const,
    };
    setOutgoing(message);
    setUnsentTurn(null);
    // Kept in this browser until the server has it: a page gone before then never loses it.
    keepUnsent(
      channel.id,
      sent ? wordsOf(sent) : trimmed,
      attachments,
      message.id,
    );
    // Not confirmed until the server starts its run: a correction sent meanwhile is linked to it.
    setUnconfirmedIn(channel.id, {
      id: message.id,
      words: sent ? wordsOf(sent) : trimmed,
    });
    // On the agent by the end, or never sent (`deliver` took it off again): not drawn from here.
    const noLongerOutgoing = () =>
      setOutgoing((drawn) => (drawn?.id === message.id ? null : drawn));
    // Before this turn lights the roster's row itself (`duringTurn`): see the join's `answering`.
    workingWhenSent.current = rosterSaysWorking(channel.id);
    /*
     * A message that never began, with this screen closed, comes off what this page holds of the
     * conversation, which its next opening starts from. Left there, it read as the server having it,
     * and the kept copy was let go. A server that does have it puts it back as the conversation is read.
     */
    const offThisPage = () => {
      const target = agentRef.current;
      target.setMessages(target.messages.filter(({ id }) => id !== message.id));
    };
    return duringTurn(async () => {
      let reply: string;
      // Watched from the press until its run starts on the server (`watchSendStall`).
      const stall = watchSendStall(channel.threadId);
      sendStall.current = stall;
      try {
        reply = await deliver(
          trimmed,
          attachments,
          message,
          firstTaskRun,
          replyTo,
        );
      } catch (error) {
        stall.over();
        /*
         * ITS COPY STAYS ON ITS WAY UNTIL SOMETHING ELSE HAS SAVED THE WORDS. The queue or the box
         * takes them back a moment later, by this id (`recordPutBack`), and that is what lets go of the
         * copy or marks it ("A failed send's copy", kept-first-message.ts). Marked here, a page that
         * went in that moment lost the message. On a page that is going the copy is the message's one
         * owner, so the queue doesn't park it too (`restoreFailedRun`).
         */
        if (pageLeaving() && keepsUnsent(channel.id))
          noteKeptForTheNextPage(error);
        noteSentUnder(error, message.id);
        // Either way it is no longer a message waiting for its receipt.
        setUnconfirmedIn(channel.id, null);
        if (!onScreen.current && !(error instanceof StillWorkingError))
          offThisPage();
        throw error;
      } finally {
        if (sendStall.current === stall) sendStall.current = null;
      }
      stall.over();
      /*
       * The turn ran: the server has the message. Not known once this screen has closed: what hears a
       * run fail (`turnFailure`) went with it, so a run that never began ends here as one that ran. One
       * heard to begin let go of its copy then; any other is left for the next opening, which asks the
       * conversation for it by its id.
       */
      if (onScreen.current) forgetUnsent(channel.id, message.id);
      else if (leaveUnsent(channel.id, message.id)) offThisPage();
      setUnconfirmedIn(channel.id, null);
      /*
       * The person left while this turn was running (holding control of the Bot's browser, say) and the turn went on
       * without this screen. The run-finished subscription that tells the roster what the Bot said went with it, so the
       * reply is reported here.
       */
      if (!onScreen.current) {
        // A turn that said nothing and drew its answer is reported by what it drew.
        const drawn = runReply(
          agentRef.current.messages,
          assistantMessagesBeforeRun.current,
          authoredComponents(),
        );
        reportRef.current(
          reply || (drawn?.text ?? ""),
          runtimeAgentId,
          drawn?.messageId,
        );
      }
      return reply;
    }, noLongerOutgoing);
  };

  /**
   * TRY AGAIN ON A MESSAGE THAT NEVER REACHED THE BOT. Its words are back in the box; they go from
   * there, once, through the box's own Send (`sendBoxAgain`), under the id the message first went
   * under (`sendAgainAs`), and the copy a failed run left drawn is taken off first, so the
   * conversation shows the message once.
   */
  const sendUnsentAgain = () => {
    sendAgainAs.current = unsentTurn;
    // Nothing in the box to send (the words went back to the queue instead): nothing changes.
    if (!sendBoxAgain(channel.id)) {
      sendAgainAs.current = null;
      return;
    }
    const failed = unsentTurn;
    if (failed) {
      const target = agentRef.current;
      if (target.messages.some(({ id }) => id === failed))
        target.setMessages(target.messages.filter(({ id }) => id !== failed));
    }
    setUnsentTurn(null);
  };

  /**
   * TRY AGAIN ON A TURN THE SERVER BEGAN AND THAT FAILED BEFORE IT DID ANYTHING: the same message run
   * again, as itself (`sendAgain`: its id, words, skill and files), with no second message. The
   * server keeps a message once by its id (the runtime stores only the ids its thread does not have),
   * so the conversation and the Bot both have it once, as ChatGPT's Regenerate runs a failed answer
   * again under the same message. A run that never began this time is said as not sent, its words in
   * the box, as any send that never left is.
   */
  const tryTurnAgain = (message: Message) => {
    void sendAgain(message).catch((error: unknown) =>
      sayUnsaid(error, {
        noBox: { text: wordsOf(message), attachments: attachmentsOf(message) },
      }),
    );
  };

  /**
   * SAY A SEND THAT FAILED, UNLESS IT WAS SAID ALREADY (`saidOnScreen`): the message wasn't sent, with
   * Try again, as Claude and ChatGPT say a message that failed and keep it to send again. Every step
   * of a send comes through here: adding a Bot, the message to a group, the run, the join, the files,
   * and anything that throws on the way. A message queued behind a turn (`StillWorkingError`) is not a
   * failure: the queue keeps it and draws it. `noBox`: the words came from no box (a starter, a
   * button a Bot drew, a conversation's first message), so they go in this conversation's box, as a
   * typed send's go back to it (composer.tsx), and Try again sends them from there. `id`: the id the
   * message first went under, for Try again to send it under again.
   *
   * A STEP THE SERVER REFUSED FOR GOOD (`retryable: false`, `sendRefused`) is said by its code, with
   * no Try again, which could only fail the same way: the one way on that helps, where there is one
   * (a new conversation with `to`, the Bots the message was for, carrying `words`), and the words
   * still in the box.
   */
  const sayUnsaid = (
    error: unknown,
    {
      noBox,
      id,
      words,
      to,
    }: {
      noBox?: { text: string; attachments?: readonly Attachment[] };
      id?: string | null;
      words?: string;
      to?: readonly string[];
    } = {},
  ) => {
    if (error instanceof StillWorkingError && !noBox) return;
    if (
      noBox &&
      putInBox(channel.id, noBox.text, noBox.attachments, sentUnderOf(error))
    )
      setComposerOpenings((count) => count + 1);
    if (typeof error === "object" && error !== null && saidOnScreen.has(error))
      return;
    // One OpenBot never answered leaves nothing on the server: recorded by name (`recordUnsentError`).
    recordUnsentError(error);
    // Said as every screen that sends a message says it (lib/channels/unsent.ts).
    const said = unsentSaid(error);
    if (!said.sendsAgain) {
      const text = words ?? noBox?.text;
      setRefusedWay(
        said.way === "new-conversation" && text
          ? {
              for: said.ending,
              botIds: to?.length ? [...to] : [runtimeAgentId],
              text,
            }
          : null,
      );
      setUnsentTurn(null);
      setRunError(said.ending);
      return;
    }
    if (id) setUnsentTurn(id);
    setRunError(said.ending);
  };
  const sayUnsaidRef = useRef(sayUnsaid);
  sayUnsaidRef.current = sayUnsaid;

  /**
   * Send a message that was refused before it ran again, as itself: the same id, words, skill and
   * files, on the Bot and model the conversation has now. Once only: the server refuses a second
   * copy, from another tab say, as a busy conversation. That copy is never queued to go later. The
   * message stays as it was, and the conversation is read again, which shows the one that went.
   * And the press is answered (`NOT_SENT_AGAIN`): turned away and said nowhere, Try again and Send
   * again did nothing anyone could see.
   */
  const sendAgain = async (message: Message) => {
    await runModel.beforeSend();
    const target = agentRef.current;
    const held = target.messages.some(({ id }) => id === message.id);
    const sentence = refusals.get(message.id);
    if (held)
      target.setMessages(target.messages.filter(({ id }) => id !== message.id));
    setSentAgain((now) => new Set(now).add(message.id));
    setRefusals((now) => {
      const left = new Map(now);
      left.delete(message.id);
      return left;
    });
    try {
      await say(wordsOf(message), attachmentsOf(message), message);
    } catch (error) {
      if (!(error instanceof StillWorkingError)) throw error;
      // Never queued: the conversation has this message already, and shows it.
      forgetUnsent(channel.id, message.id);
      if (held && !target.messages.some(({ id }) => id === message.id))
        target.addMessage(message);
      setSentAgain((now) => {
        const left = new Set(now);
        left.delete(message.id);
        return left;
      });
      if (sentence !== undefined)
        setRefusals((now) => new Map(now).set(message.id, sentence));
      setRunError({ message: NOT_SENT_AGAIN });
      pullHistoryRef.current?.();
    }
  };

  /**
   * Count `work` as a turn of this conversation for as long as it goes: what `turnsInFlight` says
   * above, the roster's working indicator, and the chat open next if this one closes meanwhile.
   * `over` runs first once the work has ended, before the turn stops counting.
   */
  const duringTurn = async <T,>(
    work: () => Promise<T>,
    over?: () => void,
  ): Promise<T> => {
    const turn = {};
    turnTokens.current.add(turn);
    // A Stop pressed before the messages were in was for the turn before this one.
    setStoppedUnread(false);
    // Started with this chat closed (what was queued, sent as the turn before it ended): the chat
    // open for this conversation says the Bot is working on it, as for a turn that was going as it closed.
    if (!onScreen.current) turnsLeftRunning(channel.id, [turn]);
    turnsRef.current += 1;
    setTurnsInFlight(turnsRef.current);
    if (turnsRef.current === 1) {
      void setChannelBusy({ channelId: channel.id, busy: true });
    }
    try {
      return await work();
    } finally {
      over?.();
      turnsRef.current -= 1;
      setTurnsInFlight(turnsRef.current);
      // Sent from here rather than from an effect on `turnsInFlight`: this runs after unmount, that
      // does not, and the last turn out is what takes the roster's working indicator down.
      if (turnsRef.current === 0) {
        void setChannelBusy({ channelId: channel.id, busy: false });
        // A Bot's line said here while the turn went on is read now that it is over, and waited
        // for, with a task's report, as the read held back waited for them (`readAfterTurn`).
        const held = readAfterTurn.current;
        if (held) {
          readAfterTurn.current = null;
          pullHistoryRef.current?.(held);
        }
      }
      turnTokens.current.delete(turn);
      // And the conversation open now, if the person came back, reads what this turn stored.
      if (!onScreen.current) {
        turnsNoLongerAway(channel.id, [turn]);
        turnFinishedAway(channel.id);
      }
    }
  };

  /**
   * Send the person's answer to a wait the Bot raised itself, as the `resume` of a run.
   *
   * A TURN LIKE ANY OTHER, WITHOUT A MESSAGE. It is counted and watched as `say`'s are, so what the
   * Bot goes on to say reaches the roster and a run that fails is said under the transcript. Sent
   * bare, neither happened: `copilotkit.runAgent` resolves on a failed run (`turnFailure`), so a
   * gateway's 503 looked like an answer that went, with the card back and nothing said.
   *
   * THROWS ONLY WHEN THE RUN NEVER LEFT THIS BROWSER, so the card says so beside its buttons: a run
   * the agent refused on its own checks reaches no subscriber, and nothing else would say it. One
   * that failed on the way is already said under the transcript, by the same `fail` as any turn.
   */
  const answerBotWait = ({ resume, forwardedProps }: InterruptRunInput) => {
    const askedIn = turnAsked();
    return duringTurn(async () => {
      const target = agentRef.current;
      setRunError(null);
      turnFailure.current = null;
      turnRefused.current = false;
      stoppedHere.current = false;
      reportedReply.current = null;
      assistantMessagesBeforeRun.current = new Set(
        target.messages
          .filter((message) => message.role === "assistant")
          .map((message) => message.id),
      );
      /*
       * A wait OpenBot holds beside the Bot's is the server's to carry on, decided on its own card.
       * The agent refuses a run that leaves any wait it holds unaddressed, so with both replayed
       * Allow sent nothing at all. Let go of here as before any message; see the module.
       */
      releaseServerOwnedInterrupts(target);
      let started = false;
      const watching = target.subscribe({
        onRunInitialized: () => {
          started = true;
        },
      });
      awaitingReply.current = true;
      setRunsInFlight((count) => count + 1);
      try {
        await whileObserved(target, () =>
          // The versions it answers ride beside the answers, so the server takes them for those only.
          startRun(
            copilotkit,
            { agent: target, resume, forwardedProps },
            askedIn,
          ),
        );
      } finally {
        watching.unsubscribe();
        awaitingReply.current = false;
        setRunsInFlight((count) => count - 1);
      }
      if (lockRefused.current) {
        lockRefused.current = false;
        throw new Error(FAILURE_WORDS.answerWhileBusy.words);
      }
      if (!started && turnFailure.current === null)
        throw new Error(ANSWER_NOT_SENT);
    });
  };

  useEffect(() => {
    /*
     * `laterRun` is a RUN_ERROR from a run of a turn still going here after its first run has
     * finished. A turn that touches the browser is several runs, and `awaitingReply` comes down when
     * the first one ends on its browser step, so a Bot that failed in the run after it (out of time
     * nine steps into a form) ended the turn with its steps on screen and nothing said. Only a
     * RUN_ERROR counts there: the Bot said it failed, where a Stop ends a run as finished, cancelled.
     */
    // The run this page last heard start, live: a run newer than it carried a turn cut off in it on.
    let lastStarted: string | null = null;
    // Whether the run this page last started began (RUN_STARTED heard): see `onRunFailed`.
    let begun = false;
    // Whether that run did something before it ended (`didSomething`), so may have started on the work.
    let did = false;
    const fail = (
      message: string,
      laterRun = false,
      /**
       * A truer sentence that is still being asked for; nothing is drawn until it answers. It may be
       * the server's refusal kept whole, when it is OpenBot holding off, to be drawn calmly.
       */
      truer?: Promise<Failure>,
      /** The server refused the run for the person; see `turnRefused`. */
      refused = false,
      /** The code the RUN_ERROR that ended it carried, kept with the sentence (`RunFailure`). */
      code?: string,
      /** When the turn goes on by itself, as that RUN_ERROR said (`TurnEnding.resumesAt`). */
      resumesAt?: number,
      /** The Bot's own words under the sentence, for "Details" (`RunFailure.details`). */
      details?: string,
      /** What the server calls the refusal (`RunFailure.refusalKind`). */
      refusalKind?: string,
      /**
       * The run may have started on the work (`RunFailure.mayHaveStarted`): false only where it is
       * known to have done nothing, undefined where that isn't known.
       */
      started?: boolean,
    ) => {
      if (quietReplay.current) return;
      if (!awaitingReply.current && !(laterRun && turnsRef.current > 0)) return;
      awaitingReply.current = false;
      // Both halves of one fact: the sentence the transcript shows, and the reason `deliver` throws
      // so the draft behind the turn is restored rather than counted as sent. See `turnFailure`.
      turnFailure.current = message;
      turnRefused.current = refused;
      /*
       * A refusal is said under the message it refused, and stays there (`refusals`); every other
       * failure is the last turn's state (`runError`), cleared by the next turn.
       */
      const refusedMessage = refused ? turnMessageId.current : null;
      const whole = agent.messages.find(({ id }) => id === refusedMessage);
      if (whole) keepRefusedMessage(whole);
      // A turn cut off may be one the server still holds: asked before its Continue is shown.
      if (refusedMessage === null) askHeld(lastStarted);
      const say = (sentence: Failure) => {
        if (refusedMessage === null)
          // The same failure said again without its code, details or kind keeps them (`RunFailure`).
          return setRunError((shown) =>
            (shown?.code || shown?.details || shown?.refusalKind) &&
            shown.message === sentence.message &&
            !(sentence as RunFailure).code &&
            !(sentence as RunFailure).details &&
            !(sentence as RunFailure).refusalKind
              ? shown
              : sentence,
          );
        setRefusals((now) =>
          new Map(now).set(refusedMessage, sentence.message),
        );
        // The server kept it: read its record again, so a reload draws what this view does.
        void queryClient.invalidateQueries({
          queryKey: channelKeys.refusedTurns(channel.id),
        });
      };
      if (!truer)
        return say({
          message,
          ...(code ? { code } : {}),
          ...(details ? { details } : {}),
          ...(refusalKind ? { refusalKind } : {}),
          ...(resumesAt !== undefined ? { resumesAt } : {}),
          ...(started !== undefined ? { mayHaveStarted: started } : {}),
        } as TurnEnding);
      void truer.then((sentence) => {
        // The next turn clears the failure; a sentence about the one before it is dropped.
        if (turnFailure.current !== message) return;
        turnFailure.current = sentence.message;
        // What is known of whether it started goes with the truer words; an Error keeps its class.
        say(
          started === undefined || sentence instanceof Error
            ? sentence
            : ({ ...sentence, mayHaveStarted: started } as RunFailure),
        );
      });
    };
    const subscription = agent.subscribe?.({
      // Both surfaces fall back to the same sentence, from the same place, so a person who uses
      // both is not told two different things about the same silence.
      onRunInitialized: () => {
        runErrorSaid.current = false;
        begun = false;
      },
      // A run the replay brought after a failure supersedes it, whatever comes of it.
      onRunStartedEvent: ({ event }) => {
        if (quietReplay.current) replayedFailure.current = null;
        else {
          lastStarted = startedRunId(event) ?? lastStarted;
          begun = true;
          did = false;
        }
      },
      onEvent: ({ event }) => {
        if (!quietReplay.current && didSomething(event)) did = true;
      },
      onRunErrorEvent: ({ event }) => {
        // Brought by the replay that judges a turn this browser stopped hearing: kept, not said.
        if (quietReplay.current) {
          const code = runErrorCode(event);
          replayedFailure.current = {
            message: stoppedReason(event?.message),
            ...(code ? { code } : {}),
            refused: refusedForPerson(event?.message) || refusedRun(event),
          };
        }
        // Seen failing here is read, though the roster never hears of it (mark-read.ts).
        runEndedIn(channel.id);
        runErrorSaid.current = true;
        // Held for a request waiting on the person: nothing ran, nothing is said (`heldRun`).
        const held = heldForRun(event);
        if (held && awaitingReply.current) {
          heldRun.current = held;
          return;
        }
        // Refused because a run was still going: the turn's message waits and goes again (`lockRefused`).
        if (threadBusy(event) && awaitingReply.current) {
          lockRefused.current = true;
          return;
        }
        fail(
          stoppedReason(event?.message),
          true,
          undefined,
          // Or a turn the server keeps as refused: its Bot's engine couldn't take it.
          refusedForPerson(event?.message) || refusedRun(event),
          runErrorCode(event),
          resumesAtOf(event, Date.now()),
          runErrorDetails(event),
          runRefusalKind(event),
          mayHaveStarted(event, did),
        );
      },
      onRunFailed: ({ error }) => {
        // The turn's first run held for a request waiting on the person: said nowhere (`heldRun`).
        const held = heldForRun(error);
        if (held && (awaitingReply.current || heldRun.current !== null)) {
          heldRun.current = held;
          /*
           * An expected outcome, never an error in the console: stopped here, AG-UI's client doesn't
           * log it as "Agent execution failed" (`AgentStateMutation.stopPropagation`, which its
           * `onError` reads though the type leaves it out). `copilotkit.runAgent` settles the same
           * either way, and `deliver` throws `HeldForRequestError` once the run is over.
           */
          return HELD_QUIETLY;
        }
        // The turn's first run refused because a run was still going: said nowhere (`lockRefused`).
        if (
          threadBusy(error) &&
          (awaitingReply.current || lockRefused.current)
        ) {
          lockRefused.current = true;
          return;
        }
        /*
         * Not the Bot failing: the run's stream reached this browser out of shape, in any run of a
         * turn going here. The turn reads it back from the thread once its runs are over (`deliver`).
         * Passed to `fail` it was the AG-UI rule's own words under the turn, and in a run after the
         * turn's first, nothing at all.
         */
        if (
          isBrokenStream(error) &&
          (awaitingReply.current || turnsRef.current > 0)
        ) {
          streamBroke.current = true;
          return;
        }
        /*
         * A LATER RUN OF A TURN STILL GOING HERE, started from this browser with a step's result (a
         * file it saved). Its failure used to be dropped as if it were Stop, so a turn whose backend
         * stopped answering part way ended with nothing said. Said now, unless the person stopped it.
         * See `laterRunFailure`.
         */
        if (!awaitingReply.current && turnsRef.current > 0) {
          /*
           * Nor a turn already refused in its RUN_ERROR's words: Intelligence's client fails the run
           * after one, and said again here it was the refusal a second time, as the turn's last line.
           */
          if (stoppedHere.current || turnRefused.current) return;
          // Nor a run whose RUN_ERROR already said why, code and all (`runErrorSaid`).
          if (runErrorSaid.current) return;
          const said = laterRunFailure(error);
          // A request refused may be OpenBot holding off, which the server is asked about first.
          // Whether the turn's earlier runs did anything isn't this run's to say: not known.
          if (said)
            fail(
              said,
              true,
              requestNotMade(error)
                ? laterRunReason(error, said, runtimeAgentId)
                : undefined,
              refusedForPerson(error),
            );
          return;
        }
        /*
         * A RUN THAT BEGAN AND WAS THEN CUT IN THIS BROWSER (its stream broke part way, on one
         * computer, where the run streams on its own request) is a turn cut off, not a message that
         * wasn't sent: said as a later run's failure is (`laterRunFailure`), never in the fetch's words.
         */
        if (begun) {
          fail(
            laterRunFailure(error) ?? stoppedReason(error),
            false,
            undefined,
            refusedForPerson(error),
            undefined,
            undefined,
            undefined,
            undefined,
            // Cut off after it began: nobody heard what it went on to do.
            true,
          );
          return;
        }
        /*
         * The run request itself was not made. That is the back end out of reach, or the Bot taken
         * away from this person (the runtime answers 404 for a Bot that is not theirs), and the
         * runtime client reports both the same way. `failedRunReason` asks the server which.
         */
        fail(
          stoppedReason(error),
          false,
          requestNotMade(error)
            ? failedRunReason(error, runtimeAgentId)
            : undefined,
          refusedForPerson(error),
          undefined,
          undefined,
          undefined,
          undefined,
          // It never began (no RUN_STARTED): known to have done nothing.
          false,
        );
      },
      onRunFinishedEvent: ({ event }) => {
        // A run the replay brought that finished: its failure, if one came before it, is old news.
        if (quietReplay.current) replayedFailure.current = null;
        // However it finished, seen finishing here is read (mark-read.ts).
        runEndedIn(channel.id);
        /*
         * A run the server stopped to ask the person (an app's call OpenBot asks about) draws its
         * card now, not on the inbox's next poll, as a computer step's does.
         */
        if (
          (event as { outcome?: { type?: unknown } } | undefined)?.outcome
            ?.type === "interrupt" ||
          // And a run that ended on a question to the person, the same way.
          askedSinceLastMessage(agent.messages)
        )
          // What waits on the person; their settings did not move.
          void queryClient.invalidateQueries(approvalsWaiting);
        const wasOurs = awaitingReply.current;
        awaitingReply.current = false;
        /*
         * EVERY RUN OF A TURN STILL GOING HERE, not only its first. A turn that touches the browser
         * is several runs: the first ends on the call the browser answers (a click, a card waiting on
         * the person) and has said nothing yet, and the answer comes in a later run of the same turn.
         * Told only about the first, the roster kept the person's message as the last thing said, and
         * a task's list read their own words as its outcome.
         */
        if (!wasOurs && turnsRef.current === 0) return;

        // Its words, or what it drew when it said nothing: a drawn answer is a reply too.
        const reply = runReply(
          agent.messages,
          assistantMessagesBeforeRun.current,
          authoredComponents(),
        );
        if (!reply || reply.id === reportedReply.current) return;
        reportedReply.current = reply.id;
        reportRef.current(reply.text, runtimeAgentId, reply.messageId);
      },
    });
    return () => subscription?.unsubscribe();
    // A channel is one mount (keyed by its id), so its id never changes under this subscription.
  }, [agent, runtimeAgentId, channel.id, askHeld]);

  /** Stable reference for effects and component callbacks. */
  /*
   * A question the Bot is waiting on in this conversation. While there is one, what the person sends
   * is their answer to it: it goes through the answer path, which closes the question rather than
   * starting a new turn that leaves it open.
   *
   * A question this conversation's own turn asked is answered by its next turn, run HERE like any
   * other: its steps stream as they happen and Stop stops it. It used to be resumed on the server
   * with nothing here attached to it, so the screen said "reading your answer" with no steps and no
   * Stop until the whole turn was over, and then drew every step at once.
   *
   * A question a routine or a goal asked still goes back to the server, which resumes that run's work
   * with its own tools. Then their words are drawn at once under the id the server stores them under,
   * and the Bot's reply arrives as any turn run away from this tab does, through the history read
   * above. So does an answer given while a turn is still going here, which a turn of its own would
   * race.
   */
  const question = useConversationQuestion(channel.id, channel.threadId);
  const acceptsAnswer = (draft: ComposerDraft) =>
    draft.attachments.length === 0 && draft.commandIds.length === 0;
  /*
   * The question a message sent now answers. The inbox above is polled, so a person who answers the
   * moment the Bot asks can be ahead of it: their answer went as a plain message, the question stayed
   * open, and its card and badge came back after the turn it should have closed. So when the
   * transcript shows the Bot asked since the person last spoke, the inbox is read again first.
   */
  const waitingQuestion = async () => {
    if (question || !askedSinceLastMessage(agentRef.current.messages))
      return question;
    const inbox = await queryClient
      .fetchQuery({ ...approvalQueueOptions(), staleTime: 0 })
      .catch(() => undefined);
    return conversationQuestion(inbox, channel.id, channel.threadId);
  };
  const answer = useMutation(answerPersonQuestionMutationOptions(queryClient));
  const [answeredId, setAnsweredId] = useState<string | null>(null);
  const answerTo = async (text: string, asked = question) => {
    if (!asked || stopIfReadOnly()) return;
    const sent = answerMessage(asked, text);
    // Kept under the id the server stores an answer by, so one it took is never offered again.
    keepUnsent(channel.id, text, [], sent.id);
    const idle = turnsRef.current === 0 && !agentRef.current.isRunning;
    const continueHere = await answer
      .mutateAsync({
        id: asked.id,
        response: text,
        inConversation: idle,
      })
      .catch((error: unknown) => {
        noteSentUnder(error, sent.id);
        // Said by the answer's own error, under the box (`answer.error`).
        throw markSaid(error);
      });
    if (continueHere) {
      await say(text, [], sent);
      return;
    }
    // The server has it, and carries its run on itself.
    forgetUnsent(channel.id, sent.id);
    setAnsweredId(sent.id);
    agent.setMessages([...agent.messages, sent]);
  };
  // Until a Bot message lands after the answer, the Bot is reading it.
  const answeredAt = answeredId
    ? agent.messages.findIndex((message) => message.id === answeredId)
    : -1;
  const readingAnswer =
    answeredAt !== -1 &&
    !agent.messages
      .slice(answeredAt + 1)
      .some((message) => message.role === "assistant");
  // Named by the one rule every screen names a Bot by: never the coordinator's own name.
  const botName = listed.from(runtimeAgentId, botProfile?.name ?? channel.name);
  // No record of the Bot yet: the neutral orb, never a colour from its id.
  const botSeed = botProfile?.avatarSeed ?? null;
  const botFinishName = botProfile?.finish;

  const sayRef = useRef(say);
  sayRef.current = say;
  const stopEpoch = useRef(0);

  const call = useVoiceCall({
    channelId: channel.id,
    disabled: !channel.active,
    context: async () =>
      [
        await earlierCallsContext(channel.id),
        voiceContext(agentRef.current.messages).slice(-6000),
      ]
        .filter(Boolean)
        .join("\n\n"),
    anchorMessageId: () => agentRef.current.messages.at(-1)?.id ?? null,
    askAgent: async (request, signal) => {
      const started = stopEpoch.current;
      const answer = await askChannelAgent(request, signal, {
        busy: () => turnsRef.current > 0 || agentRef.current.isRunning,
        send: (text) =>
          sayRef.current(text).catch((error: unknown) => {
            // Said in the call, which asks again itself: never the person's typed words to put back.
            const sentAs = sentUnderOf(error);
            if (sentAs) forgetUnsent(channel.id, sentAs);
            throw error;
          }),
      });
      if (started !== stopEpoch.current)
        throw new Error("The user stopped this task before it completed.");
      return answer;
    },
  });
  /** Whether the turn waits on the person here (`waitsHere`), as of the last draw, for `stopTask`. */
  const waitsHereRef = useRef(false);
  /** The person stopped the turn while it waited on them, until what waited is read as closed. */
  const [stoppedWaiting, setStoppedWaiting] = useState(false);
  const stopTask = (stop?: { forNext?: boolean }) => {
    awaitingReply.current = false;
    stoppedHere.current = true;
    stopEpoch.current++;
    /*
     * Said under the turn once it is over: the person stopped it (`stoppedTurn`). Not Send now's
     * stop, which makes way for the queued message: the turn goes on in it.
     */
    /*
     * The turn the person sees, read from the transcript on screen as `stoppedTurn` reads it. FOUND
     * ON THE REAL STACK IN CHROMIUM (NX-23): after a reload, Stop was up while the join had not yet
     * answered and the stored history stood in for the agent's messages, which were empty. Read from
     * the agent, the stop named no turn and was never said (the page's trace showed the ask on screen
     * and none in the agent when Stop was pressed).
     */
    if (!stop?.forNext) {
      const stoppedAsk =
        lastAsk(shown.messages) ?? lastAsk(agentRef.current.messages);
      setStoppedByPerson(stoppedAsk);
      // Neither has a message yet: the turn is named once the history is in.
      setStoppedUnread(stoppedAsk === null);
    }
    // The stopped run may hold the conversation on the server for a moment yet (`askFreeFirst`).
    askFreeFirst.current = true;
    copilotkit.stopAgent({ agent });
    /*
     * A TURN THE SERVER IS CARRYING ON IS STOPPED WHEREVER IT IS. Between one run and the next no run
     * is going, so the Stop above reaches nothing, and the turn would go on with the person having
     * pressed Stop. The server's stop for the thread takes it off its queue, and reaches a run going
     * too. The conversation stops reading as working at once; a Stop the server refused says so.
     */
    const carried = work?.find(
      (entry) => isTurnWork(entry) && entry.key !== stoppedCarried,
    );
    const routed =
      (agent as { runtimeAgentId?: string }).runtimeAgentId ?? agent.agentId;
    if (!routed || !agent.threadId) return;
    /*
     * AND A RUN GOING HERE IS STOPPED ON THE SERVER'S ROUTE TOO, not only on the socket. The server
     * takes a person's turn to carry the moment its run answers a step itself, and a Stop that reached
     * only the run let the server carry the turn on in a run of its own. FOUND ON OPENBOT CLOUD,
     * 2026-12-05: the Bot went on to answer the message the person had just stopped, and that run
     * held the conversation while their next message was refused. The route takes the turn off the
     * server's queue. Nothing is said when it answers badly here: the run itself was stopped above.
     *
     * Only where the Stop above went over the socket: through the backend's event store, CopilotKit's
     * agent hands its runs to an Intelligence agent of its own (`delegate`, `@copilotkit/core` 1.88)
     * and stops it with `stop_run` alone. Over the plain event stream its Stop is this route already.
     */
    /*
     * A TURN WAITING ON THE PERSON is stopped on the server too: no run is going for the Stop above to
     * reach, and the server's Stop ends what it waits on as stopped, and withdraws the Bot's request
     * at its browser, so a hand back or an answer later never carries it on. A Stop it refused says so.
     */
    if (!carried && waitsHereRef.current) {
      // Stop goes at once; what waited is read again once the server has closed it.
      setStoppedWaiting(true);
      stopCarriedTurn(routed, agent.threadId).then(
        () => readRequestsAgain(queries),
        () => {
          setStoppedWaiting(false);
          setRunError({ message: STOP_FAILED });
        },
      );
      return;
    }
    if (!carried) {
      if ((agent as { delegate?: unknown }).delegate)
        void stopCarriedTurn(routed, agent.threadId).catch(() => undefined);
      return;
    }
    setStoppedCarried(carried.key);
    // The runtime's refusal is written for a program ("Thread access denied"): a person reads theirs.
    stopCarriedTurn(routed, agent.threadId).catch(() => {
      setStoppedCarried((stopped) =>
        stopped === carried.key ? null : stopped,
      );
      setRunError({ message: STOP_FAILED });
    });
  };
  /**
   * STOP FOR A TURN THAT GOES ON BY ITSELF AT A USAGE LIMIT'S RESET. No run is going while it waits,
   * so it is the server's stop for the thread that takes the turn off its queue, as Stop does for a
   * turn carried between two runs above. The notice says the turn was stopped at once; a Stop the
   * server refused says so, and the turn still goes on.
   */
  const stopResume = (resumesAt: number) => {
    const routed =
      (agent as { runtimeAgentId?: string }).runtimeAgentId ?? agent.agentId;
    if (!routed || !agent.threadId) return;
    setStoppedResume(resumesAt);
    stopCarriedTurn(routed, agent.threadId).catch(() => {
      setStoppedResume((stopped) => (stopped === resumesAt ? null : stopped));
      setRunError({ message: STOP_FAILED });
    });
  };

  /** `holdsForRequest` and the dock's `messageSent`, as of the last draw, for a card's button. */
  const holdsForRequestRef = useRef<(draft: ComposerDraft) => HeldFor | null>(
    () => null,
  );
  const messageSentRef = useRef<(heldFor?: string) => void>(() => undefined);
  /**
   * Component buttons speak as user turns without forcing every transcript card to re-render.
   *
   * The rejection is caught HERE rather than left to the void: `say` throws on a failed turn (see
   * `turnFailure`), and a voided promise with nothing on the end of it is an unhandled rejection. It
   * is said, never dropped (`sayUnsaid`): the words came from a button inside a rendered card, not
   * from a box, so they go in the conversation's box, and Try again sends them from there.
   *
   * PRESSED WHILE THE BOT STILL HAS THE TURN HERE, it waits as queued (`queueBehindTurn`), as a
   * message typed then does, and goes once the turn is over: nothing failed. Only while this screen
   * has the turn going (its agent running, a turn in flight or going away, or one the server carries
   * on); a refusal for a turn elsewhere is said as any failed send is.
   */
  const askFromComponent = useCallback(
    (text: string) => {
      // A button a Bot drew: Bots can't run until a card is added, and the dialog says why.
      if (stopIfNeedsCard()) return;
      /*
       * A button's "Yes" while a request waits here is held as typed words are (`holdsForRequest`):
       * the request comes forward, and nothing is sent or queued. Its words were never the person's
       * to keep, so nothing goes in the box.
       */
      const draft = {
        agentId: null,
        attachments: [],
        commandIds: [],
        isEmpty: false,
        text,
      };
      if (holdsForRequestRef.current(draft)) return;
      void sayRef.current(text).catch((error: unknown) => {
        // Held by the server, for a request this page hadn't read yet: the same, said nowhere.
        if (error instanceof HeldForRequestError) {
          messageSentRef.current(error.held.requestId);
          const sentAs = sentUnderOf(error);
          if (sentAs) forgetUnsent(channel.id, sentAs);
          return;
        }
        const turnHere =
          turnsRef.current > 0 ||
          (agentRef.current.isRunning && !replayingRef.current) ||
          turnsGoingAway(channel.id) > 0 ||
          carriedByServerRef.current;
        if (error instanceof StillWorkingError && turnHere) {
          queueBehindTurn(conversationQueueKey(channel.id), text);
          queueTookBack(conversationQueueKey(channel.id), channel.id, error);
          return;
        }
        sayUnsaidRef.current(error, { noBox: { text } });
      });
    },
    [channel.id],
  );

  /**
   * The Bot carried on by the server once the apps its cards asked for are ready, with nothing said
   * in the person's name (`Resume`, copilot/carry-on-group.ts). The run is the server's, so this
   * conversation follows it as it follows any turn the server carries (`carriedByServer`).
   */
  const resumeFromCards = useCallback(
    async (apps: string[], toolCallIds: string[]) => {
      // As a button a Bot drew: Bots can't run until a card is added, and the dialog says why.
      if (stopIfNeedsCard()) return true;
      return carryOnInConversation(queries, {
        channelId: channel.id,
        botId: runtimeAgentId,
        apps,
        toolCallIds,
      });
    },
    [queries, channel.id, runtimeAgentId],
  );

  /**
   * Send the create-channel seed once. No waiting of its own: `say` owns that for every turn, and a
   * second copy of the ordering here was the one that could disagree with it.
   */
  useEffect(() => {
    const pending = seedRef.current;
    if (!pending) return;
    seedRef.current = null;

    // Caught for the reason `askFromComponent` above records, and said, never dropped: the seed was
    // typed on a screen that has already navigated away, so its words go in this conversation's box,
    // for Try again. A `/` skill is still at the start of its words, where the server finds it.
    void sayRef
      .current(
        pending.text,
        pending.attachments,
        pending.started ? pending.seed : undefined,
        pending.firstTaskRun,
      )
      .catch((error: unknown) =>
        sayUnsaidRef.current(error, {
          noBox: { text: pending.text, attachments: pending.attachments },
        }),
      );

    // Keep `seed` in state; transcriptMessages gives it up once the agent holds a user turn.
  }, []);

  /*
   * The turns the server refused, put back where they were sent (`withRefusedTurns`): the server's
   * record of them, read with the conversation, and this mount's own (`refusals`) over it, so a
   * refusal seen live and its record are one message and one notice. Nothing of a refused turn is
   * in the thread, so without the record a reload lost the message and the notice both.
   */
  const storedRefusals = useQuery({
    ...refusedTurnsQueryOptions(channel.id),
    // A routine that keeps being refused is news the first time only, so the ones after it are read
    // when the page is seen again or reconnects, as what was said is (`catch-up.ts`).
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
  }).data;
  /** Where each one drawn last was seen, so it stays there as more is said (`withRefusedTurns`). */
  const [refusalsSeen] = useState(() => new Map<string, string>());
  /*
   * THE STORED COPY IS FOR READING ONLY. While it is drawn the join is still replaying onto an agent
   * it emptied, or the history that replaces it is still being read, and anything that changed the
   * agent then would be changed again: a message set on it has its replayed text appended twice. So
   * until the history is on the agent, or a turn still going takes the screen (`onAnswering`), what
   * the transcript draws is drawn as it is outside a conversation, with nothing in it that adds a
   * turn; the question waiting on the person can't be answered yet; and a hand-back is not checked
   * against a half-replayed thread. The composer waits on its own: the replay holds the agent
   * running, so what is typed meanwhile is queued, and a turn waits for the join gate.
   */
  const earlyShown = earlyHistory !== null;
  /*
   * What the screen showed, while a join draws the thread again from its replay onto an agent it
   * emptied: drawn as it went, the conversation went blank mid-run (`redrawn-thread.ts`).
   */
  const redrawHeld = useRedrawHeld(agent);
  /*
   * Every render, as the transcript's messages always were: the agent's list changes in place. The
   * stored history while the join replays it, which empties the agent (see `earlyHistory`), and
   * before even that read is in, what was kept from the last time this conversation was open.
   */
  const liveMessages = withSettled(
    channel.threadId,
    agent.messages,
  ) as Message[];
  const shown = shownTranscript({
    // With the older steps settled off the agent in front (`live-window.ts`).
    live: earlyShown
      ? earlyHistory
      : redrawHeld
        ? overHeld(redrawHeld, liveMessages)
        : liveMessages,
    kept: declared ? (kept?.messages ?? null) : null,
    loading: historyLoading,
  });
  /**
   * A copy is on screen, not the agent's messages: the stored history the join is replaying, or what
   * was kept from last time. Either is drawn as described above, with nothing in it that adds a turn.
   */
  const copyShown = earlyShown || shown.fromKept;
  /*
   * THE NEW DESIGN'S DECISION DOCK, where the server serves requests: everything the Bot waits on the
   * person for, answered there by its id and nowhere else. Then a message sent here is always a
   * message: "yes" typed in the box never answers a question or allows an action.
   */
  // A main chat lists its subthreads' requests too, and offers Take over beside a Bot-driven one's.
  const dockTakeOver = useDockTakeOver(channel);
  // Stop beside a request stops the work it belongs to, at any stage (lib/requests/mutations.ts).
  const stopWork = useMutation({
    ...stopRequestWorkMutationOptions(queries),
    onError: (error) =>
      toast.add({
        type: failureToastType(error),
        description: failureWords(error),
      }),
  });
  // Every held message reaches the dock through here, and the box says why (`useHeldHint`).
  const requestDock = useHeldHint(
    useRequestDock({
      ...dockTakeOver,
      conversationId: channel.id,
      botId: runtimeAgentId,
      botName,
      seedOf: (id) =>
        agentProfiles?.find((profile) => profile.id === id)?.avatarSeed ||
        undefined,
      savedFinishOf: (id) =>
        agentProfiles?.find((profile) => profile.id === id)?.finish,
      /*
       * Not held back while the stored copy stands in for the history: what the Bot waits on is read
       * from the requests the server lists, not from the thread. Held back, the dock was missing for
       * the second a conversation opened by a send from Home took to join its thread.
       */
      active: channel.active,
      /*
       * A reply to an approval is a message to the conversation, which decides nothing. Written to one
       * task's request, it says which task it is aimed at (`REPLY_TO_PROP`), for that message only.
       */
      onReplyMessage: async (request, text) => {
        await runModel.beforeSend();
        await say(
          text,
          [],
          undefined,
          undefined,
          request.job?.taskId ?? undefined,
        );
      },
      /*
       * The request's own work, by its job: never this conversation's turn, which while the work waits
       * on the person is not running, so a Stop that stopped the turn did nothing. Work with no job of
       * its own (a turn's own request) is this conversation's turn, stopped as the message box does.
       */
      onStop: (request) => {
        const taskId = request.job?.taskId;
        if (taskId) stopWork.mutate(taskId);
        else stopTask();
      },
    }),
    channel.id,
  );
  const dockReply = requestDock.reply;
  // Redirect on a work item: the box tells that work more, once (lib/tasks/redirect.ts).
  const redirecting = useRedirectScope();
  const redirectTo = redirecting.target;
  // What the transcript reads of the dock: a waiting question draws there only (`drawn-once.ts`).
  const workDock = useWorkDockValue({
    ...requestDock,
    redirect: channel.active ? redirecting.start : undefined,
  });
  const cardsElsewhere = useContext(PendingCardsElsewhere);
  /*
   * OpenBot's own questions and approvals are server records, so the dock lists every one while it is
   * on: by the one rule (`answerSurface`), it alone answers them, and the transcript's question notice
   * and approval cards draw no answers of their own.
   */
  const ownRequestsInDock =
    answerSurface({ closed: false, dockInCharge: requestDock.on }) === "dock";
  const inlineQuestion =
    !ownRequestsInDock && question && questionUsesComposer(question);
  const questionNotice =
    question && channel.active && !ownRequestsInDock ? (
      <QuestionNotice
        key={question.id}
        avatarSeed={botSeed}
        finish={botFinishName}
        botName={botName}
        disabled={copyShown}
        onAnswered={answerTo}
        question={question}
      />
    ) : undefined;
  // A turn going, as `pending` below counts one: what is on screen is not kept on leaving.
  workingRef.current =
    agent.isRunning ||
    turnsInFlight > 0 ||
    turnsAway > 0 ||
    carryingOn ||
    carriedByServer;
  const refused = withRefusedTurns(
    // A step the server could not carry on from is drawn with the answer it got (`withLeftAnswers`).
    transcriptMessages(
      withLeftAnswers(
        // Only while the conversation reads as working: a step is never left turning at rest.
        carryingOn || carriedByServer
          ? withoutStandIns(shown.messages, new Set(carriedCalls))
          : shown.messages,
        leftCalls,
      ),
      seed,
    ),
    storedRefusals ?? [],
    sentAgain,
    {
      // A copy on screen may be only the newest page of it, before the read that says so is in.
      olderToLoad: copyShown || olderThan !== undefined,
      ...(copyShown || historyLoading ? {} : { lastSeen: refusalsSeen }),
    },
  );
  for (const [messageId, sentence] of refusals)
    refused.refusals.set(messageId, sentence);
  /*
   * The message just sent, at the end, until the agent has it (`say`). Not while the first message's
   * seed stands in for it: that is the same message, already drawn.
   */
  const transcript =
    outgoing !== null &&
    !refused.messages.some((message) => message.id === outgoing.id) &&
    !(seed !== null && refused.messages.some((m) => m.id === seed.id))
      ? [...refused.messages, outgoing]
      : refused.messages;
  /*
   * The notice under the last turn, put down by the person, stays down for that turn: through a
   * refresh, and through a reload whose replay says again how the run ended. See
   * `useStoppedTurnDismissal`.
   */
  const stoppedDismissal = useStoppedTurnDismissal(
    channel.id,
    lastAsk(shown.messages),
  );
  /*
   * Why the last turn stopped: what ended a run of it, or, with nothing going and nothing said since,
   * the server having given up carrying it on after a decision (`leftCalls`).
   */
  /*
   * NOT A TURN CUT OFF HERE WHILE THE SERVER CARRIES IT ON. Found on OpenBot Cloud: the server
   * running a turn went away, this page said "The Bot stopped before it finished because OpenBot's
   * backend stopped answering", and another server took the turn up. The notice stayed over the
   * working conversation, and its Continue, sent while the server had the turn, did nothing. So
   * while the server works the conversation reads as working, with no Continue, and the notice comes
   * back only if the turn ends without finishing (`lastCarriedRun`). Any other notice stays: a Stop
   * the server refused is about this moment. Nor while this page is still asking whether the server
   * holds the turn just cut off (`askingHeld`).
   */
  const cutOffWhileCarried =
    runError !== null &&
    (carriedByServer || askingHeld) &&
    carriesOn(runError.message);
  /*
   * EVERY WAY A TURN ENDS IS SAID ONCE, FROM ONE RECORD. The last run this conversation's agent heard
   * end (`heardRuns`: its own runs, a join on opening or coming back, a run the server carried the
   * turn on in) says how the turn ended once the conversation is at rest, when nothing above has
   * said it. FOUND ON STAGING IN THE CHATGPT PARITY RUN, 2026-12-12: a run ChatGPT refused ended in
   * a RUN_ERROR the page heard, and the screen said nothing (DB52, on coming back to the
   * conversation), or said the Bot was interrupted (DB51, a run the server carried on after an
   * approval), because each path that follows a run decided for itself whether to say how it ended,
   * and those two dropped it as not a turn of this page's.
   */
  /*
   * Read as the screen draws, never subscribed to: a run ends with the agent no longer running,
   * which draws the screen again, so the record is read once each run is over. Subscribed, every
   * run's start and end in a long thread's replay drew the whole conversation again, and the
   * renderer's memory went from 1.7 to 2.2 GiB opening one (long-turn-reopen.test.tsx).
   */
  const story = heardRuns(agent);
  const atRest =
    !workingRef.current &&
    !agent.isRunning &&
    !replaying &&
    !copyShown &&
    !historyLoading;
  /*
   * KEPT AT REST, NOT ONLY ON LEAVING: once its history is in, and again each time a turn is over, so
   * a reload or OpenBot Desktop started again opens it at once too (kept-transcripts.ts, "ON THIS
   * DEVICE"). Never while an answer streams in, which is not at rest, and written to the device only
   * when it differs from the copy there, so a conversation sitting open writes nothing.
   */
  const keptAtRest = atRest && historyInRef.current;
  // A turn over draws the agent's messages alone, whatever a redraw still held (`redrawn-thread.ts`).
  useEffect(() => {
    if (atRest) endRedraw(agent);
  }, [atRest, agent]);
  useEffect(() => {
    if (!keptAtRest) return;
    keepTranscript(
      channel.threadId,
      [...withSettled(channel.threadId, agent.messages)],
      {
        openedIn: openedInRef.current ?? transcriptEra(),
        channelId: channel.id,
        unreadable: unreadableRef.current,
        ...(olderThanRef.current !== undefined
          ? { olderThan: olderThanRef.current }
          : {}),
      },
    );
  }, [keptAtRest, agent.messages, channel.threadId, channel.id]);
  const ask = lastAsk(shown.messages);
  // A Stop pressed before the messages were in is the last turn's, now that they are.
  useEffect(() => {
    if (!stoppedUnread || !atRest || ask === null) return;
    setStoppedByPerson(ask);
    setStoppedUnread(false);
  }, [stoppedUnread, atRest, ask]);
  /*
   * Only about the turn on screen: the run that ended answered the person's last message, and nothing
   * came of the turn after it. FOUND IN WEBKIT CI: a turn whose server died and that another server
   * had carried to its answer, read back from the stored thread, still said the dead run's ending
   * under the answer, with Continue. A turn the server carried on past a run is not ended by it.
   */
  const heard =
    atRest &&
    story !== undefined &&
    story.endedAfter() === ask &&
    story.endedOn() === (shown.messages.at(-1)?.id ?? null)
      ? story.ending()
      : null;
  /*
   * A TURN THE SERVER GAVE UP CARRYING ON AFTER A DECISION IS SAID IN THE SERVER'S WORDS, under the
   * turn, and once: what came of the step and why the turn went no further (`left.message`). It was
   * said under the step and again under the turn as "The Bot was interrupted", which was neither
   * true nor the reason the server had (DB51: ChatGPT had refused the run that carried it on).
   */
  const left = workingRef.current
    ? null
    : leftStoppedOn(shown.messages, leftCalls);
  /*
   * A failure said by a path that knows only its sentence takes its kind from the record of the run
   * that ended in it: a refusal is said as the model declining, whichever path said it. So does the
   * server's sentence for a turn it gave up, from the run that carried the turn on.
   */
  const lastHeard = story?.ending() ?? null;
  /*
   * THE PERSON PRESSED STOP: THE TURN ENDED STOPPED, whatever was heard of its run afterwards. Found
   * in the ChatGPT parity run on staging (NX-23): Stop on a run the page was following ended with
   * "The Bot stopped before it finished" and Continue, as if it had been cut off. A cut-off said after
   * the person's Stop is said as the stop it was. A Stop the server refused (`STOP_FAILED`) is still
   * said as that.
   */
  const personStopped = atRest && ask !== null && stoppedByPerson === ask;
  const stoppedAsSuch: TurnEnding = {
    message: TURN_STOPPED,
    ending: "stopped",
  };
  /*
   * Its kind as the server says it (`left.kind`). FOUND ON THE REAL STACK IN CHROMIUM: read only from
   * the run that carried the turn on, a refusal this page never heard was said as a failure. From a
   * server that doesn't say, still from that run.
   */
  const leftEnding: TurnEnding | null = left
    ? {
        message: left.message,
        ending:
          left.kind !== undefined
            ? leftEndingKind(left.kind)
            : lastHeard?.ending === "declined"
              ? "declined"
              : "failed",
      }
    : null;
  const said: TurnEnding | null =
    runError !== null && personStopped && CUT_OFF.has(runError.message)
      ? stoppedAsSuch
      : runError !== null &&
          // Not OpenBot holding off, which is drawn from the error itself (`isHeld`).
          !(runError instanceof Error) &&
          (runError as TurnEnding).ending === undefined &&
          lastHeard !== null &&
          lastHeard.message === runError.message
        ? {
            ...runError,
            ending: lastHeard.ending,
            // And when the turn goes on by itself, where its run said so (`TurnEnding.resumesAt`).
            ...(lastHeard.resumesAt !== undefined
              ? { resumesAt: lastHeard.resumesAt }
              : {}),
            // And whether it may have started, where its run's record says so: either saying it did wins.
            ...(lastHeard.mayHaveStarted !== undefined &&
            runError.mayHaveStarted !== true
              ? { mayHaveStarted: lastHeard.mayHaveStarted }
              : {}),
          }
        : runError;
  const stoppedTurn: TurnEnding | null =
    /*
     * The server's sentence first: it says what came of the step and why the turn went no further,
     * where the run that carried it on says only the second half. Found after a reload, which says
     * that run's RUN_ERROR again: both were drawn. Not over OpenBot holding off, which is about now.
     */
    (runError instanceof Error ? null : leftEnding) ??
    (cutOffWhileCarried ? null : said) ??
    leftEnding ??
    (heard !== null &&
    runError === null &&
    // Not a run refused because one was still going: its message waits to go again.
    heard.message !== THREAD_BUSY &&
    // Nor a refusal already said under its own message.
    ![...refused.refusals.values()].includes(heard.message)
      ? heard
      : null) ??
    (personStopped ? stoppedAsSuch : null);
  /*
   * STOP AND A NOTICE THAT THE TURN ENDED ARE NEVER DRAWN TOGETHER: one of them is not true. SEEN IN
   * REAL USE, 12 DEC 2026, while a run's events stalled: "The Bot stopped before it finished" with
   * Stop still up. A notice that the turn ended is said only on the run's own end or the server's
   * word that it is over, so Stop goes while it is up; and with no turn of this page's going, the
   * agent's own flag is a stream this page let go of, so the conversation is not working either and
   * what is queued goes. Not a notice about now: a Stop the server refused, or OpenBot holding off
   * (`isHeld`).
   */
  const endsTurn =
    stoppedTurn !== null &&
    stoppedTurn.message !== STOP_FAILED &&
    !(runError instanceof Error && stoppedTurn === runError);
  const followsTurn =
    turnsInFlight > 0 || runsInFlight > 0 || turnsAway > 0 || carriedByServer;
  const agentWorking =
    agent.isRunning && !replaying && !(endsTurn && !followsTurn);
  /*
   * What draws Stop (`stoppable` below): never beside a notice that the turn ended, which was said on
   * the run's own end or the server's word. A notice that gives way to a run going is taken down
   * where that run is found: the server carrying the turn on (`cutOffWhileCarried`), a join that
   * follows a run on opening (`saidStopped`), a new turn.
   */
  /*
   * AND WHILE THE TURN WAITS ON THE PERSON, with no run going: a question or an approval it asked
   * here, as the server lists them, or the Bot's browser holding one of its steps for them (a request
   * for help, or the computer in their hands). FOUND ON 1.5: only Hand back was offered then, and
   * Stop reached no run. Claude Code's Esc interrupts at any prompt, and ChatGPT's agent can be
   * stopped at any point, a take over included. The server's Stop ends the wait as stopped and
   * withdraws what the Bot asked (`stopTask`).
   */
  const botWaitsHere = useComputerStepHere(
    channel.originConversationId ? botItSitsUnder(channel) : runtimeAgentId,
    transcript,
  );
  const waitsHere =
    requestDock.requests.some(
      (request) => request.conversationId === channel.id,
    ) || botWaitsHere;
  waitsHereRef.current = waitsHere;
  // Read as closed: a later wait offers Stop again.
  useEffect(() => {
    if (!waitsHere) setStoppedWaiting(false);
  }, [waitsHere]);
  const stopShown =
    !endsTurn &&
    (agentWorking ||
      runsInFlight > 0 ||
      carriedByServer ||
      (waitsHere && !stoppedWaiting));
  /*
   * A Bot the person can no longer use is said once, by the notice over the box that names it and who
   * to ask (`unavailableBot`). The turn it refused says nothing of its own under the messages then:
   * two notices said the same thing. A server that doesn't name the Bot leaves the turn's own line as
   * the only word, so the person is never told nothing.
   *
   * A TURN THAT GOES ON BY ITSELF AT A USAGE LIMIT'S RESET, STOPPED BY THE PERSON, ENDED STOPPED. Its
   * notice said when it goes on, with Stop (`onStopResume`); once pressed, the turn is over.
   */
  const lostBot = channel.unavailableBot !== undefined;
  const shownEnding = lostBot
    ? null
    : stoppedTurn?.resumesAt !== undefined &&
        stoppedTurn.resumesAt === stoppedResume
      ? stoppedAsSuch
      : stoppedTurn;
  const shownRefusals = lostBot ? NO_REFUSALS : refused.refusals;
  const next = askAgain({
    messages: transcript,
    refusals: shownRefusals,
    refusedTurns: storedRefusals ?? [],
    ended: shownEnding !== null,
    carryOn: CARRY_ON,
    kept: refusedMessageKept,
  });
  const refusedWhole = next?.message;
  /** What one press on the stopped connection's card sends, once it works again. */
  const again =
    next && refusedWhole
      ? {
          ...next,
          resend: {
            attachments: attachmentsOf(refusedWhole),
            send: () => sendAgain(refusedWhole),
          },
        }
      : next;
  /*
   * THE TURN THE NOTICE'S TRY AGAIN RUNS AGAIN (`tryTurnAgain`): one the server began and that failed
   * before it did anything, so the person's message is the last thing in the conversation. Read off
   * the screen, so it is offered after a reload as well. Not a turn whose words are back in the box
   * (`unsentTurn`, which Try again sends from there), one the person stopped, one cut off or left
   * after a decision (Continue), one that goes on by itself at a usage limit's reset, one refused for
   * the person (said under its message, and refused again if sent again), one whose failure says
   * sending again can't go until somebody changes something (`sendsAgain`), nor OpenBot holding off.
   * A turn that did something has the Bot's work after the message, and is never run again. Nor one
   * just turned away as sent already (`NOT_SENT_AGAIN`), and only a message the person typed here
   * (`typedHere`): a Slack or Teams participant's, or a routine's, is never sent again as theirs.
   *
   * NOR ONE THAT MAY HAVE STARTED ON THE WORK (`mayHaveStarted`): it did something that puts nothing
   * on screen (a step, reasoning, state, an event of its own), or its way to the Bot was cut off, or
   * its reason can't tell. OpenBot's server turns such a message away when sent again, so a task is
   * never run twice from the start. Its notice says to check instead (`MAY_HAVE_STARTED`), never a
   * Try again that would be turned away.
   */
  const lastShown = transcript.at(-1);
  /*
   * A turn that failed where sending again would otherwise be offered (`invitesSendingAgain`, the
   * rule every surface says a failed turn by), and, known only here: no turn of this page's going,
   * no words back in the box, not one the person stopped, nor one left after a decision (Continue).
   */
  const failedToSendAgain =
    shownEnding !== null &&
    turnsInFlight === 0 &&
    unsentTurn === null &&
    shownEnding !== stoppedAsSuch &&
    shownEnding !== leftEnding &&
    invitesSendingAgain(shownEnding);
  const failedBeforeWork =
    failedToSendAgain &&
    lastShown !== undefined &&
    typedHere(lastShown) &&
    lastShown.id === ask &&
    !shownRefusals.has(lastShown.id)
      ? lastShown
      : null;
  /*
   * ONLY A RUN KNOWN TO HAVE DONE NOTHING MAY BE SENT AGAIN: its events were heard from its start,
   * and none of them was work (`mayHaveStarted` false). One not known either way is said as one
   * that may have started. SEEN IN REAL USE, IN WEBKIT: after a reload whose join failed, the
   * failure came from the server's record alone, with no events to read, and a turn that had run a
   * step said "start a new conversation" with no word to check first.
   */
  const failedTurn =
    failedBeforeWork !== null &&
    shownEnding !== null &&
    knownToHaveDoneNothing(shownEnding)
      ? failedBeforeWork
      : null;
  /*
   * A FAILED TURN THAT MAY HAVE STARTED ON THE WORK SAYS TO CHECK, WHEREVER ITS WORK IS ON SCREEN
   * (`failedTurnWords` below). Decided by the run's own events (`mayHaveStarted`: a step, a tool
   * call, reasoning, any output after it began, heard live or in its replay after a reload), never by
   * what is last on screen, and by default where they weren't heard. SEEN IN REAL USE: a stock AG-UI
   * Bot ran a step ("Look up order") and then failed; the step sat after the message, so the notice
   * kept the server's "Send your message again to try again." and never said to check, live and after
   * a reload. Sent again, a task that had started would run twice.
   */
  /*
   * Said under the turn, so not under its step as well: the step's own line gives way while the
   * turn's notice is up (`LeftSaidUnderTurn`).
   */
  const leftSaidUnderTurn =
    left !== null && shownEnding === leftEnding && !stoppedDismissal.dismissed
      ? left.toolCallId
      : null;
  // The screen's canvas, when it has one: the Bot's analysis drawn beside the conversation.
  const canvas = useContext(CanvasContext);
  // A subthread's work waiting on the person at its Bot's computer (`useComputerStepHere`).
  const computerStepHere = useComputerStepHere(
    channel.originConversationId ? botItSitsUnder(channel) : undefined,
    transcript,
  );
  /*
   * A Bot's main chat or one of its subthreads, in the redesign: what it leaves out, its unread line,
   * the stack above the box and, in a subthread its Bot drives, the bar in place of the box. Nothing
   * anywhere else (`useMainChatView`).
   */
  const mainChat = useMainChatView({
    channel,
    agent,
    messages: transcript,
    bots: scopeBots(agentProfiles),
    // What waits, from the requests the server lists for this conversation where it serves them.
    waiting: requestDock.on
      ? waitingFrom(requestDock.requests)
      : question
        ? { kind: "question" }
        : { kind: "none" },
    // Review brings the waiting request forward in the dock, where it is decided.
    ...(requestDock.on ? { onReview: requestDock.review } : {}),
    // A reply to one request is open: the box is that reply's, even where the Bot drives (R58).
    replying: dockReply !== null,
    // The work waits on the person at its Bot's computer: Hand back leaves that alone, and says so (R60).
    computerStep: computerStepHere,
    inCall: call.active,
  });
  const sendFromMainChat = useMainChatSend();
  /*
   * "YES" WHILE A REQUEST WAITS HERE IS HELD ON THE PAGE, BEFORE IT IS SENT OR QUEUED (R50;
   * lib/requests/held-for.ts): the server's own rule, asked of the requests the dock lists. Found on
   * staging: with an approval waiting, the Bot's run was still going, so "yes" was queued on the page
   * where the server never saw it, and posted once the approval was decided. Held, nothing leaves: the
   * request comes forward, heard again, and the words stay in the box. Not a reply to a request, nor
   * a redirect to one work, nor a message whose tags send it to another conversation: those go where
   * they are aimed, as the server reads them.
   */
  const holdsForRequest = (draft: ComposerDraft): HeldFor | null => {
    if (!requestDock.on || dockReply || redirectTo) return null;
    const scope = mainChat.scope;
    if (scope && scope.action !== "message" && scope.action !== "hand-off")
      return null;
    const held = heldOnThePage(draft, requestDock.requests, channel.id);
    if (held) requestDock.messageSent(held.requestId);
    return held;
  };
  holdsForRequestRef.current = holdsForRequest;
  messageSentRef.current = requestDock.messageSent;
  // The new design's words in the message box, and its @ where a tag brings in another Bot.
  const redesign = useRedesign();
  // Drawn, as the channel route asks it, so the paused line and its old banner never both show.
  const redesignDrawn = useRedesignDrawn();
  const chatPlace = useMainChats() ? chatPlaceOf(channel) : null;
  // Any other conversation of the new design, an older one too, has the @ that brings a Bot in.
  const boxPlace: MessageBoxPlace | null =
    chatPlace === null
      ? redesign
        ? "other"
        : null
      : chatPlace.kind === "main"
        ? "main"
        : "other";
  const noComputers = useNoBotComputers() === true;
  /*
   * What heads the transcript, by the one rule every app keeps (`transcriptHead`): the Bot introduces
   * itself in its main chat and in today's conversations, never in a subthread. A subthread opens on
   * its heading (its subject, with Back to its Bot) and its messages; one the person started with
   * nothing in it yet opens on a new subthread's first view, as its draft did.
   */
  const head = mainChat.head ?? "bot-intro";
  /*
   * A finding's subthread whose turn never named the finding (it never started, or failed first):
   * headed by the finding all the same, from its task's own link to it, never by a new subthread's
   * starter (`FindingHead`). Seen in real use.
   */
  const finding = useFindingHead(
    channel.id,
    transcript,
    redesign && chatPlace?.kind === "subthread",
    historyLoading,
  );
  const findingHead = finding.head;
  // One failure, one notice: a finding's Couldn't finish is its only one (`withOneFailureNotice`).
  const { ending: endingDrawn, refusals: refusalsDrawn } = withOneFailureNotice(
    finding,
    shownEnding,
    shownRefusals,
  );
  /*
   * The notice's Try again, and its sentence as it is drawn. Beside Try again, the server's closing
   * "Send your message again" is said by the button already; where the turn may have started,
   * sending again is what the person should not do blindly, so it gives way to the line that says
   * to check.
   */
  const sendsUnsent =
    shownEnding !== null &&
    (shownEnding.message === NOT_SENT ||
      (unsentTurn !== null && sendsAgain(shownEnding)));
  const triesAgain = sendsUnsent
    ? sendUnsentAgain
    : /*
       * A FINDING'S TURN THAT COULDN'T FINISH, where the server put its item back on the lists: Try
       * again is Work on it once more, in this conversation, on the same row, never a new
       * conversation (seen in real use).
       */
      shownEnding !== null && finding.tryAgain
      ? finding.tryAgain
      : failedTurn !== null
        ? () => tryTurnAgain(failedTurn)
        : null;
  const shownStopped: TurnEnding | null =
    endingDrawn === null
      ? null
      : endingSaying(
          endingDrawn,
          failedTurnWords(endingDrawn, {
            triesAgain: triesAgain !== null,
            invites: failedToSendAgain,
          }),
        );
  const introduces =
    findingHead === null && (head === "bot-intro" || head === "bot-first-view");
  // A new subthread's first view opens the Bot's pages in the side panel, where the new design has one.
  const panel = useSidePanelIfAny();
  /*
   * The Bot's starter tasks, over the box in a one-Bot conversation with nothing said yet. In the new
   * design they are in the empty main chat's first view instead (Home's were moved there), and never
   * in a subthread.
   */
  const starters =
    channel.agentIds.length === 1 && introduces ? (
      <StarterSuggestions
        bot={botProfile}
        channelId={channel.id}
        disabled={
          !channel.active ||
          Boolean(channel.unavailableBot) ||
          historyLoading ||
          agent.isRunning ||
          turnsInFlight > 0 ||
          carryingOn ||
          carriedByServer ||
          Boolean(question) ||
          call.active ||
          runModel.saving
        }
        onSelect={async (text) => {
          await runModel.beforeSend();
          // A starter has no box of its own: said, and its words go in the conversation's box.
          await sayRef
            .current(text)
            .catch((error: unknown) =>
              sayUnsaidRef.current(error, { noBox: { text } }),
            );
        }}
      />
    ) : undefined;
  /*
   * In the new design, the conversation's head carries Call and the live call's controls
   * (voice-call-slot.ts): the chat publishes its call there, and neither the floating call nor the
   * message box's Call is drawn here.
   */
  const callSlot = useContext(VoiceCallSlot);
  const callInHeader = callSlot !== null;
  const callBot = agentProfiles?.find(
    (profile) => profile.id === runtimeAgentId,
  );
  const callName = listed.from(runtimeAgentId, callBot?.name ?? channel.name);
  const callSeed = callBot?.avatarSeed ?? null;
  const callFinish = callBot?.finish;
  const callTaskRunning = agent.isRunning || runsInFlight > 0;
  usePublishCall(callSlot, call, {
    name: callName,
    seed: callSeed,
    finish: callFinish,
    taskRunning: callTaskRunning,
  });

  return (
    // Activity renderers resolve their agent through this SDK context. It must match useAgent's
    // channel instance so an action continues this thread instead of looking for a default agent.
    <CopilotChatConfigurationProvider
      agentId={localAgentId}
      threadId={channel.threadId}
    >
      <ConversationProvider
        ask={copyShown ? null : askFromComponent}
        resume={resumeFromCards}
        leftSaidUnderTurn={leftSaidUnderTurn}
        workDock={workDock}
        conversationId={channel.id}
      >
        <div className="relative isolate flex min-h-0 min-w-0 flex-1 flex-col">
          {callInHeader ? null : (
            <VoiceCallWidget
              call={call}
              name={callName}
              avatarSeed={callSeed}
              finish={callFinish}
              taskRunning={callTaskRunning}
            />
          )}
          {canvas ? (
            <CanvasHost
              agentId={localAgentId}
              // Opened only by a drawing that answers a send from here: history, a join and a
              // routine's or another person's run open nothing.
              sent={sentNow}
              messages={transcript}
              onOpen={canvas.open}
              threadId={channel.threadId}
            />
          ) : null}
          {/* With the dock in charge, a waiting approval is answered there: its step keeps its line. */}
          <PendingCardsElsewhere.Provider
            value={ownRequestsInDock || cardsElsewhere}
          >
            <ConversationView
              mainChat={channel.main === true}
              // The Bot's colour for the new design's Send, quick replies and caret (lib/finish.ts);
              // a main chat or subthread names its own below.
              finish={
                botSeed === null
                  ? undefined
                  : botFinish(botSeed, botFinishName).finish.name
              }
              {...mainChatProps(mainChat)}
              // Remounted per conversation, so opening one puts the caret in its composer once.
              autoFocus
              threadId={channel.threadId}
              voiceCall={
                call.available
                  ? {
                      active: call.active,
                      supported: call.supported,
                      onStart: call.open,
                      ...(callSlot
                        ? { inHeader: true, onDictating: callSlot.dictating }
                        : {}),
                    }
                  : undefined
              }
              // Every Bot the person can use, in any conversation of the new design (the one rule).
              agents={toAgentOptions(
                agentProfiles,
                mentionableIds({
                  usable: agentProfiles,
                  inIt: channel.agentIds,
                  shows: listed.shows,
                  anyBot: redesign || mainChat.taggable !== undefined,
                  taggable: mainChat.taggable,
                }),
              )}
              channelId={channel.id}
              // What waits as queued goes once the conversation is free (`askFreeFirst`).
              freeToSend={freeToSend}
              // An unsent reply stays with this conversation when somebody looks at another one.
              draftKey={
                redirectTo
                  ? redirectDraftKey(redirectTo.taskId)
                  : (dockReply?.draftKey ?? conversationDraftKey(channel.id))
              }
              composerOpening={composerOpenings}
              attachmentLimits={attachmentLimits}
              starterSuggestions={starters}
              /*
               * A Bot's empty main chat starts with its first view: its orb (where New Bot's orb
               * lands), what it does, and what to do first. Not while the history is still read.
               */
              {...(findingHead ? { firstView: findingHead } : {})}
              {...(findingHead === null &&
              head === "subthread-first-view" &&
              !historyLoading &&
              botProfile &&
              panel
                ? {
                    firstView: (
                      <SubthreadFirstView
                        bot={{
                          id: botProfile.id,
                          name: botName,
                          avatarSeed: botProfile.avatarSeed,
                          finish: botProfile.finish ?? null,
                          roleDescription: botProfile.roleDescription ?? "",
                        }}
                        onExplore={() =>
                          openBotPage(
                            panel,
                            { botId: botProfile.id, chatId: channel.id },
                            "bots",
                          )
                        }
                        onSkills={() =>
                          openBotPage(
                            panel,
                            { botId: botProfile.id, chatId: channel.id },
                            "skills",
                          )
                        }
                        onStart={(text) => {
                          void runModel
                            .beforeSend()
                            .then(() => sayRef.current(text))
                            // No box of its own: said, and its words go in the conversation's box.
                            .catch((error: unknown) =>
                              sayUnsaidRef.current(error, { noBox: { text } }),
                            );
                        }}
                      />
                    ),
                  }
                : {})}
              {...(findingHead === null &&
              head === "bot-first-view" &&
              !historyLoading &&
              botProfile
                ? {
                    firstView: (
                      <FirstGreeting
                        bot={{
                          id: botProfile.id,
                          name: botName,
                          avatarSeed: botProfile.avatarSeed,
                          finish: botProfile.finish ?? null,
                          roleDescription: botProfile.roleDescription ?? "",
                        }}
                        onStart={async (text) => {
                          await runModel.beforeSend();
                          // No box of its own: said, and its words go in the conversation's box.
                          await sayRef
                            .current(text)
                            .catch((error: unknown) =>
                              sayUnsaidRef.current(error, { noBox: { text } }),
                            );
                        }}
                        // The box's @, which in a main chat offers every Bot the person can work with.
                        onWorkWithAnother={() => writeInMessageBox("@")}
                        starters={starters}
                        {...(noComputers
                          ? {}
                          : {
                              onOpenComputer: () =>
                                showComputerView(runtimeAgentId, "screen"),
                            })}
                      />
                    ),
                  }
                : {})}
              intro={
                /*
                 * From the roster this screen already reads; nothing while it loads, and never in a
                 * subthread (`transcriptHead`).
                 */
                introduces
                  ? (intro ??
                    (botProfile ? (
                      <ConversationIntro agent={botProfile} />
                    ) : undefined))
                  : undefined
              }
              /*
               * THE TURN, not the run. `say` waits for the runtime agent and the join before a run starts,
               * and `agent.isRunning` alone leaves that gap unmarked — which is the one moment the
               * "Thinking" line exists for. Same value as `pending`, except while the join replays
               * history (`replaying`): the agent reports itself running then with nothing running, and
               * the stored copy drawn meanwhile is a conversation at rest, not a turn going.
               */
              busy={
                (agent.isRunning && !replaying) ||
                turnsInFlight > 0 ||
                turnsAway > 0 ||
                carryingOn ||
                carriedByServer
              }
              // The `/` menu exposes only skills granted to this Bot.
              commands={skillCommands}
              modelPicker={
                <>
                  {/* Which Bot carries it on, beside the model: where the leaders put the switch. */}
                  {mayChangeBot ? (
                    <BotSwitcher
                      botId={runtimeAgentId}
                      channelId={channel.id}
                      disabled={
                        !channel.active ||
                        agent.isRunning ||
                        turnsInFlight > 0 ||
                        carryingOn ||
                        carriedByServer ||
                        // Not during a call in it, as the design's (`session`).
                        call.active
                      }
                    />
                  ) : null}
                  <ModelPicker
                    autoOnly={modelControl.autoOnly}
                    catalogue={modelControl.catalogue}
                    defaultModel={runModel.defaultModel}
                    defaultPick={runModel.defaultPick}
                    disabled={!channel.active}
                    onChange={runModel.choose}
                    saving={runModel.saving}
                    stopped={runModel.stopped !== null}
                    value={runModel.value}
                  />
                  <ConversationApprovals
                    disabled={!channel.active}
                    threadId={channel.threadId}
                  />
                </>
              }
              // Readiness is handled by `say`. A deleted Bot, or one the person can no longer use, can't reply.
              // A reply to a request answered elsewhere, or changed, stays to copy, never to send.
              disabled={
                !channel.active ||
                Boolean(channel.unavailableBot) ||
                (!redirectTo && dockReply?.sendable === false)
              }
              messages={withVoiceChats(
                transcript.map(shownAnswer),
                voiceArchive.entries,
              )}
              answerPrompt={
                inlineQuestion && questionNotice
                  ? { content: questionNotice, acceptsDraft: acceptsAnswer }
                  : undefined
              }
              attached={inlineQuestion ? undefined : questionNotice}
              // While it waits, what is sent next answers it (`onSubmit`), and the box says so.
              {...(redirectTo
                ? {
                    composerPrompt: {
                      placeholder: `Tell ${redirectTo.title} more…`,
                      label: `Redirect ${redirectTo.title}`,
                    },
                  }
                : dockReply
                  ? {
                      composerPrompt: {
                        placeholder: dockReply.placeholder,
                        label: dockReply.label,
                      },
                    }
                  : question && channel.active && !requestDock.on
                    ? { composerPrompt: ANSWER_PROMPT }
                    : redesign
                      ? // The design's words: the box says who the message goes to (`syncBar`).
                        { composerPrompt: messagePrompt(botName) }
                      : {})}
              // The @ beside +, where a tag brings in another Bot: a main chat or a subthread.
              {...(boxPlace ? { mention: mentionLabel(boxPlace) } : {})}
              {...(redirectTo
                ? {
                    dock: (
                      <RedirectBand
                        onClose={redirecting.close}
                        target={redirectTo}
                      />
                    ),
                  }
                : requestDock.dock
                  ? { dock: requestDock.dock }
                  : {})}
              notice={
                /*
                 * Two things can be worth saying at once — a deleted coworker and a history with holes in
                 * it — and they are independent, so neither is an `else` for the other.
                 */
                <>
                  {/*
                   * A finding's work that couldn't finish, with Try again, read from the task or the
                   * item itself: the failure's only notice (`endingDrawn`).
                   */}
                  {finding.failure}
                  {/*
                   * The new design says a paused Bot here, first in the notice zone, with Resume;
                   * the old one has its banner under the header (channel route).
                   */}
                  {redesignDrawn && channel.agentIds.length === 1 ? (
                    <BotPausedNotice agentId={runtimeAgentId} />
                  ) : null}
                  {/* Said the whole time a Bot here acts without asking, with Turn off. */}
                  {channel.active ? (
                    <SkipApprovalsLine threadId={channel.threadId} />
                  ) : null}
                  {/* What the person allowed for this conversation, each with Turn off. */}
                  {channel.active ? (
                    <ConversationAllowances threadId={channel.threadId} />
                  ) : null}
                  {/* What its Bot asked in a run with no conversation of its own (a Chief of Staff's look). */}
                  {channel.active ? (
                    <FiledApprovals
                      channelId={channel.id}
                      threadId={channel.threadId}
                    />
                  ) : null}
                  {/* What the Bot stopped its own run to ask; the answer is the next run's `resume`. */}
                  <BotApprovalNotice
                    agent={agent}
                    botName={botName}
                    ready={isReady && !restoring && channel.active}
                    run={answerBotWait}
                  />
                  <HandoffResumeNotice
                    botId={runtimeAgentId}
                    agent={agent}
                    jobEnded={(mainChat.jobEnded?.end ?? null) !== null}
                    ready={
                      isReady && !restoring && !copyShown && channel.active
                    }
                    run={async (input) => {
                      const askedIn = turnAsked();
                      setRunsInFlight((count) => count + 1);
                      try {
                        // `resume` names the wait the agent holds for the call it answers.
                        await whileObserved(agent, () =>
                          startRun(copilotkit, { agent, ...input }, askedIn),
                        );
                      } finally {
                        setRunsInFlight((count) => count - 1);
                      }
                    }}
                  />
                  {voiceArchive.error && (
                    <p className="pb-2 text-sm text-destructive" role="alert">
                      {loadFailure(
                        voiceArchive.error,
                        "Couldn’t load voice calls. Try again in a moment.",
                      )}
                    </p>
                  )}
                  {/* The picked model stopped being offered: what this conversation uses now. */}
                  {runModel.notice && channel.active ? (
                    <p
                      className="pb-2 text-sm text-muted-foreground"
                      role="status"
                    >
                      {runModel.notice}
                    </p>
                  ) : null}
                  {voiceContextNotice && (
                    <p
                      className="pb-2 text-sm text-muted-foreground"
                      role="status"
                    >
                      {voiceContextNotice}
                    </p>
                  )}
                  {historyNotice ? (
                    <p
                      className="pb-2 text-sm text-muted-foreground"
                      role="status"
                    >
                      {historyNotice}
                    </p>
                  ) : null}
                  {answer.error ? (
                    // An answer the person typed is a send: said by the one rule, never its error's text.
                    <p className="pb-2 text-sm text-destructive" role="alert">
                      {failureSaid(answerLine(answer.error))}
                    </p>
                  ) : null}
                  {/* Which Bot the person lost, why and who to ask, from the server's read. */}
                  {channel.unavailableBot ? (
                    <LostBotNotice bot={channel.unavailableBot} />
                  ) : channel.active ? null : (
                    <p
                      className="pb-2 text-sm text-muted-foreground"
                      role="status"
                    >
                      This Bot was deleted. You can still read this
                      conversation, but the Bot can't reply.
                    </p>
                  )}
                </>
              }
              onSubmit={async (draft) => {
                // The id the message goes under: Try again's, for this one send, or its own.
                const sentAs = sendAgainAs.current ?? newId();
                sendAgainAs.current = null;
                // That id, while a message that adds Bots goes, for Try again to send it under again.
                let addsUnder: string | null = null;
                /*
                 * KEPT AS THE BOX, OR THE QUEUE, LETS GO OF THE WORDS. What comes before the send (a
                 * model being saved, a question being answered) can take a request's time, and a page
                 * reloaded in it found the words in neither place. Only a message of this conversation's
                 * own: one for a task, a request or other Bots is not this one's to offer again.
                 */
                const scoped = mainChat.scope?.action;
                const goesHere =
                  !redirectTo &&
                  !dockReply &&
                  scoped !== "add" &&
                  scoped !== "new-subthread";
                if (goesHere)
                  keepUnsent(channel.id, draft.text, draft.attachments, sentAs);
                // Capture the original box before the model picker or a waiting question can yield.
                const adding =
                  !redirectTo && !dockReply && mainChat.scope?.action === "add"
                    ? keepWhileAddingBots(channel.id)
                    : undefined;
                try {
                  // Said already, by the model picker's own notice.
                  await runModel.beforeSend().catch((error: unknown) => {
                    throw markSaid(error);
                  });
                  if (adding?.visit.aborted) return;
                  // `draft.agentId` carries the @mentioned coworker, but nothing routes on it yet: this
                  // channel is pinned to one `runtimeAgentId` for the life of its thread, so honouring a
                  // per-message mention is a change to that binding, not to the composer.
                  //
                  // An answer is words only: a draft carrying files or a `/` skill is sent as a turn. The
                  // skill stays at the start of the words as `/<command>`, where the server finds it and
                  // gives the Bot its instructions (the server).
                  // A Redirect goes to that work alone, as the person's words (`redirectTask`).
                  if (redirectTo) {
                    // Said already, in a toast (`useRedirectScope`).
                    await redirecting
                      .send(draft.text)
                      .catch((error: unknown) => {
                        throw markSaid(error);
                      });
                    return;
                  }
                  // A reply to one request goes to that request alone, by its id.
                  if (dockReply) {
                    if (dockReply.sendable) await dockReply.send(draft.text);
                    return;
                  }
                  // With the dock in charge, nothing typed here answers a request.
                  const asked =
                    !requestDock.on && acceptsAnswer(draft)
                      ? await waitingQuestion()
                      : undefined;
                  if (adding?.visit.aborted) return;
                  if (asked) {
                    adding?.release();
                    await answerTo(draft.text, asked);
                    return;
                  }
                  mainChat.onSent?.();
                  // An approval still waiting comes forward in the dock: a "yes" here grants nothing.
                  requestDock.messageSent();
                  // In a subthread, tagged Bots join this one. In a main chat they go on to its Bot,
                  // sent below as any message is, which works with them and reports back here.
                  addsUnder = sentAs;
                  if (
                    await sendFromMainChat({
                      scope: mainChat.scope ?? null,
                      conversationId: channel.id,
                      members: channel.agentIds,
                      text: draft.text,
                      messageId: addsUnder,
                      adding,
                    })
                  )
                    return;
                  addsUnder = null;
                  await say(
                    draft.text,
                    draft.attachments,
                    undefined,
                    undefined,
                    undefined,
                    sentAs,
                  );
                } catch (error) {
                  if (adding?.visit.aborted) return;
                  // What puts the words back (the box, the queue) records them, and settles the kept
                  // copy, by this id, however far the send got.
                  if (goesHere || addsUnder) noteSentUnder(error, sentAs);
                  /*
                   * HELD FOR A REQUEST, NOT FAILED (`heldRun`): nothing is said as a failure, the
                   * words go back in the box (composer.tsx), and the request comes forward in the
                   * dock, said again to a screen reader.
                   */
                  if (error instanceof HeldForRequestError) {
                    requestDock.messageSent(error.held.requestId);
                    throw error;
                  }
                  // The dock explains a failed answer. Restore its words without offering
                  // Try again on the conversation or on the next request.
                  if (dockReply?.answersHere) throw error;
                  // Every step of a send that fails says so, once (`sayUnsaid`), and the words go back
                  // in the box (composer.tsx), for Try again. The Bots it was for: the ones it tagged
                  // to add, else this conversation's.
                  const scope = mainChat.scope;
                  sayUnsaid(error, {
                    id: addsUnder,
                    words: draft.text,
                    ...(scope?.action === "add" || scope?.action === "message"
                      ? { to: scope.botIds }
                      : {}),
                  });
                  throw error;
                } finally {
                  adding?.release();
                }
              }}
              /**
               * Stop through the core so the abort signal reaches frontend tools; `say` repairs any
               * unanswered tool call before the next turn.
               */
              onStop={stopTask}
              /*
               * The turn, not the run. A browser action ends one run and starts another, and telling the
               * conversation it is idle in between is what would drain a parked correction into the
               * middle of an answer: a second turn racing the first on one thread, with a fabricated
               * result stitched over a tool call that is still executing.
               *
               * Not a join that only replays the thread (`replaying`): nothing is running then, and a
               * message sent meanwhile is a turn of its own, drawn at once (see `say`).
               */
              pending={
                agentWorking ||
                turnsInFlight > 0 ||
                turnsAway > 0 ||
                carryingOn ||
                carriedByServer
              }
              /*
               * A channel outlives its turns, so it is the screen where waiting is worth offering. A
               * correction typed mid-answer is held here, in this tab, and runs as one follow-up turn the
               * moment this one is over — including when it is over because somebody pressed the button
               * above.
               */
              queueWhileBusy
              // Except "yes" while a request waits here: held, never sent or queued (`holdsForRequest`).
              holdsForRequest={holdsForRequest}
              // Why a held "yes" didn't go, in the box, for whoever can't hear the dock say so.
              composerHint={requestDock.hint}
              // And kept by the conversation, so it outlives a switch to another one and a reload.
              queueKey={conversationQueueKey(channel.id)}
              // A message the Bot read that no run here carried: read for, as any news is.
              onReadAgain={readAgainForNews}
              // Where the server takes one, a queued message also reaches the Bot at its next step.
              midTurnMessages={midTurnMessages}
              // Not while what was kept from last time is up: that is a transcript, drawn as one.
              restoring={historyLoading && !shown.fromKept}
              kept={shown.fromKept}
              carriedCalls={carriedCalls}
              /*
               * Older messages still to read, while what is drawn is the agent's own: never over the
               * stored copy or a kept picture, whose presses go nowhere.
               */
              older={
                copyShown || olderThan === undefined
                  ? undefined
                  : {
                      reading: olderRead === "reading",
                      failed: olderRead === "failed",
                      before: olderThan,
                      load: loadOlder,
                    }
              }
              // What's new couldn't be read after every try: said over the view, never as history lost.
              {...(newerReadFailed && !copyShown
                ? {
                    newer: {
                      retry: () => {
                        setNewerReadFailed(false);
                        newsRetry.current?.();
                      },
                    },
                  }
                : {})}
              /*
               * Read-only, because one place that stops every renderer from acting on the stored copy
               * is safer than guarding each one: an A2UI surface's button sends its press straight to
               * `runAgent`, past the guards above, and would detach the replay and start a run the join
               * has not confirmed. Only the stored copy's rows: what is queued meanwhile can still be
               * taken back. This lasts at most until the join ends or a live turn takes the screen.
               */
              readOnly={copyShown}
              /*
               * The run, not the turn. Stop reaches a run through the core's abort controller, and that
               * controller does not exist until `say` has finished waiting for the runtime agent — so
               * this is the one place the narrower fact is the honest one to draw a button from.
               */
              /*
               * Not while the server carries the conversation on after an approval: this tab has no
               * run of its own for Stop to reach then, and a Stop that does nothing is worse than none.
               * Nor while the join replays history (`replaying`): the agent reports itself running then
               * with nothing running.
               */
              // A turn the server carries on counts, between its runs too: see `stopTask`.
              stoppable={stopShown}
              waitsOnPerson={
                waitsHere &&
                !stoppedWaiting &&
                !agentWorking &&
                runsInFlight === 0
              }
              /*
               * At the END OF THE TRANSCRIPT rather than above the composer, which is where this used to
               * be. A turn that ends without an answer leaves a gap exactly where the reply was going to
               * appear, and the person is already looking at it; an explanation in the composer area is a
               * different part of the screen from the thing it explains.
               *
               * `runError` carries whatever ended the turn, in that thing's own words. A Bot that stopped
               * streaming says so, because the deployment's stall watchdog writes that sentence into the
               * run before closing it; see the server.
               */
              stopped={shownStopped ?? undefined}
              // Each turn the server refused, under its own message, kept as later turns are sent.
              refusals={refusalsDrawn}
              /*
               * A run on a connection that stopped working is refused, so this is drawn under the
               * latest refusal as well as under `stopped`; it draws nothing unless the server says
               * the conversation's connection stopped. A Bot that takes no model pick (an agent
               * connected over AG-UI) gets the same card when its run ended in the server's very
               * sentence: OpenBot's gateway refuses its model calls in those words.
               */
              stoppedNotice={
                endingDrawn !== null || refusalsDrawn.size > 0 ? (
                  <>
                    {/*
                     * The Bot's agent refused its key: the way to the key, under the turn, for
                     * whoever manages the Bot. The run that ended is this conversation's Bot's.
                     */}
                    {endingDrawn?.code === BOT_KEY_REFUSED ? (
                      <BotKeyRefusedNotice botId={runtimeAgentId} />
                    ) : null}
                    <StoppedConnectionNotice
                      again={again}
                      channelId={channel.id}
                      onChooseModel={
                        picksModel ? () => openComposerModelPicker() : undefined
                      }
                      onlyWhenSaid={!picksModel}
                      said={[
                        ...(endingDrawn !== null ? [endingDrawn.message] : []),
                        ...refusalsDrawn.values(),
                      ]}
                    />
                  </>
                ) : undefined
              }
              /*
               * A turn cut off part way (its backend stopped answering, its run ended unheard, its
               * stream broke, or the server says its reply came back incomplete or its model's
               * connection dropped and asks for the Bot to carry on) is carried on with one press: a
               * short message, as the person, so the Bot picks the work up with everything it did in
               * front of it. Sent as a message typed here is, so one pressed while the Bot still has
               * the turn waits, drawn as queued, and goes once the turn is over.
               */
              /*
               * A SEND THE SERVER REFUSED FOR GOOD offers the way on that helps in Try again's place:
               * a new conversation with the Bots it was for, carrying its words (`sendRefused`).
               */
              stoppedWay={
                refusedWay !== null &&
                runError === refusedWay.for &&
                shownEnding?.message === refusedWay.for.message ? (
                  <StartElsewhereButton
                    botIds={refusedWay.botIds}
                    names={refusedWay.botIds.map(
                      (id) =>
                        agentProfiles?.find((profile) => profile.id === id)
                          ?.name ??
                        (id === runtimeAgentId ? botName : undefined),
                    )}
                    text={refusedWay.text}
                  />
                ) : undefined
              }
              /*
               * A MESSAGE THAT NEVER REACHED THE SERVER is said as not sent, with Try again, and its
               * words are back in the box: Try again sends them from there, once (`sendBoxAgain`).
               * So is any turn that never began (`unsentTurn`), whichever way its run went: the
               * backend out of reach, the runtime refusing it, a connected Bot that couldn't be
               * reached. Not one whose failure says sending again can't go until somebody changes
               * something: decided by its code and `retryable`, never its words (`sendsAgain`).
               * A TURN THE SERVER BEGAN AND THAT FAILED BEFORE IT DID ANYTHING (`failedTurn`) is run
               * again as itself, with no second message and nothing in the box (`tryTurnAgain`).
               */
              {...(triesAgain !== null ? { onSendUnsent: triesAgain } : {})}
              carryOn={
                shownEnding !== null &&
                // Nor one that goes on by itself at a usage limit's reset: there is nothing to press.
                shownEnding.resumesAt === undefined &&
                // A turn the server could not carry on after a decision carries on as one cut off.
                (shownEnding === leftEnding || carriesOn(shownEnding.message))
                  ? CARRY_ON
                  : undefined
              }
              onStopResume={stopResume}
              // Work OpenBot stopped at a limit is carried on the same way, from its note's Continue.
              continueStopped={CARRY_ON}
              stoppedDismissed={stoppedDismissal.dismissed}
              onDismissStopped={stoppedDismissal.dismiss}
              reconnecting={reconnecting ?? unheard}
              modelFallbacks={modelFallbacks}
              partsNotLoaded={partsNotLoaded}
              /*
               * What the server says this conversation waits on: a Bot its Bot asked, a routine.
               * Hidden while this tab's own turn is going, which already shows itself and would
               * otherwise draw "Asking Ana…" under the sentence saying it had asked. The composer
               * stays open either way: a person may keep talking while a hop runs, and a relay that
               * finds them mid-turn waits and is tried again.
               */
              working={
                // Not hidden by a replay, which runs nothing: see `busy`.
                (agent.isRunning && !replaying) || turnsInFlight > 0 ? null : (
                  <>
                    {readingAnswer ? (
                      <ProgressRow
                        label={`${botName} is reading your answer…`}
                        media={
                          <BotOrb
                            finish={botFinishName}
                            name={botName}
                            seed={botSeed}
                            size={20}
                          />
                        }
                      />
                    ) : null}
                    <ChannelWorkRows
                      botOf={(botId) =>
                        agentProfiles?.find((profile) => profile.id === botId)
                      }
                      work={channel.work}
                    />
                  </>
                )
              }
            />
          </PendingCardsElsewhere.Provider>
        </div>
      </ConversationProvider>
    </CopilotChatConfigurationProvider>
  );
}
