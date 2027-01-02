import type { ActivityMessage, Message } from "@ag-ui/core";
import type { Attachment } from "@copilotkit/react-core/v2";
import {
  useCopilotKit,
  useRenderActivityMessage,
  useRenderToolCall,
} from "@copilotkit/react-core/v2";
import { outcomeForPerson } from "@openbot/shared/approval-outcomes";
import {
  readAnotherAccountPrompt,
  readConnectPrompt,
  SHOW_APP_ACCESS_TOOL,
} from "@openbot/shared/connect-prompt";
import { BOT_NO_LONGER_HERE } from "@openbot/shared/conversation-names";
import {
  GENERATE_IMAGE_TOOL,
  parseGenerateImageResult,
} from "@openbot/shared/generate-image";
import { answeredBy } from "@openbot/shared/handoff-markers";
import {
  readBrief,
  readReportShape,
  readTaskReport,
  supersededAcknowledgements,
} from "@openbot/shared/orchestration";
import { READ_ATTACHMENT_TOOL } from "@openbot/shared/read-attachment";
import { type ReplyAnchors, replyAnchors } from "@openbot/shared/reply-model";
import { isSendFileTool } from "@openbot/shared/send-file";
import { SUBAGENT_TOOL } from "@openbot/shared/subagent";
import {
  answersTheModel,
  connectorName,
  ownToolAttempt,
  ownToolFailedLabel,
  ownToolSubject,
  readToolName,
} from "@openbot/shared/tool-name";
import { SEARCH_TOOLS } from "@openbot/shared/tool-search";
import { onlyForwarded } from "@openbot/shared/tool-steps";
import {
  readTurnOrigin,
  TURN_ORIGIN_ACTIVITY,
  type TurnOrigin,
} from "@openbot/shared/turn-origin";
import { QueryClientContext, useQuery } from "@tanstack/react-query";
import { motion, useReducedMotion } from "motion/react";
import {
  type ComponentProps,
  type CSSProperties,
  createContext,
  Fragment,
  memo,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { InlineApproval } from "@/components/approvals/inline-approval";
import { useSkippedStep } from "@/components/approvals/requests-here";
import { useOpenArtifact } from "@/components/artifacts/artifact-tool-cards";
import { AddModelKeyLink } from "@/components/channels/add-model-key-link";
import {
  askStoppedByYou,
  CutOffWordContext,
  cutOffSentence,
  cutOffWordFor,
  JobHeldSteps,
  JobStoppedByYou,
  STOPPED_ASK_SENTENCE,
  useCutOffWord,
} from "@/components/channels/cut-off-word";
import {
  BrowserWaitContext,
  BrowserWaitFor,
} from "@/components/computer/help-request-card";
import { STILL_STARTING_DETAIL } from "@/components/computer/terminal-block";
import { ConnectorResultCards, InWorkFold } from "@/components/connector-cards";
import { ChatFold } from "@/components/gallery/fold";
import {
  ArgumentsArrivingContext,
  TurnInFlightContext,
} from "@/components/gallery/streaming";
import {
  IconAlertTriangle,
  IconArrowsExchange,
  IconArrowsMaximize,
  IconBox,
  IconBrowser,
  IconChevronDown,
  IconClock,
  IconCornerDownLeft,
  IconCornerDownRight,
  IconDownload,
  IconEye,
  IconHandStop,
  IconPhoto,
  IconPlayerStop,
  IconPlug,
  IconRadar,
  IconShieldExclamation,
  IconX,
  MessageToolIcon,
} from "@/components/icons";
import { ItemMessage } from "@/components/items/item-page";
import { UnreadDivider } from "@/components/main-chat/unread-divider";
import { AddCardButton } from "@/components/plan/add-card-button";
import { useSkipTarget } from "@/components/redesign-shell/skip-links";
import { hasSettingsToolCard } from "@/components/settings-tools/carded-names";
import { LazySettingsToolCall } from "@/components/settings-tools/lazy-cards";
import {
  MentionableContext,
  MentionText,
} from "@/components/shared-chat/mention-text";
import { HandOffReport } from "@/components/tasks/hand-row";
import {
  InspectWork,
  StopReceipt,
  stopReceiptState,
} from "@/components/tasks/job-report";
import {
  reportsUnderTheirCards,
  resultsWithAppCards,
  steerLines,
} from "@/components/tasks/report-under-card";
import { SteerLanded, TaskSteer } from "@/components/tasks/task-steer";
import {
  MessageReactions,
  SentFromBot,
  TaskSentByBot,
  TaskSentFrom,
  ThreadReactions,
} from "@/components/tasks/task-thread";
import {
  publishThreadWork,
  threadWorkOf,
} from "@/components/tasks/thread-work";
import {
  actionsAfterCards,
  actionsAfterSteps,
  foldTurnWork,
} from "@/components/tasks/turn-work";
import {
  isTaskThread,
  useWaitingToolCalls,
  WorkedFor,
} from "@/components/tasks/worked-for";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  MessageContent,
  MessageFooter,
  MessageHeader,
  Message as MessageRow,
} from "@/components/ui/message";
import {
  conversationFitsInView,
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller,
  useMessageScrollerScrollable,
} from "@/components/ui/message-scroller";
import { Skeleton } from "@/components/ui/skeleton";
import { SCROLL_ROOT } from "@/hooks/use-scroll-parent";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { useArtifactFromDrawing } from "@/lib/artifacts/from-drawing";
import {
  attachmentAddress,
  attachmentUrl,
  claimedTypeOfName,
  LARGEST_PICTURE_DRAWN_INLINE,
} from "@/lib/channels/attachments";
import { readLiveCheckIn } from "@/lib/channels/live-check-in";
import { readResponsibilityTurn } from "@/lib/channels/responsibility-turn";
import { readFiring } from "@/lib/channels/routine-firing";
import { isRunGuardNotice } from "@/lib/channels/run-guard-notice";
import {
  type ChatPlace,
  findChatPlace,
  landOn,
  sayPlaceGone,
  useShowAddressedMessage,
  useShowInChat,
} from "@/lib/channels/show-in-chat";
import { checkInItemQueryOptions } from "@/lib/check-in-items/queries";
import { useListedBot } from "@/lib/chief-of-staff/coordinator";
import { readOutcome } from "@/lib/computers/activity";
import {
  fileSize,
  kindLabel,
  sentFileOf,
  sentFromPath,
} from "@/lib/computers/sent-file";
import type { CardPlace } from "@/lib/copilot/carry-on";
import { foreignCodingCall } from "@/lib/copilot/coding-calls";
import { useFittedArguments } from "@/lib/copilot/fitted-arguments";
import { onReadBack, readBackCount } from "@/lib/copilot/live-window";
import type { ModelFallback } from "@/lib/copilot/model-fallback";
import type { PartsNotLoaded } from "@/lib/copilot/parts-not-loaded";
import {
  continuesAtLine,
  type Retrying,
  retryingAnnouncement,
  useRetryingLine,
} from "@/lib/copilot/reconnecting";
import type { TurnEnding } from "@/lib/copilot/stopped-turn";
import { ToolPlaceContext, useToolPlace } from "@/lib/copilot/tool-place";
import { useComponentTest } from "@/lib/copilot/tool-steps";
import {
  deploymentCapabilitiesQueryOptions,
  useRedesign,
} from "@/lib/deployment/queries";
import {
  type FolderNames,
  FolderNamesContext,
  folderNamesIn,
  folderStepBody,
  folderStepSubject,
} from "@/lib/folders/folder-steps";
import { type Failure, failureSaid, isHeld } from "@/lib/load-failure";
import { withoutHidden } from "@/lib/main-chat/hidden-messages";
import type { DividerLabel } from "@/lib/main-chat/unread-divider";
import {
  BotMarkdown,
  type LinkedFile,
  markdownComponents,
  markdownPlugins,
  REPLY_TYPESET_CLASS,
  replyMarkdownComponents,
  replyRemarkPluginsFor,
  SentFilesContext,
} from "@/lib/markdown";
import { messageTime, messageTimeInFull } from "@/lib/message-time";
import { EASE_OUT, ENTRANCE_SECONDS } from "@/lib/motion";
import { TranscriptScrollerReport } from "@/lib/phone/conversation-reading";
import { ownStepBody } from "@/lib/plugins/own-step-words";
import {
  pageReadName,
  RESEARCH_RESULTS_LABELS,
  readResearchSources,
  researchRoleOfCall,
} from "@/lib/plugins/research-results";
import {
  asText,
  cutOffStep,
  desktopStepEnding,
  forDisplay,
  HELD_FOR_CHECK_SENTENCE,
  heldForCheck,
  refusalOf,
  toolResultFailed,
  UNOFFERED_TOOL_SENTENCE,
  unofferedTool,
} from "@/lib/plugins/tool-result";
import { useResultVisibility } from "@/lib/product-telemetry";
import {
  useDockOwnsQuestions,
  withoutDockQuestions,
} from "@/lib/requests/drawn-once";
import {
  NO_SLACK_NAMES,
  type SlackNames,
  slackNamesIn,
} from "@/lib/slack/mentions";
import { readTeamBotConsent } from "@/lib/team-bots";
import { isDiffFile } from "@/lib/unified-diff";
import { cn } from "@/lib/utils";
import { isViewOnly } from "@/lib/view-only";
import { VOICE_CHAT_ACTIVITY, type VoiceChatEntry } from "@/lib/voice/archive";
import { AnotherAccountCard } from "./another-account-card";
import { AppAccessCard } from "./app-access-card";
import { oneCardPerArtifact } from "./artifact-turns";
import {
  AttachmentLightbox,
  LightboxPicture,
  unavailableSentence,
  useDocumentIsGone,
  useFileFacts,
} from "./attachment-view";
import { ChannelAvatar } from "./avatar";
import { isBrowserStep } from "./browser-activity";
import { CanvasCard, isCanvasActivity } from "./canvas";
import {
  attachmentModality,
  RENDER_UI_TOOL,
  type SentAttachment,
  toVisibleChatItems,
  type VisibleChatItem,
} from "./chat-messages";
import { splitChatOrigin } from "./chat-origin";
import { ChatReportAction, type ReplyModelAsk } from "./chat-report-action";
import type { QueuedMessage } from "./composer";
import { type Unconfirmed, useUnconfirmedIn } from "./composer/unconfirmed";
import { transcriptColumn } from "./conversation-columns";
import { drawnSurfaceIds, makeArtifactAsks } from "./drawn-answers";
import { FileTypeIcon } from "./file-icon";
import { FileViewer } from "./file-viewer";
import { FindingOrigin } from "./finding-origin";
import { FollowScroll, RESUME_PX, useFollowIntent } from "./follow-intent";
import { useLandingMessage } from "./landing-message";
import { LateRenderersContext, LateRenderersWatch } from "./late-renderers";
import { mendedSends } from "./mended-sends";
import {
  DayLabel,
  OwnToolsRow,
  ReplyBubble,
  ReplyToolsRow,
  SENT_BUBBLE,
  useDayLabels,
  useTapShowsTools,
} from "./message-tools";
import {
  firstUnreadAfter,
  newestAnswerStart,
  openOnRow,
  readThroughOf,
  untilThePersonMoves,
} from "./opening-place";
import { usePacedReveal } from "./paced-reveal";
import { PartsNotLoadedNotice } from "./parts-not-loaded-notice";
import { latestPlanPerTurn } from "./plan-turns";
import { ProgressLine } from "./progress-line";
import { settleEndedSteps } from "./ended-steps";
import { recoveredSteps } from "./recovered-steps";
import { ResearchResults } from "./research-results";
import { ModelFallbackNotice, RunStatusLine } from "./run-status";
import { AttachedDiffButton } from "./sent-file-card";
import { StoppedRowContext, type StoppedRowSlot } from "./stopped-row";
import { SkippedStepLine } from "./skipped-step-line";
import { TeamBotConsentCard } from "./team-bot-consent";
import {
  MakeArtifactToolbar,
  ReplyToolbar,
} from "./telemetry-assistant-message";
import {
  ActivityAppMarks,
  AppMark,
  appOfCall,
  attachmentReadName,
  dropRepeatedAppCards,
  foundToolsInWords,
  groupToolSteps,
  isSubtaskCall,
  LineWaiting,
  rowApps,
  ServerStepIcon,
  SubtaskRows,
  ToolActivity,
  type ToolGroup,
  type TranscriptItem,
  useAppName,
  useDrawnTool,
  useReportsDesktopActivity,
  type Waiting,
} from "./tool-activity";
import {
  ToolRenderBoundary,
  toolCallFinal,
  toolCallInput,
  toolCallName,
} from "./tool-boundary";
import { DrawnWhenOpened, ToolLine } from "./tool-line";
import {
  shouldDrawEarlier,
  shouldReadOlder,
  useTranscriptPages,
} from "./transcript-pages";
import { TranscriptRail } from "./transcript-rail";
import {
  AT_END_PX,
  currentTurn,
  isPersonSentMessage,
  replyCopies,
  type Turn,
  turnsOf,
} from "./transcript-turns";
import {
  type RowMeasure,
  TranscriptWindow,
  useTranscriptWindow,
} from "./transcript-window";
import { useBrowserWait } from "./use-browser-wait";
import { VoiceChatCard } from "./voice-chat-card";

type ChatTranscriptProps = {
  /** Only a main chat draws bubbles around the Bot's replies in the new design. */
  mainChat?: boolean;
  /**
   * In a Bot's main chat and its subthreads (the redesign): the messages left out because a newer
   * word on the same job replaced them (`shownWork`). Absent everywhere else, where nothing is left out.
   */
  hiddenMessages?: ReadonlySet<string>;
  /**
   * In a Bot's main chat (the redesign): the line above the first thing the person hasn't read, drawn
   * in that message's own row (`unread-divider.ts`). Absent, no line.
   */
  divider?: { at: string; label: DividerLabel };
  /** Told whether the view follows the end, as that changes: a main chat's "New messages" line. */
  onFollowing?: (following: boolean) => void;
  /** The transcript's name for a screen reader: "Chat with {Bot}" or "Subthread, {title}". */
  label?: string;
  /** Server-owned thread identity, used only to correlate rendered result messages. */
  threadId?: string;
  /**
   * The conversation this is the transcript of: what its Files and links' Show in chat asks for
   * (`lib/channels/show-in-chat.ts`). Absent, nothing is asked of it.
   */
  conversationId?: string;
  busy?: boolean;
  /**
   * The `/` commands, as JSON from each command to its name: tells a skill chip from a leading
   * slash, and names the skill on its badge. See `skillLabels`.
   */
  commandLabels?: string;
  /**
   * Drawn above the first message, as the first thing in the scroll content, so it scrolls away
   * with the conversation. Only once the earliest page is drawn: see where it is rendered.
   */
  intro?: React.ReactNode;
  messages: ReadonlyArray<Readonly<Message>>;
  /**
   * Typed while the Bot had the turn, and waiting for it to finish. Empty on a screen that does not
   * offer queueing at all.
   */
  queued?: readonly QueuedMessage[];
  /** Take one back before it runs. Without it a queued line is shown but cannot be undone. */
  onRemoveQueued?: (id: string) => void;
  /** Stop the turn and send this one next. Without it a queued line waits for the turn to end. */
  onSendQueuedNow?: (id: string) => void;
  /** History has been asked for and has not arrived. Drawn only when there is nothing else to draw. */
  restoring?: boolean;
  /**
   * Whether a Bot had said something the person had not read when the conversation was opened,
   * asked once its history is drawn (`useOpenedUnread`). It then opens where the Bot's newest answer
   * starts rather than at its end (`opening-place.ts`). Absent, it opens at its end.
   */
  unreadOnOpen?: () => boolean;
  /**
   * The newest message the person had on screen when they last read the conversation (the list's
   * `lastReadMessageId`), asked with `unreadOnOpen`. With something unread it opens on the first
   * thing a Bot said after it, the oldest unread (`firstUnreadAfter`). Null or absent, or not among
   * the rows, it opens where the newest answer starts, as before.
   */
  readThroughOnOpen?: () => string | null;
  /**
   * Told the newest message on screen (`readThroughOf`) once history is drawn and no turn is going,
   * and again whenever that changes: what the conversation is marked read through (`mark-read.ts`).
   */
  onReadThrough?: (messageId: string) => void;
  /**
   * The message rows are for reading only: a press on anything in them, by pointer, key or form,
   * goes nowhere, whatever drew it. Only the rows: queued messages, notices and the working rows
   * stay live. See `holdPress` for how, and `ChannelChat` for why.
   */
  readOnly?: boolean;
  /**
   * The rows are what this conversation showed the last time it was open (`kept-transcripts.ts`).
   * Already the conversation on screen, so they do not slide in as a conversation opened afresh does.
   */
  kept?: boolean;
  /**
   * Steps from before the last message that the server is still doing: ones the person allowed after
   * the conversation had gone on. They read as under way while the Bot works, wherever they sit.
   */
  carriedCalls?: readonly string[];
  /**
   * The job this conversation's work belongs to is at work (`jobCarriesOn`): a step cut off at the
   * very end of the conversation, with nothing after it, is being carried on, and reads as under way
   * until the carried turn answers it (`carriedOnAtEnd`).
   */
  carriesOn?: boolean;
  /**
   * The conversation's older messages are still to be read: a long conversation opens at its newest
   * and reads each older page as the person scrolls back to the top of what is drawn. Absent, the
   * messages go back to the first one, and the intro is drawn above them.
   */
  older?: OlderMessages;
  /**
   * What's new couldn't be read, after every try at it: said over the bottom of the view, with Try
   * again. Absent, nothing is said.
   */
  newer?: NewerMessages;
  /**
   * Why the last turn ended without an answer, if it did.
   *
   * A sentence rather than a flag, because the reasons are not interchangeable: a Bot that refused,
   * a Bot whose endpoint is down and a Bot that simply stopped talking are three different things to
   * be told, and only the thing that ended the turn knows which one happened. OpenBot holding off
   * (a move, a brief outage) is the server's refusal kept whole, and is drawn calmly.
   */
  stopped?: Failure;
  /**
   * The turns the server refused for the person, by the id of the person's message each answered:
   * the sentence it said. Each is drawn under its own message, as `stopped` is under the last, and
   * stays there when a later turn is sent. A refusal is not the last turn's state but a fact about
   * that message, so a second refusal must not take the first one's notice away.
   */
  refusals?: ReadonlyMap<string, string>;
  /**
   * Drawn under `stopped` while it shows, or else under the latest of `refusals`: what the
   * conversation itself knows about why, such as the AI connection it runs on having stopped
   * working (stopped-connection-notice.tsx, which draws nothing unless the server says so).
   */
  stoppedNotice?: React.ReactNode;
  /**
   * Continue with a turn that was cut off part way, drawn as a button beside `stopped`. Absent for
   * a turn that ended for a reason carrying on would not fix (a refusal, a Bot no longer shared).
   */
  onCarryOn?: () => void;
  /**
   * Send again a message that never reached the server, drawn as Try again beside `stopped`. Its
   * words are back in the message box, and this sends them from there.
   */
  onSendUnsent?: () => void;
  /**
   * The way on beside `stopped` for a message the server refused for good, where Try again could
   * only fail the same way: a new conversation with its Bot, say. Drawn in Try again's place.
   */
  stoppedWay?: React.ReactNode;
  /**
   * Stop a turn that goes on by itself at a usage limit's reset (`TurnEnding.resumesAt` on
   * `stopped`), before it does: drawn as Stop beside the time it goes on.
   */
  onStopResume?: (resumesAt: number) => void;
  /**
   * Continue work OpenBot stopped at a limit (`isRunGuardNotice`), drawn as Continue on the note when
   * it is the conversation's last word. Absent where nothing can be sent.
   */
  onContinueStopped?: () => void;
  /**
   * Send the Bot the person's ask to keep one drawn answer as an artifact, drawn as "Make this an
   * artifact" under each answer the Bot drew (`drawn-answers.ts`). Absent where nothing can be
   * sent: no button is drawn.
   */
  onMakeArtifact?: (ask: string) => void;
  /**
   * The person dismissed `stopped` for this turn: it is not drawn, though the turn is still the one
   * that stopped (its work stays unfolded, as it was under the notice).
   */
  stoppedDismissed?: boolean;
  /** Dismiss `stopped`, drawn as a button on it and heard as Escape. Absent: it can't be dismissed. */
  onDismissStopped?: () => void;
  /**
   * Work this conversation is waiting on that is not this tab's run: a Bot it asked, a routine.
   * Drawn in the same slot as `RunStatusLine`, under the last thing said, because that is where the
   * answer will appear.
   */
  working?: React.ReactNode;
  /**
   * What closes the conversation, under the last thing said: how its job ended (`JobEnded`).
   */
  closing?: React.ReactNode;
  /**
   * Lines drawn above a message, by its id: each line a job ended on stays in the history where it
   * was said, above what came after it (`transcriptClosing`).
   */
  linesAbove?: ReadonlyMap<string, React.ReactNode>;
  /**
   * The Bot is waiting to ask its model again (`useReconnecting`): a rate limit, an overloaded
   * provider, a dropped connection. While `busy`, the turn's live line counts the wait down in place
   * of "Thinking", "Retrying in 8s · attempt 2/10" (`retryingLine`), under whatever the Bot said
   * last. `null` or absent: it isn't waiting.
   */
  reconnecting?: Retrying | null;
  /**
   * Turns the model declined that the Bot answered on another model instead (`useModelFallbacks`),
   * by the ids of what it said after the switch: a notice says so above the first of them.
   */
  modelFallbacks?: ReadonlyMap<string, ModelFallback>;
  /**
   * Parts of the Bot that didn't load as a run started (`usePartsNotLoaded`), by the ids of what it
   * said next: a note says which above the first of them.
   */
  partsNotLoaded?: ReadonlyMap<string, PartsNotLoaded>;
};

const NO_FALLBACKS: ReadonlyMap<string, ModelFallback> = new Map();
const NO_PARTS_NOT_LOADED: ReadonlyMap<string, PartsNotLoaded> = new Map();

/** One shared empty array, so a screen without a queue does not hand down a new one per render. */
/** A long conversation's older messages, read a page at a time as the person scrolls back. */
export type OlderMessages = {
  /** A page is on its way. */
  reading: boolean;
  /** The last page couldn't be read: said at the top, with a way to try again. */
  failed: boolean;
  /** What the next older page is read before: another one each time a page comes in. */
  before: string;
  /** Read the next older page. Does nothing while one is on its way or a turn is going. */
  load: () => void;
};

/**
 * The top of a conversation whose older messages are still to come: a line that says they are
 * coming while a page is read, or that one couldn't be, with a way to try again. Nothing otherwise:
 * a page is read before the person reaches the top (`LOAD_MARGIN_PX`), so on a good connection this
 * is never seen.
 */
function OlderMessagesRow({ older }: { older: OlderMessages }) {
  /*
   * OVER THE TOP OF THE VIEW, NEVER IN THE SCROLL CONTENT. The scroller holds the reader's place
   * when rows go in above only if the row that was first is still there, further down
   * (`@shadcn/react`'s message-scroller compares the first child before and after). A line drawn as
   * the first child went with the page it announced, so nothing that was first was left, the place
   * was not held, and WebKit, which has no scroll anchoring of its own, pushed the reader down by
   * the whole page. Floating over the view, it is no child of the content at all.
   */
  return (
    <div
      className="pointer-events-none absolute inset-x-0 top-2 z-10 flex justify-center"
      data-older-messages={older.failed ? "failed" : "reading"}
      role="status"
    >
      <div className="pointer-events-auto flex h-8 items-center gap-1 rounded-full border border-border bg-background px-3 text-muted-foreground text-sm shadow-xs">
        {older.failed ? (
          <>
            <span>Couldn’t load earlier messages.</span>
            <Button onClick={older.load} size="xs" variant="ghost">
              Try again
            </Button>
          </>
        ) : (
          // The shimmer every "working on it" line in the transcript uses (`ProgressRow`).
          <span className="tool-line-running">Loading earlier messages…</span>
        )}
      </div>
    </div>
  );
}

/** A read of what's new in the conversation that failed every time it was tried. */
export type NewerMessages = {
  /** Read what's new again. */
  retry: () => void;
};

/**
 * What's new couldn't be read: a reply sent from another tab or by a routine, which only that read
 * brings in. Said in its own words (nothing earlier is missing), and only once the reads tried again
 * by themselves have failed too (`pull` in channel-chat.tsx), with Try again as the last resort.
 *
 * OVER THE BOTTOM OF THE VIEW, AS THE OLDER-PAGE LINE IS OVER ITS TOP, AND FOR THE SAME REASON: it
 * takes no room, so no row moves. Drawn over the composer's column, it took 27 px off the view and
 * moved what the person was reading. Above the button that goes to the newest message.
 */
function NewerMessagesRow({ newer }: { newer: NewerMessages }) {
  return (
    <div
      className="pointer-events-none absolute inset-x-0 bottom-14 z-10 flex justify-center"
      data-newer-messages="failed"
      role="status"
    >
      <div className="pointer-events-auto flex h-8 items-center gap-1 rounded-full border border-border bg-background px-3 text-muted-foreground text-sm shadow-xs">
        <span>Couldn’t load new messages.</span>
        <Button onClick={newer.retry} size="xs" variant="ghost">
          Try again
        </Button>
      </div>
    </div>
  );
}

const EMPTY_QUEUE: readonly QueuedMessage[] = [];
const NO_REFUSALS: ReadonlyMap<string, string> = new Map();
const NO_ARTIFACT_ASKS: ReadonlyMap<string, string> = new Map();
const NO_SURFACES: ReadonlyMap<string, string> = new Map();

/**
 * The design's `#newUpdate`: a 44px target, transparent, with a 34px disc of the message box's glass
 * inside it (its edge, face, top light and shadow), a 17px arrow, and the inset face under the
 * pointer or the keyboard. In forced colours the disc keeps an edge.
 *
 * The glass is the design's tokens: its top light an inset 1px in `glass-light`, its shadow the
 * message box's (`shadow-draft`). The inset face is `card` in the new design (the text colour at
 * 3.2% over the page, tokens/src/redesign.ts), kept apart as what the disc turns to when pressed.
 */
const JUMP_DISC =
  "grid size-11 place-items-center rounded-full border-0 bg-transparent p-0 text-foreground outline-none motion-reduce:transition-none hover:bg-transparent before:absolute before:inset-[5px] before:rounded-full before:border before:border-draft-edge before:bg-glass-base before:shadow-draft before:inset-shadow-2xs before:inset-shadow-glass-light before:content-[''] focus-visible:ring-2 focus-visible:ring-ring forced-colors:before:border-[ButtonText] [&_svg]:relative [&_svg]:size-[17px]";
const JUMP_DISC_PRESSED = "hover:before:bg-card focus-visible:before:bg-card";
const JUMP_TO_LATEST = `${JUMP_DISC} ${JUMP_DISC_PRESSED}`;

/*
 * HELD, NOT INERT, AND PER ROW. A read-only row has to stop every press in it, including ones no
 * code here knows about: an A2UI surface's button sends its action straight to `runAgent`. `inert`
 * on the rows would do that, but it also takes the history out of the accessibility tree, out of
 * find-in-page and out of text selection for as long as it lasts, so a screen reader would get an
 * empty log while the history is on screen. Instead each row catches presses on their way down:
 * a capture handler on the row runs before any handler inside it, and stopping the event there
 * stops React's and the DOM's own listeners below it (React's capture pass runs at the root,
 * before the event reaches its target). React carries an event up its own tree, so a menu a row
 * opened into a portal is held too. The text stays readable and selectable, since selecting is not
 * a click. Links still open: following one changes nothing in the conversation. Nor do the controls
 * that only change what is seen (a table's Full screen, Copy and Download, a picture's Open), which
 * work as anywhere else (`lib/view-only.ts`).
 */
function holdPress(event: React.SyntheticEvent) {
  if (event.target instanceof Element && event.target.closest("a[href]"))
    return;
  if (isViewOnly(event.target)) return;
  event.preventDefault();
  event.stopPropagation();
}

/* Enter and Space are how a key presses a control; any other key, Tab included, still moves. */
function holdPressKey(event: React.KeyboardEvent) {
  if (event.key === "Enter" || event.key === " ") holdPress(event);
}

/* What a read-only row carries; see `holdPress`. */
const READ_ONLY_ROW = {
  onClickCapture: holdPress,
  onKeyDownCapture: holdPressKey,
  onSubmitCapture: holdPress,
} as const;
const LIVE_ROW = {} as const;

/** The person's message a row is part of: a message's attachments row is `<id>:attachments`. */
function personMessageOf(rowId: string): string {
  return rowId.endsWith(":attachments")
    ? rowId.slice(0, -":attachments".length)
    : rowId;
}

/**
 * The `/` commands handed to the transcript, from each command to the skill's name.
 *
 * A string of JSON rather than an object, because message rows are memoised on primitives; see
 * where `ChatTranscript` is drawn. Built by {@link skillLabels}, read back by {@link splitSkillChip}.
 */
export function skillLabels(
  commands: readonly { id: string; name: string }[],
): string {
  return JSON.stringify(
    Object.fromEntries(commands.map((command) => [command.id, command.name])),
  );
}

function readLabels(labels: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(labels || "{}");
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, string>)
      : {};
  } catch {
    return {};
  }
}

/**
 * Split a person's message into the skill they invoked and the rest of what they typed.
 *
 * ONLY A KNOWN COMMAND COUNTS. "/etc/hosts is broken" is a sentence, not a skill, and drawing a chip
 * around it would invent a thing that never happened. The commands come from the same list the `/`
 * menu was built from, so this stays true as skills are granted and revoked.
 *
 * The message carries the command (`/standup`), which never changes; the badge shows the skill's
 * name, as the menu and the composer's chip did.
 *
 * The trigger only opens at the start of a line, so the chip is the first token or there is none.
 */
function splitSkillChip(
  text: string,
  commandLabels: string,
): { chip: string; rest: string } | null {
  const match = /^\/([a-z0-9][a-z0-9-]*)(\s|$)/.exec(text);
  if (!match?.[1]) {
    return null;
  }
  const name = readLabels(commandLabels)[match[1]];
  if (!name) {
    return null;
  }
  return { chip: name, rest: text.slice(match[0].length) };
}

/**
 * The shape of a conversation, while it is still being fetched. Shaped like what is coming rather
 * than like a loading widget, on the same line pitch so the column does not jump when words land.
 */
const RESTORING_ANSWER_LINES = [
  { id: "line-1", width: "w-full" },
  { id: "line-2", width: "w-11/12" },
  { id: "line-3", width: "w-full" },
  { id: "line-4", width: "w-10/12" },
  { id: "line-5", width: "w-11/12" },
  { id: "line-6", width: "w-full" },
  { id: "line-7", width: "w-11/12" },
  { id: "line-8", width: "w-2/3" },
] as const;

export function RestoringTranscript() {
  return (
    // One announcement, with every bar hidden from it: nine empty shapes read aloud is worse.
    <div aria-label="Loading this conversation" role="status">
      <div aria-hidden="true" className="flex justify-end pb-7">
        <Skeleton className="h-10 w-64 rounded-xl bg-foreground/6 motion-reduce:animate-none" />
      </div>
      <div aria-hidden="true" className="flex flex-col gap-3">
        {RESTORING_ANSWER_LINES.map((line) => (
          <Skeleton
            className={`h-4 bg-foreground/6 motion-reduce:animate-none ${line.width}`}
            key={line.id}
          />
        ))}
      </div>
    </div>
  );
}

/**
 * Whether the whole conversation is in view (`conversationFitsInView`), measured again whenever the
 * view's size changes or a row is drawn, grows or goes, at most once a frame. A streamed reply
 * changes its text many times a second; the frame keeps that to one measure per paint.
 */
function useAllInView(
  viewportRef: React.RefObject<HTMLDivElement | null>,
  /** While history loads there is no view yet; it is looked for again once there is. */
  restoring: boolean,
): boolean {
  const [allInView, setAllInView] = useState(false);
  useEffect(() => {
    if (restoring) return;
    const viewport = viewportRef.current;
    const content = viewport?.querySelector<HTMLElement>(
      "[data-slot=message-scroller-content]",
    );
    if (!viewport || !content) return;
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() =>
        setAllInView(conversationFitsInView(content)),
      );
    };
    measure();
    const resized =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
    resized?.observe(viewport);
    resized?.observe(content);
    const changed = new MutationObserver(measure);
    changed.observe(content, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return () => {
      cancelAnimationFrame(frame);
      resized?.disconnect();
      changed.disconnect();
    };
  }, [viewportRef, restoring]);
  return allInView;
}

/**
 * The turn ended and no answer came.
 *
 * In the same slot as `RunStatusLine`, and for the same reason it is there: the person is looking at the
 * bottom of the transcript, immediately under their own message, because that is where the answer
 * was going to appear. Saying so above the composer put the explanation in a different part of the
 * screen from the gap it explains, and left the last thing in the conversation looking unfinished.
 *
 * NOT A MESSAGE, deliberately. It has no id, is never anchored, and is gone the moment the next turn
 * starts. Making it a transcript row would put a sentence into the conversation that nobody said,
 * and the conversation is sent back to the model on the next turn, so the Bot would then read its
 * own obituary as something it had written.
 */
/** Where Escape means something else: a field being typed in, or a menu or dialog it closes. */
const ESCAPE_BELONGS_TO =
  'input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

/**
 * The notice itself, for a screen that draws a send's failure outside this transcript: a group's or a
 * shared conversation's, the same row with the same ways on (lib/channels/unsent.ts).
 */
export { Stopped as TurnEndedNotice };

function Stopped({
  threadId,
  messageId,
  reason,
  onCarryOn,
  onSendUnsent,
  way,
  onStopResume,
  onDismiss,
  notice,
  history = false,
  bringIntoView = false,
}: {
  reason: Failure;
  /**
   * Scrolled into view as it appears: an ending that arrived while the person watched, never one a
   * conversation opened on, nor one under a message the screen was asked to show.
   */
  bringIntoView?: boolean;
  /** A message that never reached the server can be sent again from here. See the transcript's. */
  onSendUnsent?: () => void;
  /** The way on for a message refused for good. See `stoppedWay` on the transcript. */
  way?: React.ReactNode;
  threadId?: string;
  messageId?: string;
  /** Stops a turn that goes on by itself at a usage limit's reset. See the transcript's. */
  onStopResume?: (resumesAt: number) => void;
  /**
   * A later turn got past it: said, with nothing to press. Its way on (Sign in again, Add a model
   * key, Add a card) fixed something that is already fixed. See `gotPast` in the transcript.
   */
  history?: boolean;
  /** A turn cut off part way can be carried on from here. See `onCarryOn` on the transcript. */
  onCarryOn?: () => void;
  /** Puts the notice down. See `onDismissStopped` on the transcript. */
  onDismiss?: () => void;
  /** More about why, drawn under it. See `stoppedNotice` on the transcript. */
  notice?: React.ReactNode;
}) {
  /*
   * OpenBot holding off (a move, or the organization's database briefly out of reach) is no failure:
   * the server's sentence in muted words, a clock in place of the warning, and nothing to press.
   */
  const held = isHeld(reason);
  /*
   * A TURN THAT GOES ON BY ITSELF AT A USAGE LIMIT'S RESET says when, as Claude Code does ("Usage
   * limit reached · Continuing automatically at 3:45pm", code.claude.com/docs/en/interactive-mode):
   * a clock in muted ink, nothing to carry on by hand, and Stop for a person who doesn't want it to.
   * Past that time it is said as the limit it was, until the turn the server takes up replaces it.
   */
  const resumesAt = (reason as TurnEnding).resumesAt;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (resumesAt === undefined) return;
    const left = resumesAt - Date.now();
    if (left <= 0) return;
    const timer = setTimeout(() => setNow(Date.now()), left);
    return () => clearTimeout(timer);
  }, [resumesAt]);
  const resumes =
    !held && !history && resumesAt !== undefined && resumesAt > now;
  /*
   * WHAT KIND OF ENDING IT WAS, said the same way for every Bot: the run failed, the model declined
   * to answer, or the run was stopped. A refusal reads as the model declining, never as a fault in
   * OpenBot; a stop is no failure at all, so it is said quietly, as a status, with no warning.
   */
  const ending: "failed" | "declined" | "stopped" | "held" | "resumes" = held
    ? "held"
    : resumes
      ? "resumes"
      : ((reason as TurnEnding).ending ?? "failed");
  const quiet = ending === "held" || ending === "stopped" || resumes;
  /*
   * A card under the row that says the row's own sentence, with its way on, takes the row's place
   * while it is drawn (stopped-row.tsx): the stopped AI connection's card is the refusal itself.
   */
  const [taken, setTaken] = useState(false);
  const line =
    resumes && resumesAt !== undefined
      ? continuesAtLine(resumesAt, now)
      : failureSaid(reason);
  const details = (reason as TurnEnding).details ? (
    <details className="group" data-testid="transcript-stopped-details">
      <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded-md text-muted-foreground text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        Details
        <IconChevronDown
          aria-hidden
          className="size-3 transition-transform group-open:rotate-180 motion-reduce:transition-none"
        />
      </summary>
      <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground text-xs">
        {(reason as TurnEnding).details}
      </p>
    </details>
  ) : null;
  // The turn's own way on, which the card that takes the row's place draws too.
  const ways =
    held || history ? null : resumes ? (
      onStopResume && resumesAt !== undefined ? (
        <Button
          onClick={() => onStopResume(resumesAt)}
          size="sm"
          variant="outline"
        >
          Stop
        </Button>
      ) : null
    ) : onSendUnsent ? (
      <Button onClick={onSendUnsent} size="sm" variant="outline">
        Try again
      </Button>
    ) : onCarryOn ? (
      <>
        <Button onClick={onCarryOn} size="sm" variant="outline">
          Continue
        </Button>
        <ChatReportAction
          kind="stopped"
          threadId={threadId}
          messageId={messageId}
          reason={reason.message}
        />
      </>
    ) : (
      (way ?? null)
    );
  const slot: StoppedRowSlot = {
    said: reason.message,
    kind: (reason as TurnEnding).refusalKind,
    line,
    details,
    ways,
    take: setTaken,
    onDismiss,
  };
  /*
   * Escape puts it down too, as it does a dialog: from its own buttons, or with nothing in
   * particular focused. Not from a field being typed in, nor from a menu or a dialog open over the
   * conversation, where Escape closes that.
   */
  useEffect(() => {
    if (!onDismiss) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const at = event.target instanceof Element ? event.target : null;
      if (at?.closest(ESCAPE_BELONGS_TO)) return;
      onDismiss();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onDismiss]);
  /*
   * The app's notice: one outlined row, its icon in the media tile, the sentence in the foreground
   * where it reads as words rather than as an error code in red, and the one way on beside it (on a
   * phone, under it). Drawn as plain red text it read as a fault in the screen, not as something the
   * person could act on.
   */
  /*
   * SEEN, WHEREVER THE TRANSCRIPT WAS LEFT. A send that failed says so here, under the person's
   * message, and the person is looking at the box. Seen in real use, in WebKit: the transcript had
   * scrolled the new turn up out of the window as it aligned it, and "your message wasn't sent" sat
   * above the dock, out of view, over an empty box. So an ending that arrives is scrolled into view
   * (the least it takes: nothing moves when it shows already), as Claude says "Your previous message
   * wasn't sent" with Resend where the person is looking.
   */
  const rowRef = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new ending under the same row is brought into view again.
  useEffect(() => {
    if (!bringIntoView || taken) return;
    rowRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [bringIntoView, taken, reason.message]);
  const row = (
    <Item
      ref={rowRef}
      aria-label="How the turn ended"
      className="w-full bg-card"
      data-ending={ending}
      data-held={held ? "" : undefined}
      data-testid="transcript-stopped"
      role="group"
      size="sm"
      variant="outline"
    >
      <ItemMedia variant="icon">
        {ending === "held" || ending === "resumes" ? (
          <IconClock className="text-muted-foreground" />
        ) : ending === "stopped" ? (
          <IconPlayerStop className="text-muted-foreground" />
        ) : ending === "declined" ? (
          <IconShieldExclamation className="text-muted-foreground" />
        ) : (
          <IconAlertTriangle className="text-destructive" />
        )}
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemDescription
          className="line-clamp-none text-foreground text-sm"
          role={quiet ? "status" : "alert"}
        >
          {line}
        </ItemDescription>
        {/*
         * WHAT THE BOT ITSELF SAID, collapsed under OpenBot's sentence (`RunFailure.details`). The
         * sentence names the Bot and says what happened; a Bot's own message may be the Bot talking
         * to the person, so it is kept, behind "Details", as the transcript keeps a goal's whole
         * message.
         */}
        {details}
      </ItemContent>
      {/*
       * Nothing drawn when there is no way on: the actions below render nothing then. On a phone
       * the way on drops to a line of its own, after Dismiss, which stays beside the sentence.
       */}
      <ItemActions className="empty:hidden max-sm:order-last max-sm:basis-full">
        {ways ??
          (held || history || resumes ? null : (
            <>
              {/* A run refused because the organization needs a card is answered where it was refused. */}
              <AddCardButton />
              {/* And one with no model key, for an admin who can add it. */}
              <AddModelKeyLink reason={reason.message} />
            </>
          ))}
      </ItemActions>
      {/*
       * FOUND IN A USER STUDY ON OPENBOT CLOUD, 2026-12-01: the person tried to dismiss this notice
       * and couldn't, because nothing here did. Dismiss puts it down for this turn; typing to the
       * Bot still carries on.
       */}
      {onDismiss ? (
        <Button
          aria-label="Dismiss"
          className="-mr-1"
          onClick={onDismiss}
          size="icon-sm"
          title="Dismiss"
          variant="ghost"
        >
          <IconX />
        </Button>
      ) : null}
    </Item>
  );
  return notice ? (
    <div className="flex w-full flex-col items-start gap-2">
      {taken ? null : row}
      <StoppedRowContext.Provider value={slot}>
        {notice}
      </StoppedRowContext.Provider>
    </div>
  ) : (
    row
  );
}

/**
 * OpenBot's note under the answer of a turn it stopped (`isRunGuardNotice`): the Bot went round in
 * circles, or a run nobody watches reached its step ceiling. The words are the server's, stored in
 * the conversation, so the note is the same after a reload.
 *
 * FOUND LOOKING AT IT IN THE PRODUCT, 2026-12-09: drawn as text, it ran straight on from the Bot's
 * answer, as one more paragraph of the Bot's reply under its Copy. Nothing showed the person that
 * OpenBot, not the Bot, had stopped the turn. The leading agents put such a stop in a notice of the
 * app's own beside the agent's answer: Cursor's "stopped the agent after 25 tool calls" with its
 * Resume, Gemini CLI's loop-detection prompt, GitHub Copilot CLI's session-limit prompt.
 *
 * The app's notice, as `Stopped` draws it: one outlined row, its icon in the media tile, the sentence
 * in the foreground. A raised hand in muted ink, not the warning in red: nothing failed, the answer
 * is above, and the way on is the composer the note names. (A stop square in its tile read as a
 * checkbox.)
 *
 * CONTINUE, AS THE LEADERS OFFER IT AT A LIMIT. Claude's "Claude reached its tool-use limit for this
 * turn." comes with Continue (platform.claude.com/docs/en/build-with-claude/handling-stop-reasons,
 * `pause_turn`), Cursor's 25-call stop with its resume, ChatGPT's cut-off answer with Continue
 * generating. The note already says a reply carries the work on; Continue is that reply in one
 * press, sent as the person, as Continue is for a cut-off turn, so any Bot, built-in or connected
 * over plain AG-UI, picks the work up from what it did.
 */
function RunGuardNotice({
  text,
  onContinue,
}: {
  text: string;
  /** Sends the reply that carries the stopped work on. Absent on an older stop, or while busy. */
  onContinue?: () => void;
}) {
  return (
    <Item
      aria-label="Note from OpenBot"
      className="w-full bg-card"
      data-testid="run-guard-notice"
      role="note"
      size="sm"
      variant="outline"
    >
      <ItemMedia variant="icon">
        <IconHandStop className="text-muted-foreground" />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemDescription className="line-clamp-none text-foreground text-sm">
          {text}
        </ItemDescription>
      </ItemContent>
      {onContinue ? (
        // On a phone the button drops to a line of its own, as Continue's does.
        <ItemActions className="max-sm:order-last max-sm:basis-full">
          <Button onClick={onContinue} size="sm" variant="outline">
            Continue
          </Button>
        </ItemActions>
      ) : null}
    </Item>
  );
}

/**
 * Where each thing a run said before the Bot spoke (a model switch, parts that didn't load) is drawn:
 * above the first row that came after it, a turn's words or its first call. One note per thing said,
 * though its ids name both a message and the calls in it.
 */
function placedAbove<T extends object>(
  items: readonly TranscriptItem[],
  saidBy: ReadonlyMap<string, T>,
): Map<string, T> {
  const above = new Map<string, T>();
  if (saidBy.size === 0) return above;
  const placed = new Set<T>();
  const said = (id: string | undefined) =>
    id === undefined ? undefined : saidBy.get(id);
  for (const item of items) {
    const step =
      item.kind === "tools"
        ? item.steps[0]
        : item.kind === "tool"
          ? item
          : undefined;
    const note =
      item.kind === "text" && item.role === "assistant"
        ? said(item.id)
        : step
          ? (said(step.toolCall.id) ?? said(step.messageId))
          : undefined;
    if (!note || placed.has(note)) continue;
    placed.add(note);
    above.set(item.id, note);
  }
  return above;
}

/**
 * A file staged on the composer, described the way a sent one is.
 *
 * So that a parked message draws the SAME tiles the turn will draw once it runs, rather than a
 * second rendering of an attachment that has to be kept in step with this one. The composer's
 * `onUpload` has already put the row on the server and handed back its url — `canSendDraft` refuses
 * to send, and therefore to park, anything still uploading — so there is always something to point
 * at by the time one of these reaches here.
 *
 * Anything that is not a picture becomes a document tile, which is what the sent row does with the
 * modalities it has no preview for: a card naming the file is the honest drawing of "this came
 * along", and the alternative is a broken thumbnail.
 *
 * WHICH ONES ARE PICTURES IS ASKED OF THE SERVER'S ANSWER, NOT OF `attachment.type`, and this is
 * the one surface in the browser where that answer is actually in hand. `attachment.type` is the
 * SDK's `getModalityFromMimeType(file.type)` from before the upload, never revisited when the
 * upload replies; `attachment.source.mimeType` is what OUR `onUpload` put there, and that is
 * `body.mimeType` — the type the server earned from `sniffMimeType` over the bytes
 * (`composer/attachments.ts`). A PNG the browser called `text/plain` has `type: "document"` and
 * `source.mimeType: "image/png"`, and this used to draw a grey card over it.
 *
 * A PARKED MESSAGE HOLDS THE LIVE `Attachment`, WHICH IS WHY THIS CAN BE PUT RIGHT AND THE SENT ROW
 * CANNOT. `QueuedMessage.attachments` is `Attachment[]` — the staged object itself, source and all
 * — whereas a sent turn has been through `toAttachmentPart` (`channel-chat.tsx`), which rebuilds
 * the source as `{ type: "url", value }` and drops the `mimeType` on the floor. So the two tiles
 * genuinely can disagree for as long as that line stands: a mislabelled picture draws correctly
 * here and reverts to a file card the moment the turn runs.
 *
 * That flip is a real cost and it is still the right way round. It is the symptom of the missing
 * line rather than a reason to keep this tile wrong on purpose, and the alternative — throwing away
 * an answer we hold so that both surfaces are wrong together — is the kind of consistency that
 * hides the defect instead of paying it down. `attachmentModality` is shared with the sent path
 * precisely so that fixing the source there needs no second change here.
 */
function parkedTiles(attachments: readonly Attachment[]): SentAttachment[] {
  return attachments.map((attachment) => {
    const attachmentId = (attachment.metadata as { attachmentId?: unknown })
      ?.attachmentId;
    /*
     * Narrowed rather than read straight through, for the reason the sent path narrows the same
     * field: `Attachment["source"]` is a union whose `data` member REQUIRES `mimeType` and whose
     * `url` member does not, and a `data` source here carries `file.type` — the browser's claim,
     * which is the very thing this is refusing to trust. Only a url source has been near the
     * server. A staged attachment still uploading is exactly that case (`{ type: "data", value: "",
     * mimeType: file.type }`), and while `canSendDraft` refuses to park one, this costs nothing and
     * means the guard does not depend on that staying true.
     */
    const { source } = attachment;
    const mimeType =
      source.type === "url" && source.mimeType ? source.mimeType : undefined;

    return {
      id: attachment.id,
      attachmentId:
        typeof attachmentId === "string" ? attachmentId : attachment.id,
      url: source.value,
      ...(attachment.filename ? { filename: attachment.filename } : {}),
      modality: attachmentModality(attachment.type, mimeType),
      ...(typeof attachment.size === "number"
        ? { sizeBytes: attachment.size }
        : {}),
      ...(mimeType ? { mimeType } : {}),
    };
  });
}

/** What a parked message is called, for somebody who cannot see it: its words, or else its files. */
function describeParked(
  text: string,
  files: readonly SentAttachment[],
): string {
  if (text) {
    return text;
  }
  const named = files
    .map((file) => file.filename)
    .filter((filename) => filename !== undefined);

  return named.length > 0 ? named.join(", ") : "attachment";
}

/** Queued and sent words keep the same alignment and wrapping as a turn starts. */
function PersonWords({
  redesign,
  queued = false,
  children,
}: {
  redesign: boolean;
  queued?: boolean;
  children: ReactNode;
}) {
  return (
    <Bubble
      align="end"
      className={cn(queued && "opacity-60", redesign && SENT_BUBBLE.wrap)}
      variant={redesign ? null : "muted"}
    >
      <BubbleContent
        className={cn(
          (!queued || redesign) &&
            "text-(length:--text-conversation)/(--text-conversation--line-height)",
          redesign && SENT_BUBBLE.content,
        )}
      >
        {children}
      </BubbleContent>
    </Bubble>
  );
}

/**
 * Something the person said while the Bot was working, waiting its turn.
 *
 * IT IS DRAWN AS THEIR MESSAGE, NOT AS A NOTICE ABOUT ONE. The whole point of letting somebody type
 * mid-turn is that they can see their words landed, and a status line saying "1 message queued"
 * does not do that — they would still be wondering whether the sentence they typed is the sentence
 * that will run. So it is the same message, in the same column, with the same wrapping, and only two
 * things say it has not run yet: it is faded, and it says so underneath.
 *
 * The footer carries the taking-back too, because that is where the reader's eye already is once
 * they have decided this was a mistake, and because a control on the bubble itself would have to
 * hover over the words it is offering to delete.
 */
function Queued({
  attachments,
  next,
  text,
  onRemove,
  onSendNow,
  correctionTo,
}: {
  /**
   * The message it corrects, sent just before and not confirmed by the server yet (R14): named
   * above the footer, a way back to it, and until the server confirms it, a note that the earlier
   * words can still apply.
   */
  correctionTo?: Unconfirmed;
  attachments: readonly Attachment[];
  /** Send now was pressed: the turn is stopping, and this goes the moment it ends. */
  next: boolean;
  text: string;
  onRemove?: (() => void) | undefined;
  onSendNow?: (() => void) | undefined;
}) {
  /*
   * THE FILES COME WITH IT, and until they did they were on NO SURFACE IN THE APP AT ALL. Parking
   * consumes the draft, so the composer's strip empties in the same beat this line appears; drawing
   * only `text` meant somebody who attached a screenshot mid-turn watched it vanish from the
   * composer and never show up anywhere else. Same tiles as a sent turn, in the same order —
   * pictures above the words — because this IS their message, just not yet run.
   */
  const files = parkedTiles(attachments);
  const redesign = useRedesign();
  const mentionable = useContext(MentionableContext);

  return (
    <MessageRow align="end">
      <MessageContent>
        {files.length > 0 ? (
          <AttachmentTiles attachments={files} className="opacity-60" />
        ) : null}
        {/*
         * NO WORDS, NO BUBBLE. A screenshot pasted mid-turn with nothing typed is the ordinary way
         * this gets used, and it drew an empty muted bubble above the footer — which reads as a
         * message sent by mistake rather than as a file waiting its turn.
         */}
        {text ? (
          <PersonWords redesign={redesign} queued>
            <span className="whitespace-pre-wrap">
              <MentionText mentionable={mentionable} text={text} />
            </span>
          </PersonWords>
        ) : null}
        {correctionTo ? (
          <div
            className="flex max-w-full flex-col items-end gap-0.5 text-end text-muted-foreground text-xs"
            data-slot="correction-to"
          >
            <span className="flex min-w-0 max-w-full items-center gap-1">
              <IconCornerDownLeft aria-hidden className="size-3.5 shrink-0" />
              <span className="shrink-0">Correction to:</span>
              <button
                className="min-w-0 truncate underline decoration-border underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring"
                onClick={() =>
                  document
                    .querySelector(
                      `[data-message-id="${CSS.escape(correctionTo.id)}"]`,
                    )
                    ?.scrollIntoView({ block: "center" })
                }
                type="button"
              >
                {correctionTo.words || "your last message"}
              </button>
            </span>
            <span data-slot="correction-note">
              Not confirmed yet. Your earlier message can still apply until the
              Bot reads this.
            </span>
          </div>
        ) : null}
        <MessageFooter>
          {/*
           * `status` rather than `alert`, matching the thinking line: a person who has just chosen
           * to queue something is not being interrupted by the news that it is queued.
           */}
          <span role="status">{next ? "Up next" : "Queued"}</span>
          {/*
           * SEND NOW, BESIDE REMOVE AND DRAWN THE SAME WAY: the two things a person can do with a
           * message that is waiting. Named after the sentence it sends, as Remove is, so three of
           * them in a row are told apart by a screen reader. Gone once pressed, while the turn
           * stops: the status says what happens next.
           */}
          {onSendNow && !next ? (
            <button
              aria-label={`Send queued message now: ${describeParked(text, files)}`}
              className="ml-2 underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
              onClick={onSendNow}
              type="button"
            >
              Send now
            </button>
          ) : null}
          {onRemove ? (
            <button
              /*
               * The sentence it deletes, in the name. Three parked corrections put three buttons
               * called "Remove" in a row, and somebody reading by name alone is told what they can
               * do and nothing about which one it would happen to. The visible word stays short
               * because the bubble it sits under is the answer for everybody who can see it.
               *
               * With no sentence to name it by, the FILES are what it deletes — see
               * `describeParked`. An attachment-only message named the label after an empty string
               * and read as "Remove queued message:", which is the same nothing three times over.
               */
              aria-label={`Remove queued message: ${describeParked(text, files)}`}
              className="ml-2 underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
              onClick={onRemove}
              type="button"
            >
              Remove
            </button>
          ) : null}
        </MessageFooter>
      </MessageContent>
    </MessageRow>
  );
}

/**
 * Put the newest queued message where the person who just typed it can see it.
 *
 * WITHOUT THIS THE AFFORDANCE IS INVISIBLE EXACTLY WHEN IT MATTERS. The scroller holds its anchor on
 * the turn being answered rather than following the bottom, so during a long streamed answer the
 * transcript sits a screen or so above the end — and a line appended below it lands off screen.
 * Measured at the point somebody would actually use this: eighty-odd pixels under the fold, with
 * the composer emptying at the same moment. They would have watched their correction vanish.
 *
 * Keyed on the newest queued id rather than on the list, so it does not fire again for every chunk
 * of the answer still streaming above it. It does fire when the bottom-most queued line is taken
 * back, which is a scroll nobody asked for and which lands on the end of the conversation anyway,
 * and it stays quiet on a drain, when the id goes to null.
 *
 * IT COSTS THE ANCHOR, AND THAT IS THE PRICE OF THE SCROLL RATHER THAN A SIDE EFFECT OF IT.
 * `scrollToEnd` drops whatever turn the scroller was holding its position against and starts
 * following the bottom instead, so the rest of that answer streams past under the reader rather
 * than staying put beneath the question. Somebody who has just typed at the bottom of the
 * conversation has asked to be at the bottom of the conversation, so following it is the reading
 * they chose; but they chose it for the whole turn and not only for the moment, and the button
 * back to the anchored view is the scroller's own, not ours to restore.
 *
 * Rendering nothing and living inside the provider is what buys access to the scroller at all; the
 * alternative is threading a ref out through three components with no other reason to know a
 * scroller exists.
 */
/**
 * While the reader is scrolled up, the transcript fades out under the scroll-to-latest button, so
 * the button never sits on text.
 *
 * The scroller's own fade is the height of a few lines, and the button stood on the half of it
 * that was still readable: card text like "Taken over and handed back" showed through behind it
 * (long-tasks screenshots, 2026-11-27, at every width). Here the fade is taller, and the bottom half
 * of it, where the button is, is fully clear. A mask rather than a band of colour, so it is right on
 * every background, theme and skin.
 *
 * Only while there is more below, which is when the button shows. The fade grows in as the reader
 * scrolls away from the end and is gone at it (`scroll-fade-b`); where a browser can't drive it by
 * scrolling, it would otherwise stay over the last message.
 */
const UNDER_BUTTON_FADE = {
  "--scroll-fade-b-size": "calc(var(--spacing) * 24)",
  "--scroll-fade-mask":
    "linear-gradient(to bottom, #000 0, #000 calc(100% - var(--scroll-fade-b, 0px)), transparent calc(100% - var(--scroll-fade-b, 0px) / 2), transparent 100%)",
} as CSSProperties;

/*
 * AT THE END, AND FOLLOWING IT, THE BROWSER'S OWN SCROLL ANCHORING IS OFF. Anchoring keeps the row at
 * the top of the view where it is when what is above it moves, which is right for a reader holding a
 * place and wrong for one at the newest message. WebKit has anchoring now (Safari 27, and the WebKit
 * Playwright drives), and on the real product it moved a long conversation that had just opened at
 * its end 2 to 6 px back up in half the openings, a frame at a time, with no row changing size (the
 * newest rows were still rising 6 px into place, `history-arrive`) and so nothing to send the scroller
 * back to the end. With anchoring off there, every opening stayed at the end. Following the end is the
 * scroller's job, so the browser stays out of it there; anywhere else anchoring stays on and helps
 * hold the reader's place.
 */
const AT_THE_END: CSSProperties = { overflowAnchor: "none" };

function TranscriptViewport({
  style,
  ref,
  ...props
}: ComponentProps<typeof MessageScrollerViewport> & {
  "data-following"?: boolean;
}) {
  const more = useMessageScrollerScrollable().end;
  const atTheEnd = props["data-following"] === true && !more;
  // The messages are where the new design's "Skip to messages" goes (redesign-shell/skip-links.tsx).
  const viewport = useRef<HTMLDivElement | null>(null);
  useSkipTarget("messages", true, () =>
    viewport.current?.focus({ preventScroll: true }),
  );
  const both = useCallback(
    (element: HTMLDivElement | null) => {
      viewport.current = element;
      if (typeof ref === "function") ref(element);
      else if (ref) ref.current = element;
    },
    [ref],
  );
  return (
    <MessageScrollerViewport
      {...props}
      ref={both}
      style={
        more
          ? { ...style, ...UNDER_BUTTON_FADE }
          : atTheEnd
            ? { ...style, ...AT_THE_END }
            : style
      }
    />
  );
}

function ScrollNewestQueuedIntoView({
  newest,
  onQueued,
}: {
  newest: string | null;
  onQueued: () => void;
}) {
  useEffect(() => {
    if (newest === null) {
      return;
    }
    // Through the follow state, so the view is told to follow before it is sent to the end.
    onQueued();
  }, [newest, onQueued]);

  return null;
}

/**
 * How many of the newest rows render in when a conversation opens, and how far apart.
 *
 * The view has already landed at the bottom before the first paint, so these are the rows on
 * screen; the stagger runs top of the screen first, newest last. Short on purpose: eight rows 30ms
 * apart is a little over 200ms before the last one starts, which reads as the conversation
 * appearing rather than as it loading. Older rows, above the fold, are simply there.
 */
const OPENING_STAGGER_COUNT = 8;
const OPENING_STAGGER_MS = 30;

/**
 * The opening stagger, decided once from the rows present when the conversation opens.
 *
 * Applied as a CSS animation on the scroller's row wrapper, not on the memoised row inside it: the
 * row's props stay the same and a streaming answer can never replay it, and a transform composites
 * without moving the layout box the scroller just landed on. Exported for its tests.
 */
export function openingStagger(ids: readonly string[]): Map<string, string> {
  const start = Math.max(0, ids.length - OPENING_STAGGER_COUNT);
  return new Map(
    ids
      .slice(start)
      .map((id, index) => [id, `${index * OPENING_STAGGER_MS}ms`] as const),
  );
}

/** Where a turn jumped to from the rail sits below the top of the view. */
const TURN_INSET_PX = 24;

/**
 * Since when a row mounting now is arriving live, rather than having been there when the
 * conversation opened: null while it is not.
 *
 * A ref, not state: it is read once, at a row's first render, and setting it must not re-render
 * anything. `ArrivalsLive` provides a fresh one with the scroller, so it is null for the commit that
 * mounts the whole history and set to the time in the effect after it; every row mounted from then
 * on is something that arrived while the person was here. The time is for a row that can say when
 * what it shows happened (see `useArrivedLive`).
 */
const ArrivalsLiveContext = createContext<React.RefObject<
  number | null
> | null>(null);

/*
 * For rows drawn later but older than everything on screen: an earlier page added above as the
 * reader scrolls up (`useTranscriptPages`). They are history, so they draw at rest.
 */
const AT_REST: React.RefObject<number | null> = { current: null };

function ArrivalsLive({
  children,
  hasConnector,
}: {
  children: React.ReactNode;
  hasConnector: boolean;
}) {
  const live = useRef<number | null>(null);
  useEffect(() => {
    live.current = Date.now();
  }, []);
  return (
    <ArrivalsLiveContext.Provider value={live}>
      <ActivityAppMarks needed={hasConnector}>{children}</ActivityAppMarks>
    </ArrivalsLiveContext.Provider>
  );
}

/**
 * Whether this row arrived while the conversation was open, decided once at its first render (see
 * `ArrivalsLiveContext`), so a reply streaming into it can never change the answer.
 *
 * `happenedAt` is for a row that is late rather than new: a voice chat from before the conversation
 * opened, when the voice service answered after the conversation was already showing. It mounts
 * among rows on screen but is history, and draws at rest.
 */
function useArrivedLive(happenedAt?: string): boolean {
  const liveRef = useContext(ArrivalsLiveContext);
  // Drawn when the fold it is in was opened: history, at rest (`DrawnWhenOpened`).
  const drawnWhenOpened = useContext(DrawnWhenOpened);
  const [live] = useState(() => {
    if (drawnWhenOpened) return false;
    if (liveRef === null) return true;
    const since = liveRef.current;
    if (since === null) return false;
    return happenedAt === undefined || !(Date.parse(happenedAt) < since);
  });
  return live;
}

/**
 * How Streamdown draws a Bot's message, decided once when the message mounts. History is finished
 * text and takes the static renderer, which does no repair of half-written markdown; anything that
 * arrived live, or was still streaming when the conversation opened, takes the streaming one and
 * keeps it after it finishes, so the renderer never changes under the reader. Exported for its test.
 */
export function messageMode(
  live: boolean,
  streaming: boolean,
): "static" | "streaming" {
  return live || streaming ? "streaming" : "static";
}

/**
 * A turn arriving in the transcript.
 *
 * WHY IT ANIMATES AT ALL: a message currently pops into existence at full opacity, and the eye has
 * nothing to follow from the composer to the transcript. This bridges that, and nothing more — it
 * is not decoration on something the reader is trying to read.
 *
 * IT RUNS ONCE, ON MOUNT. `initial`/`animate` fire when the element mounts, and the memoised parents
 * mean a streaming answer re-renders without remounting — so the fade plays when the message first
 * appears and never again while its text is still arriving. Animating per chunk would strobe.
 *
 * TRANSFORM AND OPACITY ONLY, so the scroller can still measure. `MessageScroller` sizes items and
 * places its anchor and spacer from layout; a transform is composited and changes no layout box, so
 * a message can fade in without moving the thing the scroller just measured.
 *
 * The full transform string rather than motion's `y` shorthand: the shorthand is not hardware
 * accelerated and drops frames exactly when the main thread is busy, which here is while a reply is
 * streaming.
 *
 * ONLY FOR WHAT ARRIVES WHILE THE CONVERSATION IS OPEN. A row mounted with the history draws at
 * rest here and takes the opening stagger instead (`openingStagger`); `ArrivalsLiveContext` says
 * which is which, decided once at the row's first render so a streaming answer can never replay it.
 */
function Arriving({
  children,
  happenedAt,
}: {
  children: React.ReactNode;
  /** When what the row shows happened, if it can say; see `useArrivedLive`. */
  happenedAt?: string;
}) {
  const shouldReduceMotion = useReducedMotion();
  const live = useArrivedLive(happenedAt);

  return (
    <motion.div
      animate={{ opacity: 1, transform: "translateY(0px)" }}
      /*
       * `data-slot` IS LOAD-BEARING, NOT DECORATION. `MessageContent` right-aligns a person's own
       * message with `group-data-[align=end]/message:*:data-slot:self-end` — a selector that reaches
       * DIRECT CHILDREN CARRYING A data-slot. Wrapping the bubble in a plain div made this the direct
       * child, the selector matched nothing, and every message a person sent quietly moved to the
       * left column and read as though the Bot had said it.
       */
      data-slot="message-arriving"
      /*
       * FULL WIDTH, AND A FLEX COLUMN, because that is what it displaced. `Bubble` is
       * `w-fit max-w-[80%]` and aligns itself with `group-data-[align=end]/message:self-end`. Both
       * need the parent this wrapper replaced: against a shrink-to-fit box the 80% resolves against
       * the bubble's own width and short messages wrap for no reason, and `self-end` does nothing at
       * all outside a flex container.
       */
      className="flex w-full flex-col"
      initial={
        live
          ? {
              opacity: 0,
              // Reduced motion keeps the fade and drops the movement: gentler, not absent.
              transform: shouldReduceMotion ? "none" : "translateY(8px)",
            }
          : false
      }
      transition={{
        duration: ENTRANCE_SECONDS,
        ease: EASE_OUT,
      }}
    >
      {children}
    </motion.div>
  );
}

/**
 * A turn a schedule asked for, drawn as the event it is.
 *
 * The frame around a firing is addressed to the model — see `shared/routine-firing.ts` — and it
 * reached the transcript wearing `role: "user"`, which drew it as a muted bubble on the right, in
 * the exact style of something the person typed. Somebody reading back through a channel found
 * three sentences of instructions to a model in their own voice, telling their Bot what it may not
 * do. For a product whose whole claim is that a Bot is a coworker you can hold to account, a record
 * that misattributes who said what is the one thing it cannot afford.
 *
 * So: start-aligned and muted, because this is not the person speaking; the clock, because that is
 * what a routine already is everywhere else in the app; and the instruction ALONE, because that is
 * the part a person wrote and the only part addressed to them.
 */
function RoutineFiring({
  instruction,
  refused = false,
}: {
  instruction: string;
  /** Refused before it ran (its notice is under it): it didn't run, so it doesn't say it did. */
  refused?: boolean;
}) {
  const responsibility = readResponsibilityTurn(instruction);
  if (responsibility) {
    return <ResponsibilityFiring raw={instruction} turn={responsibility} />;
  }
  return (
    <div className="flex min-w-0 items-baseline gap-2 text-muted-foreground text-sm">
      <IconClock aria-hidden className="size-4 shrink-0 translate-y-0.5" />
      <span className="min-w-0">
        <span className="font-medium">
          {refused ? "Routine didn't run." : "Routine ran."}
        </span>{" "}
        <span className="whitespace-pre-wrap break-words">{instruction}</span>
      </span>
    </div>
  );
}

/**
 * A check-in the person is watching, drawn as the event it is: a Bot looking across their apps and
 * Bots for what needs them, such as a Chief of Staff's first look right after it was set up.
 *
 * Its message is the server's frame and the check-in's instruction (`shared/live-check-in.ts`), both
 * addressed to the model. Drawn as the person's bubble, they would read as something the person told
 * their Bot. So, as a routine firing is drawn: start-aligned and muted, with Proactivity's radar, and
 * none of the instruction, which nobody here wrote. What it found follows as the Bot's own reply.
 */
function LiveCheckIn({ refused = false }: { refused?: boolean }) {
  return (
    <div
      className="flex min-w-0 items-baseline gap-2 text-muted-foreground text-sm"
      data-slot="live-check-in"
    >
      <IconRadar aria-hidden className="size-4 shrink-0 translate-y-0.5" />
      <span className="min-w-0 font-medium">
        {refused
          ? "Couldn't look for what needs you."
          : "Looking across your connectors and Bots for what needs you."}
      </span>
    </div>
  );
}

/**
 * A conversation begun from the person's reply on an item's own page (docs/proactivity.md, "Your
 * Tasks list"): it opens as the page did, with the item as its Bot's message, then the reply in the
 * person's own words, which they typed or picked there. The item is read again by its id; until it
 * arrives, its title stands in for its words.
 */
function ItemReplyOrigin({
  origin,
}: {
  origin: Extract<TurnOrigin, { kind: "item" }>;
}) {
  const item = useQuery(checkInItemQueryOptions(origin.itemId));
  const roster = useQuery(agentListQueryOptions());
  // Named by the one rule every screen names a Bot by: the checks across Bots, never the coordinator's.
  const listed = useListedBot();
  const botId = item.data ? (item.data.replyBotId ?? item.data.botId) : null;
  const own =
    botId &&
    (roster.data?.find((bot) => bot.id === botId)?.name ??
      item.data?.originBots?.find((bot) => bot.id === botId)?.name);
  const name = (botId && own && listed.from(botId, own)) || "Your Bot";
  return (
    <div
      className="flex flex-col gap-3"
      data-kind="item"
      data-slot="turn-origin"
    >
      {item.data ? (
        <ItemMessage item={item.data} name={name} />
      ) : (
        <p className="text-muted-foreground text-sm">{origin.title}</p>
      )}
      <div className="flex justify-end">
        <p
          className="max-w-[80%] rounded-xl bg-muted px-3 py-2 text-sm [overflow-wrap:anywhere]"
          data-slot="turn-origin-reply"
        >
          {origin.reply}
        </p>
      </div>
    </div>
  );
}

/**
 * What started a turn nobody typed, drawn as the event it is (`shared/turn-origin.ts`): the item the
 * person pressed Work on it on, the routine that ran, the task their Bot handed off, what another Bot
 * asked for on their behalf, a follow-up or a goal. The Bot was sent its instruction, and the
 * conversation never shows that in the person's name (David, 2026-12-08). So this line says what
 * happened, start-aligned and muted like a routine's firing, and the Bot's own words follow it.
 *
 * The item is the app's own outlined row (Item, xs), with Proactivity's radar as its card has, so it
 * reads as the item and never as a message. In the narrow column it goes under the label.
 */
function TurnOriginLine({ origin }: { origin: TurnOrigin }) {
  /*
   * In the new design, the request a Bot sent to start a task, or passed on, is the design's message
   * "sent by {Bot}" (`SentByBot`): on the person's side in the sent tint, the Bot's orb and name
   * under it, so it reads as the Bot's and never as the person's. Only where the task names its Bot.
   */
  const redesign = useRedesign();
  // Something a Bot found, worked on: the design's finding subthread (`FindingOrigin`).
  if (redesign && origin.kind === "item")
    return <FindingOrigin origin={origin} />;
  if (
    redesign &&
    (origin.kind === "task" || origin.kind === "passed-on") &&
    origin.taskId
  )
    return (
      <TaskSentByBot
        taskId={origin.taskId}
        text={origin.kind === "task" ? origin.title : origin.message}
      />
    );
  switch (origin.kind) {
    case "routine":
      return <RoutineFiring instruction={origin.instruction} />;
    case "item":
      // Begun from the person's reply on the item's own page: the item as the page showed it.
      if (origin.reply) return <ItemReplyOrigin origin={origin} />;
      return (
        <OriginWithChip
          icon={IconRadar}
          kind="item"
          label="You asked it to work on"
          text={origin.title}
        />
      );
    case "task":
      return (
        <OriginWithChip
          icon={IconCornerDownRight}
          kind="task"
          // Which Bot sent it, and the way back to where it was asked for, as its brief's label had.
          label={
            origin.taskId ? (
              <TaskSentFrom taskId={origin.taskId} />
            ) : (
              "Handed off from your conversation"
            )
          }
          text={origin.title}
        />
      );
    case "handoff":
      return (
        <OriginWithChip
          icon={IconArrowsExchange}
          kind="handoff"
          label={`${origin.from} asked for this on your behalf`}
          text={origin.task}
        />
      );
    case "follow-up":
      return (
        <OriginWithClock
          kind="follow-up"
          label="Follow-up ran."
          text={origin.reason}
        />
      );
    case "goal":
      return (
        <OriginWithClock
          kind="goal"
          label="Worked on a goal."
          note={`Trigger: ${describeTrigger(origin.trigger)}`}
          text={origin.instruction}
        />
      );
    case "passed-on":
      return (
        <OriginWithChip
          icon={IconCornerDownRight}
          kind="passed-on"
          // The Bot that passed it on, and the way back to where it was asked, as the task's opening.
          label={
            origin.taskId ? (
              <TaskSentFrom taskId={origin.taskId} />
            ) : (
              "Passed on from your conversation"
            )
          }
          text={origin.message}
        />
      );
    case "carried-on": {
      const line = carriedOnLine(origin);
      return (
        <OriginWithClock
          icon={origin.why === "app-ready" ? IconPlug : IconBrowser}
          kind="carried-on"
          label={line.label}
          text={line.text}
        />
      );
    }
  }
}

/** What the person did that lets the task carry on, in their words, and where it goes on from. */
function carriedOnLine(origin: Extract<TurnOrigin, { kind: "carried-on" }>): {
  label: string;
  text: string;
} {
  switch (origin.why) {
    case "app-ready":
      return {
        label: `${origin.app ?? "The connector"} is ready for this Bot.`,
        text: "The task carries on from the step that needed it.",
      };
    case "handed-back":
      return {
        label: "You handed the Bot's browser back.",
        text: "The task carries on from the page as it is now.",
      };
    case "declined":
      return {
        label: "You chose not to take over the Bot's browser.",
        text: "The task carries on without it.",
      };
    case "typed-secret":
      return {
        label: "You typed what it asked for into the page.",
        text: "The task carries on from the page as it is now.",
      };
  }
}

/**
 * An origin that names something the person can recognise (the item, the task, what another Bot
 * asked for): the label, then the thing as the app's own outlined row (Item, xs), so it reads as that
 * thing and never as a message. Stacked, for the narrow column.
 */
function OriginWithChip({
  icon: Icon,
  kind,
  label,
  text,
}: {
  icon: typeof IconRadar;
  kind: TurnOrigin["kind"];
  label: ReactNode;
  text: string;
}) {
  return (
    <div
      className="flex min-w-0 flex-col items-start gap-1.5 text-muted-foreground text-sm"
      data-kind={kind}
      data-slot="turn-origin"
    >
      <span className="font-medium [overflow-wrap:anywhere]">{label}</span>
      <Item className="w-fit max-w-full" size="xs" variant="outline">
        <ItemMedia variant="icon">
          <Icon aria-hidden />
        </ItemMedia>
        <ItemContent>
          <ItemTitle className="line-clamp-2 text-foreground [overflow-wrap:anywhere]">
            {text}
          </ItemTitle>
        </ItemContent>
      </Item>
    </div>
  );
}

/**
 * An origin that is an event (a follow-up or a goal that ran on a clock, a task carrying on once the
 * person acted), drawn as a routine's firing is.
 */
function OriginWithClock({
  icon: Icon = IconClock,
  kind,
  label,
  note,
  text,
}: {
  icon?: typeof IconClock;
  kind: TurnOrigin["kind"];
  label: string;
  note?: string;
  text: string;
}) {
  return (
    <div
      className="flex min-w-0 items-baseline gap-2 text-muted-foreground text-sm"
      data-kind={kind}
      data-slot="turn-origin"
    >
      <Icon aria-hidden className="size-4 shrink-0 translate-y-0.5" />
      <div className="min-w-0">
        <p>
          <span className="font-medium">{label}</span>
          {note ? ` ${note}` : null}
        </p>
        <p className="whitespace-pre-wrap break-words">{text}</p>
      </div>
    </div>
  );
}

/** `manual/requested` reads as "manual"; anything else keeps its event type beside the source. */
function describeTrigger(trigger: string): string {
  const [source, type] = trigger.split("/", 2);
  if (!type || type === "requested") return source ?? trigger;
  return `${source} · ${type}`;
}

/**
 * A responsibility's turn, drawn as the event it is.
 *
 * The message a responsibility sends its Bot carries the success criteria, the progress so far, the
 * trigger, the event payload in its untrusted envelope and a reminder naming the report tool — all
 * of it addressed to the model. Drawn inline, a person scrolling their conversation read a page of
 * scaffolding every time the responsibility ran. So the line says what happened and what the person
 * asked for, and the whole message sits behind "Details" for anyone checking what the Bot was told.
 */
function ResponsibilityFiring({
  raw,
  turn,
}: {
  raw: string;
  turn: { instruction: string; trigger: string };
}) {
  return (
    <div className="flex min-w-0 items-baseline gap-2 text-muted-foreground text-sm">
      <IconClock aria-hidden className="size-4 shrink-0 translate-y-0.5" />
      <div className="min-w-0">
        <p>
          <span className="font-medium">Worked on a goal.</span> Trigger:{" "}
          {describeTrigger(turn.trigger)}
        </p>
        <p className="whitespace-pre-wrap break-words">{turn.instruction}</p>
        <details className="group mt-1">
          <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded-sm text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
            Details
            <IconChevronDown
              aria-hidden
              className="size-3 transition-transform group-open:rotate-180 motion-reduce:transition-none"
            />
          </summary>
          <p className="mt-1 whitespace-pre-wrap break-words text-xs">{raw}</p>
        </details>
      </div>
    </div>
  );
}

/**
 * One drawn message, and it is memoised on PRIMITIVES ON PURPOSE.
 *
 * A streamed answer changes `messages` on every chunk, and `toVisibleChatItems` builds fresh objects
 * from it each time — so a memo comparing item objects would miss on every single one and buy
 * nothing. Passing role and text means an untouched message compares equal and is skipped.
 *
 * MEASURED, BEFORE AND AFTER. One reply into a 25-message thread cost 76 transcript renders and
 * 1,890 message renders, because every message in the history re-parsed its markdown on every
 * chunk. That is the jank: the scroll was following a list that rebuilt itself 76 times.
 *
 * It is also what keeps the entrance honest — no remount means no replay of the fade.
 */
/**
 * Today's design: shown when the pointer is over the message, or the keyboard is in it. A screen
 * with no hover (a phone, a tablet) shows it always: there is no pointer to bring it out with. The
 * new design's tools show as its own do instead (`ReplyToolsRow`, message-tools.tsx).
 */
const ON_HOVER =
  "transition-opacity focus-within:opacity-100 motion-reduce:transition-none [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/message:opacity-100";

/**
 * A finished reply's actions (Copy), under the last row of its turn. Drawn by the reply's last words,
 * or, when its turn ends on a line of steps after them, under that line (`actionsAfterSteps`).
 */
/**
 * THE CONVERSATION WHOSE REPLIES SAY THEIR MODEL (`ReplyModelLine`, in a reply's menu), and what each
 * reply is in its thread's messages (`replyAnchors`), read when a reply's menu opens. Provided by
 * `ChatTranscript` where the transcript is a conversation's; stable while the conversation is the
 * same, so the memoised rows are not drawn again as the messages change.
 */
const ReplyModels = createContext<{
  conversationId: string;
  anchors: (replyId: string) => ReplyAnchors;
} | null>(null);

function useReplyModelAsk(replyId: string): ReplyModelAsk | undefined {
  const models = useContext(ReplyModels);
  return useMemo(
    () =>
      models
        ? {
            conversationId: models.conversationId,
            replyId,
            anchors: () => models.anchors(replyId),
          }
        : undefined,
    [models, replyId],
  );
}

function ReplyActions({
  copy,
  messageId,
  newestReply,
  settled,
  threadId,
  writtenAt,
}: {
  /** The reply's words, as `replyCopies` joins them. */
  copy: string;
  /** The reply's last words, which the toolbar is about. */
  messageId: string;
  newestReply: boolean;
  settled: boolean;
  threadId: string | undefined;
  /** When the reply was written (`useWrittenAt`), beside its Copy. */
  writtenAt?: Date;
}) {
  /*
   * The new design: the row every transcript draws under a reply (`ReplyToolsRow`, message-tools.tsx):
   * Copy reply, Quote reply, More reply options, the newest reply's shown as the rest are.
   */
  const redesign = useRedesign();
  /*
   * A job's report carries the way into the job's work first, as the design's finished source joins
   * the reply's actions (`InspectWork`). Read from the reply's own id, wherever its tools are drawn:
   * beside its bubble, or under the cards or steps its turn ended on.
   */
  const job = readTaskReport(messageId);
  const model = useReplyModelAsk(messageId);
  if (redesign)
    return (
      <ReplyToolsRow
        copy={copy}
        lead={
          job && job.kind !== "steer" ? (
            <InspectWork taskId={job.taskId} />
          ) : undefined
        }
        messageId={messageId}
        model={model}
        settled={settled}
        threadId={threadId}
      >
        {writtenAt ? <WrittenAt at={writtenAt} className="ms-2" /> : null}
      </ReplyToolsRow>
    );
  return (
    <div
      aria-hidden={settled ? undefined : true}
      className={cn(
        "mt-3 flex items-center gap-2.5",
        !settled && "invisible",
        !newestReply && ON_HOVER,
      )}
      data-reply-actions=""
      inert={!settled}
    >
      <ReplyToolbar messageId={messageId} text={copy} threadId={threadId} />
      {writtenAt ? <WrittenAt at={writtenAt} /> : null}
    </div>
  );
}

/**
 * When a message was written: the history store's time when it has one (`createdAt`, which
 * Intelligence gives every stored message from 16 Dec 2026), or, for a message that arrived while
 * the conversation was open, the moment it first drew here. A message from a store that gives no
 * time shows none rather than a guess.
 */
function useWrittenAt(createdAt: string | undefined, live: boolean) {
  const [arrived] = useState(() => (live ? new Date() : undefined));
  return createdAt ? new Date(createdAt) : arrived;
}

/**
 * A message's time, beside its Copy, shown on hover as T3 Code shows one: "2:34 PM" today, the day
 * too before that, the whole date in its tooltip. On hover of its own even under the newest reply,
 * whose Copy always shows in today's design, so a conversation is not a column of times.
 */
function WrittenAt({ at, className }: { at: Date; className?: string }) {
  return (
    <time
      className={cn(
        "whitespace-nowrap text-muted-foreground text-xs",
        ON_HOVER,
        className,
      )}
      dateTime={at.toISOString()}
      title={messageTimeInFull(at)}
    >
      {messageTime(at)}
    </time>
  );
}

const TranscriptMessage = memo(function TranscriptMessage({
  mainChat,
  commandLabels = "",
  copy,
  createdAt,
  newestReply = false,
  role,
  slackNames = NO_SLACK_NAMES,
  streaming = false,
  settled = true,
  text,
  threadId,
  messageId,
  underItsCard = false,
  steerShown = false,
  appCardsShown = false,
  refused = false,
}: {
  mainChat: boolean;
  commandLabels?: string;
  /**
   * The words of the finished reply this message ends, when it ends one: the toolbar under it copies
   * them. See `replyCopies`.
   */
  copy?: string;
  /** When the message was written, as the history store says. See `useWrittenAt`. */
  createdAt?: string;
  /**
   * This is the conversation's latest reply: its Copy is always shown. An earlier reply's shows on
   * hover, so a long conversation isn't a column of Copy buttons (Atai, 2026-11-25).
   */
  newestReply?: boolean;
  role: "user" | "assistant";
  /** The turn this message asked for was refused before it ran: a routine's says it didn't run. */
  refused?: boolean;
  /** A task's result drawn directly under that task's card. See `reportsUnderTheirCards`. */
  underItsCard?: boolean;
  /** This is its task's latest steer, where "You told it" is drawn. See `latestSteers`. */
  steerShown?: boolean;
  /** Its task's newest result, where the task's app cards are drawn. See `resultsWithAppCards`. */
  appCardsShown?: boolean;
  /** The people and channels this conversation's Slack steps named, for mentions in the reply. */
  slackNames?: SlackNames;
  threadId?: string;
  messageId: string;
  /* This is the Bot's reply still being written: the last row of a turn in flight. */
  streaming?: boolean;
  settled?: boolean;
  text: string;
}) {
  const isUser = role === "user";
  const redesign = useRedesign();
  // The Bots a person's message can tag, each drawn as the design's chip (shared-chat/mention-text.tsx).
  // Whom the person's words can tag (`BotMentionable`, around the conversation's transcript).
  const mentionable = useContext(MentionableContext);
  const live = useArrivedLive();
  const [mode] = useState(() => messageMode(live, streaming));
  const writtenAt = useWrittenAt(createdAt, live);
  // A person's message arrives whole; only a Bot's reply is paced.
  const revealed = usePacedReveal(text, {
    live: live && !isUser,
    streaming,
  });
  // Half-written markdown is closed only while the reply is still arriving or being revealed (`BotMarkdown`).
  const repairing = streaming || revealed !== text;
  /*
   * Checked before anything else a person's message gets. A firing is not a person's message: the
   * chip split, the end alignment and the bubble are all wrong for it, and each one of them would
   * have to learn about firings separately if this branched any later.
   */
  const resultRef = useResultVisibility(
    threadId ? { threadId, messageId } : undefined,
    !isUser && settled && revealed.trim().length > 0,
  );
  const firing = isUser ? readFiring(text) : null;
  /*
   * A task thread's first message is the Bot's brief, not something the person typed: drawn as sent
   * from the Bot, without the words that frame it for the model. See `frameBrief`.
   */
  const brief = isUser ? readBrief(text) : null;
  if (brief !== null) {
    return (
      <MessageRow align="end">
        <MessageContent>
          <Arriving>
            <SentFromBot brief={brief} threadId={threadId} />
          </Arriving>
        </MessageContent>
      </MessageRow>
    );
  }
  if (firing !== null) {
    return (
      <MessageRow align="start">
        <MessageContent>
          <Arriving>
            <RoutineFiring instruction={firing} refused={refused} />
          </Arriving>
        </MessageContent>
      </MessageRow>
    );
  }
  if (isUser && readLiveCheckIn(text) !== null) {
    return (
      <MessageRow align="start">
        <MessageContent>
          <Arriving>
            <LiveCheckIn refused={refused} />
          </Arriving>
        </MessageContent>
      </MessageRow>
    );
  }
  const align = isUser ? "end" : "start";
  // Slack/Teams turns carry a model-facing participant line; show a marker instead of the line.
  const origin = isUser ? splitChatOrigin(text) : null;
  const said = origin ? origin.text : text;
  const invoked = isUser ? splitSkillChip(said, commandLabels) : null;
  /*
   * Another Bot's answer, asked for by this one: drawn under that Bot's face and name, as a group
   * conversation draws each Bot, so it reads as the Bot that was asked speaking rather than as this
   * Bot saying something new. The id is what says whose it is; see `answerMessageId`.
   */
  const answerer = isUser ? null : answeredBy(messageId);
  const report = isUser ? null : readTaskReport(messageId);
  /*
   * What the person told a task in its own thread, written here so the Bot knows of it, at the moment
   * they said it. The person reads it as "You told it", drawn here, where it happened, at the task's
   * latest steer only (`latestSteers`): one line per task, never a message for each.
   */
  if (report?.kind === "steer")
    return (
      <>
        <SteerLanded taskId={report.taskId} />
        {steerShown ? (
          <TaskSteer words={text} {...(createdAt ? { at: createdAt } : {})} />
        ) : null}
      </>
    );
  /*
   * In the new design a job's report is a reply like any other, in the incoming bubble with its words
   * as they came and Inspect work in its tools; a Stop's receipt and outcome draw the Stop mark beside
   * the words (job-report.tsx). Framed around the reply, not inside it (`HandOffReport`).
   */
  const framed = redesign && report !== null;
  const shape = report ? readReportShape(messageId) : null;
  const stop = framed ? stopReceiptState(shape) : null;
  const markdown = (words: string) => (
    <BotMarkdown
      className={REPLY_TYPESET_CLASS}
      components={replyMarkdownComponents}
      mode={mode}
      parseIncompleteMarkdown={repairing}
      plugins={markdownPlugins}
      remarkPlugins={replyRemarkPluginsFor(slackNames)}
    >
      {words}
    </BotMarkdown>
  );
  const replyWords =
    stop && report ? (
      <StopReceipt state={stop} taskId={report.taskId}>
        {markdown(revealed)}
      </StopReceipt>
    ) : (
      markdown(revealed)
    );

  return (
    <MessageRow
      align={align}
      {...(answerer ? { "data-speaker": answerer } : {})}
    >
      {answerer ? (
        <div className="shrink-0 pt-0.5">
          <ChannelAvatar participantIds={[answerer]} size={24} />
        </div>
      ) : null}
      <MessageContent>
        <Arriving>
          {answerer ? <AnswererName botId={answerer} /> : null}
          {isUser ? (
            <PersonWords redesign={redesign}>
              {
                // A person's own message is shown exactly as they typed it. Rendering it as markdown
                // would silently reformat what they said, and an asterisk in a sentence is not
                // emphasis. The chip is the one exception, and it is not reformatting: it is drawing
                // the thing that was already a chip in the composer as a chip here too, so the
                // transcript shows a skill was used rather than a slash that was typed.
                <span className="whitespace-pre-wrap">
                  {origin && (
                    <span className="mr-1.5 inline-flex items-center rounded bg-foreground/10 px-1.5 py-0.5 align-middle text-foreground/70 text-xs">
                      via {origin.via}
                    </span>
                  )}
                  {invoked ? (
                    <>
                      {/*
                       * The same icon the sidebar uses for Skills, so the badge says WHAT KIND of
                       * thing was invoked before it says which one. `inline-flex` with
                       * `align-middle` rather than a block: this sits mid-sentence, and a badge that
                       * breaks the line it is in reads as a separate message.
                       */}
                      <span className="mr-1 inline-flex items-center gap-1 rounded bg-foreground/10 px-1.5 py-0.5 align-middle text-foreground/80 text-xs">
                        <IconBox className="size-3 shrink-0" />
                        {invoked.chip}
                      </span>
                      {redesign ? (
                        <MentionText
                          mentionable={mentionable}
                          text={invoked.rest}
                        />
                      ) : (
                        invoked.rest
                      )}
                    </>
                  ) : redesign ? (
                    // A tag drawn as the chip it was in the box, as a group draws it.
                    <MentionText mentionable={mentionable} text={said} />
                  ) : (
                    said
                  )}
                </span>
              }
            </PersonWords>
          ) : framed && report ? (
            /*
             * A job's report, in the new design: the reply in its bubble and tools, framed with the
             * job it is about and what the job made (`HandOffReport`).
             */
            <HandOffReport
              appCards={appCardsShown}
              kind={report.kind}
              shape={shape}
              taskId={report.taskId}
              underCard={underItsCard}
              words={text}
            >
              <ReplyBubble
                mainChat={mainChat}
                // A reply not yet begun: no empty pill.
                bare={revealed.trim() === ""}
                contentClassName="text-(length:--text-conversation)/(--text-conversation--line-height)"
                // The reply's tools, Inspect work among them (`ReplyActions`).
                tools={
                  copy !== undefined && (settled || streaming) ? (
                    <ReplyActions
                      copy={copy}
                      messageId={messageId}
                      newestReply={newestReply}
                      settled={settled}
                      threadId={threadId}
                      writtenAt={writtenAt}
                    />
                  ) : undefined
                }
              >
                <div ref={resultRef}>{replyWords}</div>
              </ReplyBubble>
            </HandOffReport>
          ) : (
            <ReplyBubble
              mainChat={mainChat}
              // Today's task report keeps its own card's frame; a reply not yet begun, no empty pill.
              bare={report !== null || revealed.trim() === ""}
              contentClassName="text-(length:--text-conversation)/(--text-conversation--line-height)"
              /*
               * The Bot chat page's own toolbar, under a finished reply: Copy, as it has there, and
               * as far below the last line as it sits there (a paragraph's space). In the new
               * design, on the bubble's line instead: beside it, or floating over it to a finger.
               *
               * Its room is kept while the reply is still being written, unseen and out of reach,
               * so the reply does not move when its turn ends and the toolbar shows: the
               * transcript holds a reply still at that moment (transcript-room.test.tsx).
               *
               * ONLY WHILE IT IS THE NEWEST ROW. A line the Bot says on the way, with a step drawn
               * after it, is the last words of the reply so far too, and kept the room: the step
               * under way sat about 80 pixels under it, three times the gap between any other two
               * rows, until the Bot said its next line (step-rows-layout.test.tsx).
               */
              tools={
                copy !== undefined && (settled || streaming) ? (
                  <ReplyActions
                    copy={copy}
                    messageId={messageId}
                    newestReply={newestReply}
                    settled={settled}
                    threadId={threadId}
                    writtenAt={writtenAt}
                  />
                ) : undefined
              }
            >
              {
                /*
                 * A Bot's prose is markdown, and it arrives in pieces.
                 *
                 * Rendered with a streaming-aware renderer rather than an ordinary one: half a fenced
                 * code block or an unclosed bold marker is the NORMAL state for most of a run, and a
                 * plain markdown parser draws that as literal asterisks and backticks until the
                 * closing token arrives, so the answer visibly rewrites itself as it lands. This
                 * closes them for the duration.
                 */
                <div ref={resultRef}>
                  {report ? (
                    /*
                     * A task the Bot handed out, saying how it went: its words, framed with the
                     * task they are about and the way into its thread. See `taskReportMessageId`.
                     */
                    <HandOffReport
                      appCards={appCardsShown}
                      kind={report.kind}
                      taskId={report.taskId}
                      underCard={underItsCard}
                      words={text}
                    >
                      <BotMarkdown
                        className={REPLY_TYPESET_CLASS}
                        components={replyMarkdownComponents}
                        mode={mode}
                        parseIncompleteMarkdown={repairing}
                        plugins={markdownPlugins}
                        remarkPlugins={replyRemarkPluginsFor(slackNames)}
                      >
                        {revealed}
                      </BotMarkdown>
                    </HandOffReport>
                  ) : (
                    <BotMarkdown
                      className={REPLY_TYPESET_CLASS}
                      components={replyMarkdownComponents}
                      mode={mode}
                      parseIncompleteMarkdown={repairing}
                      plugins={markdownPlugins}
                      remarkPlugins={replyRemarkPluginsFor(slackNames)}
                    >
                      {revealed}
                    </BotMarkdown>
                  )}
                </div>
              }
            </ReplyBubble>
          )}
          {/*
           * Copy for the person's own message, on hover, under the bubble at its right edge, as
           * ChatGPT and Claude put it. Its row is kept whether or not it shows, so nothing moves when
           * the pointer comes and goes. What they typed, as they typed it. No thread is passed, so
           * copying their own words is not counted as copying an answer.
           */}
          {isUser && said.trim() !== "" ? (
            redesign ? (
              // The row every transcript draws beside the person's own message (message-tools.tsx).
              <OwnToolsRow text={said}>
                {writtenAt ? <WrittenAt at={writtenAt} /> : null}
              </OwnToolsRow>
            ) : (
              <div
                // As wide as its button and pushed right: the SDK's toolbar fills what it is given.
                className={cn(
                  "mt-1 ml-auto flex w-fit items-center gap-2.5",
                  ON_HOVER,
                )}
                data-slot="own-message-copy"
              >
                {writtenAt ? <WrittenAt at={writtenAt} /> : null}
                <ReplyToolbar messageId={messageId} text={said} />
              </div>
            )
          ) : null}
          {isUser && threadId ? (
            <MessageReactions messageId={messageId} />
          ) : null}
        </Arriving>
      </MessageContent>
    </MessageRow>
  );
});

/**
 * "Make this an artifact" under an answer the Bot drew, sending the person's ask for it.
 *
 * Laid out as the toolbar under a reply is, a little closer to what it is under: a drawn answer
 * ends in its own frame, not in a last line of words. The newest drawn answer's stays shown, as the
 * newest reply's Copy does; an earlier one's shows on hover, so a conversation of charts is not a
 * column of buttons.
 *
 * Its room is kept while the turn is still going, unseen and out of reach, as the reply toolbar's
 * is: what the Bot says after the drawing does not move down when the turn ends and this shows.
 */
const MakeArtifactAction = memo(function MakeArtifactAction({
  ask,
  conversationId,
  newest,
  onMakeArtifact,
  settled,
  surfaceId,
}: {
  ask: string;
  conversationId: string | undefined;
  newest: boolean;
  onMakeArtifact: (ask: string) => void;
  /** The drawn answer's turn is over. */
  settled: boolean;
  /** The id the answer was drawn under, where it has one. */
  surfaceId: string | undefined;
}) {
  /*
   * Open artifact, once the drawing was made into one: the canvas's read of the same drawing, so the
   * two change together (`useArtifactFromDrawing`).
   */
  const made = useArtifactFromDrawing(conversationId, surfaceId);
  const openArtifact = useOpenArtifact();
  return (
    <div
      aria-hidden={settled ? undefined : true}
      className={cn(
        "mt-1",
        !settled && "invisible",
        settled && !newest && ON_HOVER,
      )}
      data-drawn-actions=""
      inert={!settled}
    >
      {made ? (
        <MakeArtifactToolbar onPress={() => openArtifact(made.id)} opens />
      ) : (
        <MakeArtifactToolbar onPress={() => onMakeArtifact(ask)} />
      )}
    </div>
  );
});

/** Whose answer this is, by the name the person knows the Bot by. */
function AnswererName({ botId }: { botId: string }) {
  const { data: bots } = useQuery(agentListQueryOptions());
  const listed = useListedBot();
  // Nothing until the roster and the naming rule arrive, rather than a name replaced a moment later.
  if (!bots || !listed.ready) return null;
  const own = bots.find((bot) => bot.id === botId)?.name;
  return (
    <MessageHeader className="text-xs font-medium text-muted-foreground">
      {own === undefined ? BOT_NO_LONGER_HERE : listed.from(botId, own)}
    </MessageHeader>
  );
}

/**
 * The one shape an attachment url is allowed to have, taken from the helper that builds it rather
 * than written out again, so the check cannot drift from the route that serves the file.
 */
const ATTACHMENT_URL_PREFIX = attachmentUrl("");

/**
 * THE FILES A PERSON ATTACHED TO ONE TURN, drawn as a row where their own message would be.
 *
 * ALWAYS THE PERSON'S OWN, so it aligns end like their bubble does — `toVisibleChatItems` only ever
 * produces this kind from a user turn's content, and there is no assistant equivalent to confuse it
 * with. `justify-end` is what actually puts a short row against the right edge; `align="end"` gets
 * the row there, not the tiles inside it.
 *
 * SQUARE, AND ALL THE SAME SIZE. Three photos of different shapes drawn at their own aspect ratios
 * make a ragged row whose only signal is which camera took what, and a single tall screenshot drawn
 * at its own aspect pushed the rest of the turn off the screen. A grid of equal tiles says "three
 * files" at a glance, which is the thing worth saying here; the picture itself is one click away.
 */
type AttachmentRowProps = {
  attachments: readonly SentAttachment[];
};

/**
 * Whether two renders of this row are the same row, compared BY VALUE because identity says no
 * every time.
 *
 * `toVisibleChatItems` runs on every render of the transcript — deliberately, and the comment on
 * that call says why: the agent hands back the same array and mutates it, so a `useMemo` over it
 * never invalidates and a reply never appears. The price is that `attachments` is a fresh array of
 * fresh objects on every chunk of a streaming answer, and `memo`'s default `Object.is` on two
 * different arrays is false however identical they are. So this memo missed EVERY time, and every
 * tile in a channel's history — each one carrying an image `Dialog` — re-rendered on every token
 * of an answer being typed further down. The memoised message rows above it were paying for this
 * one's misses.
 *
 * Field by field, because the fields are what the tiles draw: a row whose files have the same ids,
 * urls, names and kinds in the same order draws exactly the same pixels.
 *
 * Exported so it can be checked without mounting anything, the same reason `isPersonSentMessage`
 * is.
 */
export function sameAttachmentRow(
  previous: AttachmentRowProps,
  next: AttachmentRowProps,
): boolean {
  if (previous.attachments.length !== next.attachments.length) {
    return false;
  }

  return previous.attachments.every((attachment, index) => {
    const other = next.attachments[index];
    return (
      other !== undefined &&
      attachment.id === other.id &&
      attachment.attachmentId === other.attachmentId &&
      attachment.url === other.url &&
      attachment.filename === other.filename &&
      attachment.modality === other.modality &&
      attachment.notInExport === other.notInExport
    );
  });
}

export const TranscriptAttachments = memo(function TranscriptAttachments({
  attachments,
}: AttachmentRowProps) {
  return (
    <MessageRow align="end">
      <MessageContent>
        <Arriving>
          <AttachmentTiles attachments={attachments} />
        </Arriving>
      </MessageContent>
    </MessageRow>
  );
}, sameAttachmentRow);

/**
 * The files a Bot's message carries (a picture ChatGPT drew, brought from there), as one row under
 * its words: the same tiles as a person's files, on the Bot's side of the conversation.
 */
export const TranscriptBotFiles = memo(function TranscriptBotFiles({
  attachments,
}: AttachmentRowProps) {
  return (
    <MessageRow align="start">
      <MessageContent>
        <Arriving>
          <AttachmentTiles
            attachments={attachments}
            className="self-start justify-start"
          />
        </Arriving>
      </MessageContent>
    </MessageRow>
  );
}, sameAttachmentRow);

/**
 * The tiles themselves, as one row.
 *
 * Its own component because the QUEUE draws this row too, faded, for a message parked mid-turn —
 * and two copies of a list of tiles is two places for the alignment below to be got right.
 *
 * `self-end` because `align="end"` does not reach this far on its own: both callers put this
 * inside a `flex w-full flex-col` — `Arriving` for a sent turn, `MessageContent` for a parked one —
 * so a block child stretches to the transcript's full width and its contents draw hard against the
 * LEFT edge, under the person's own right-aligned bubble, reading as though the Bot had sent them.
 * `Bubble` escapes this because it carries its own `group-data-[align=end]/message:self-end`.
 */
function AttachmentTiles({
  attachments,
  className,
}: {
  attachments: readonly SentAttachment[];
  className?: string;
}) {
  return (
    <ul
      className={cn(
        "flex w-fit flex-wrap items-start justify-end gap-2 self-end",
        className,
      )}
    >
      {attachments.map((attachment) => (
        // What Files and links' Show in chat looks for (`lib/channels/show-in-chat.ts`).
        <li data-attachment-id={attachment.attachmentId} key={attachment.id}>
          <SentAttachmentTile attachment={attachment} />
        </li>
      ))}
    </ul>
  );
}

/**
 * One tile in that row, and all three shapes are the same size on purpose.
 *
 * A document used to draw as a `ToolLine`, which was the right call while an attachment was a row
 * of its own: that component is one line for one thing a Bot did, and a filename beside a label is
 * exactly that shape. It is the wrong thing inside a ROW. `ToolLine` has no width of its own, so
 * two documents and a photo came out as a pair of bare sentences stretched across the empty half of
 * the line with the picture stranded at the end — the same tiles, laid out as if they were prose.
 *
 * So a document gets a card the height of a thumbnail instead. What the row is saying is "these
 * files came with this message", and it can only say it if every tile in it reads as a file.
 *
 * A BROKEN-IMAGE GLYPH SAYS NOTHING TO THE READER — the browser's placeholder tells them a box
 * failed to load, not that a file is gone. `onError` catches that and swaps it for a sentence in the
 * file's own name, in the same destructive vocabulary `Stopped` already uses for "the thing that was
 * supposed to be here isn't." It borrows the LOOK and not the urgency: see the missing tile below
 * for why the same absence is a note here and an alert there.
 */
function SentAttachmentTile({ attachment }: { attachment: SentAttachment }) {
  if (attachment.notInExport !== undefined)
    return (
      <NotInExportTile
        filename={attachment.filename}
        product={attachment.notInExport}
      />
    );
  return <StoredAttachmentTile attachment={attachment} />;
}

/**
 * A file a conversation brought from elsewhere named and its export didn't carry
 * (shared/imported-files.ts): the same card as a document, with its name and its kind's icon, saying
 * where it stayed. ChatGPT and Claude keep such a file's card in the conversation; there is nothing
 * to open or download, so the card has no button, and its dashed edge says the file isn't here.
 * Not the destructive tile above: nothing went wrong and nothing was lost here.
 */
function NotInExportTile({
  filename,
  product,
}: {
  filename: string | undefined;
  product: string;
}) {
  const name = filename ?? "Untitled file";
  return (
    <div
      className="flex h-32 w-44 flex-col justify-between rounded-xl border border-border border-dashed bg-muted/40 p-3"
      role="note"
    >
      <FileTypeIcon
        className="size-6 text-muted-foreground"
        mimeType={claimedTypeOfName(name)}
      />
      <div className="min-w-0">
        <p className="truncate font-medium text-sm" title={filename}>
          {name}
        </p>
        <p className="line-clamp-2 text-muted-foreground text-xs">
          Not in the {product} export
        </p>
      </div>
    </div>
  );
}

function StoredAttachmentTile({ attachment }: { attachment: SentAttachment }) {
  const [failedToLoad, setFailedToLoad] = useState(false);
  const { filename, modality, url } = attachment;
  /*
   * An off-site url is treated as a missing file, whatever kind of file it says it is.
   *
   * `toVisibleChatItems` passes on whatever a `url` source carried, and nothing between here and
   * the wire narrows it. A sent message only ever carries the relative form — `shared/attachments.ts`
   * says the url "is never fetched by a provider", and `copilot.ts` swaps the source for the bytes
   * as the run is built — so an absolute url arriving here did not come from this app's composer,
   * and putting it in `src` would have the reader's browser fetch a third party the instant the
   * transcript drew, announcing to whoever owns it that this person opened this channel.
   */
  const servable = url.startsWith(ATTACHMENT_URL_PREFIX);
  // Where the bytes are read from: the API's address for the attachment the message names.
  const address = servable ? attachmentAddress(url) : url;
  /*
   * ONLY OURS IS EVER ASKED ABOUT, and that is the same rule as the line above rather than a second
   * one: a probe is a request like any other, so asking a third party whether a file is still there
   * announces the reader exactly as fetching it would. An off-site url is already unavailable
   * without anybody being asked.
   */
  const gone = useDocumentIsGone(address, servable && modality === "document");
  /*
   * A PICTURE THAT WOULD NOT DRAW IS ASKED ABOUT, NOT DECLARED GONE. Its own load failing says this
   * browser could not draw it; only the server can say the file is gone. A picture up to 100MB can
   * be intact and still not draw on a phone, and this tile used to say, in the file's own name, that
   * it was unavailable. Now a 404 says that, and anything else draws the file tile below.
   */
  const facts = useFileFacts(address, servable && failedToLoad);
  const unavailable = facts?.missing === true || gone || !servable;

  /*
   * ABSENCE IS DECIDED BEFORE MODALITY IS, and that ordering is the whole point of this block
   * sitting above the document card rather than below it. A document whose url is not ours to
   * serve, or whose row `useDocumentIsGone` found deleted, drew as an intact card naming a file
   * that is not there. A missing picture at least looked missing; a missing document looked
   * present. Whether the file can be shown at all is the first question either kind asks.
   */
  if (unavailable) {
    return (
      /*
       * `note`, NOT `alert`, AND THE DIFFERENCE IS WHO IS INTERRUPTED. An alert is an assertive
       * live region: it cuts across whatever a screen reader is saying the moment it appears. That
       * is right for `Stopped`, which reports something that just happened in answer to what
       * somebody did, and wrong for every one of these — a transcript with three deleted files
       * fired three interruptions on mount, before the reader had heard a word of the conversation,
       * to report absences that predate their opening the channel.
       *
       * `note` is not a live region at all, so nothing is announced over anything; it still marks
       * the tile as a thing to stop on, and the sentence inside it — unchanged, in the file's own
       * name — is what says the file is gone when the reader reaches it.
       */
      <div
        className="flex min-h-32 w-44 flex-col justify-center gap-2 rounded-xl border border-destructive border-dashed p-3 text-destructive"
        role="note"
      >
        <IconAlertTriangle className="size-6" />
        <p className="text-sm [overflow-wrap:anywhere]">
          {unavailableSentence(filename)}
        </p>
      </div>
    );
  }

  /*
   * A DOCUMENT SAYS WHAT IT IS, WHEN THE MESSAGE CARRIES THE TYPE THE SERVER FOUND: its own icon and
   * its kind and size ("Excel workbook · 14 KB"), the same words a Bot's file card uses, and a
   * Download for the file itself. A message that carries no type (one sent before types were) draws
   * as it always did, a file icon and "Attachment".
   */
  if (modality === "document") {
    const name = filename ?? "Untitled file";
    const kind = attachment.mimeType
      ? kindLabel(attachment.mimeType, name)
      : undefined;
    return (
      <div className="flex h-32 w-44 flex-col justify-between rounded-xl border border-border bg-muted/40 p-3">
        <div className="flex items-start justify-between gap-2">
          <FileTypeIcon
            className="size-6 text-muted-foreground"
            mimeType={
              isDiffFile(name, attachment.mimeType)
                ? "text/x-diff"
                : attachment.mimeType
            }
          />
          <div className="flex gap-1">
            {/* A diff opens as the change itself; the tile is too small to draw one. */}
            {isDiffFile(name, attachment.mimeType) ? (
              <AttachedDiffButton
                file={{
                  name,
                  url,
                  ...(attachment.mimeType
                    ? { mimeType: attachment.mimeType }
                    : {}),
                  ...(attachment.sizeBytes !== undefined
                    ? { sizeBytes: attachment.sizeBytes }
                    : {}),
                }}
              />
            ) : (
              /* Any other file opens in the app's viewer, with its Download (`FileViewer`). */
              <FileViewer
                file={{
                  name,
                  url,
                  mimeType: attachment.mimeType ?? "",
                  ...(attachment.sizeBytes !== undefined
                    ? { sizeBytes: attachment.sizeBytes }
                    : {}),
                }}
                trigger={
                  <Button
                    aria-label={`View ${name}`}
                    size="icon-sm"
                    variant="outline"
                  />
                }
              >
                <IconEye />
              </FileViewer>
            )}
            <Button
              aria-label={`Download ${name}`}
              nativeButton={false}
              render={<a download={name} href={address} />}
              size="icon-sm"
              variant="outline"
            >
              <IconDownload />
            </Button>
          </div>
        </div>
        <div className="min-w-0">
          {/* `title` because the tile is fixed-width and a long name is cut, not wrapped. */}
          <p className="truncate font-medium text-sm" title={filename}>
            {name}
          </p>
          {/*
           * Two lines at most, never cut: "PowerPoint presentation · 29 KB" is wider than the tile,
           * and an ellipsis took the size off. See {@link kindAndSize} for where it may wrap.
           */}
          <p className="line-clamp-2 text-muted-foreground text-xs">
            {kind === undefined
              ? "Attachment"
              : kindAndSize(kind, attachment.sizeBytes)}
          </p>
        </div>
      </div>
    );
  }

  if (failedToLoad) {
    return (
      <PictureFileTile address={address} facts={facts} filename={filename} />
    );
  }

  /*
   * A PICTURE OVER 8MB IS SHOWN AS ITS FILE, NOT DOWNLOADED FOR A THUMBNAIL. A thumbnail is drawn
   * from the whole file, pictures go up to 100MB, and every reader would pay that on first paint
   * while the download held up the conversation's other requests. Its name, kind and size are on the
   * message, so nothing is fetched until somebody opens it. A message from before sizes were sent
   * carries none, and every picture sent then was 8MB at most, so it draws as it always did.
   */
  if (
    attachment.sizeBytes !== undefined &&
    attachment.sizeBytes > LARGEST_PICTURE_DRAWN_INLINE
  ) {
    return (
      <PictureFileTile
        address={address}
        facts={{
          sizeBytes: attachment.sizeBytes,
          ...(attachment.mimeType ? { mimeType: attachment.mimeType } : {}),
        }}
        filename={filename}
        openable
      />
    );
  }

  return (
    <AttachmentLightbox filename={filename} url={address}>
      <img
        alt={filename ? `Attachment: ${filename}` : "Attachment"}
        className="size-32 rounded-xl object-cover"
        decoding="async"
        onError={() => setFailedToLoad(true)}
        src={address}
      />
    </AttachmentLightbox>
  );
}

/**
 * A file's kind and size for a narrow tile ("PowerPoint presentation · 29 KB"), joined so a line can
 * break only between the kind's words: the kind's last word, the dot and the size stay together, and
 * a long kind wraps to "PowerPoint" over "presentation · 29 KB" instead of losing the size.
 */
function kindAndSize(kind: string, sizeBytes: number | undefined): string {
  if (sizeBytes === undefined) return kind;
  const words = kind.split(" ");
  const last = words.pop() ?? "";
  const tail = [last, "·", ...fileSize(sizeBytes).split(" ")].join("\u00a0");
  return [...words, tail].join(" ");
}

/**
 * A picture this browser could not draw, as the file it is: the same card a document gets, with
 * the kind and size the server gave and a Download for the file itself.
 *
 * Drawn from the moment the picture fails, before the server has answered, with "Image" until the
 * answer brings the kind and size: a blank or a broken box is never shown in between.
 */
function PictureFileTile({
  address,
  facts,
  filename,
  openable = false,
}: {
  address: string;
  facts: { sizeBytes?: number; mimeType?: string } | undefined;
  filename?: string;
  /** An Open beside the Download, for a picture that can be drawn but is too large to draw here. */
  openable?: boolean;
}) {
  const name = filename ?? "Untitled file";
  const kind = facts?.mimeType ? kindLabel(facts.mimeType, name) : "Image";
  return (
    <div className="flex h-32 w-44 flex-col justify-between rounded-xl border border-border bg-muted/40 p-3">
      <div className="flex items-start justify-between gap-2">
        <IconPhoto aria-hidden className="size-6 text-muted-foreground" />
        <div className="flex gap-1">
          {openable ? (
            <AttachmentLightbox
              filename={name}
              trigger={
                <Button
                  aria-label={`Open ${name}`}
                  size="icon-sm"
                  variant="outline"
                />
              }
              url={address}
            >
              <IconArrowsMaximize />
            </AttachmentLightbox>
          ) : null}
          <Button
            aria-label={`Download ${name}`}
            nativeButton={false}
            render={<a download={name} href={address} />}
            size="icon-sm"
            variant="outline"
          >
            <IconDownload />
          </Button>
        </div>
      </div>
      <div className="min-w-0">
        {/* `title` because the tile is fixed-width and a long name is cut, not wrapped. */}
        <p className="truncate font-medium text-sm" title={name}>
          {name}
        </p>
        <p className="truncate text-muted-foreground text-xs">
          {facts?.sizeBytes === undefined
            ? kind
            : `${kind} · ${fileSize(facts.sizeBytes)}`}
        </p>
      </div>
    </div>
  );
}

/**
 * What a failed activity is called on screen.
 *
 * An `activityType` is a protocol name and reads like one, so the boundary's sentence gets a phrase
 * a person can read instead. An unknown type falls back to its own name rather than to something
 * vague: whoever registered it will recognise it, and nobody else can act on either wording.
 */
function activityName(activityType: string): string {
  return activityType === "open-generative-ui"
    ? "This Bot's generated interface"
    : activityType;
}

/**
 * One activity, drawn by whichever renderer claims its type.
 *
 * The renderer comes from the SDK's registry, so an activity nobody registered draws nothing and
 * this returns null rather than an empty row — unlike a tool call, which always has a line to fall
 * back to because a call that happened is worth reporting even undrawn. An activity is the drawing;
 * with no renderer there is nothing to say about it.
 *
 * The memo boundary earns its place differently here than on a tool call. It cannot spare this
 * component its own churn — a generated interface streams, and `content` is a new object on every
 * chunk, which is exactly when it must re-render — but it does stop the sentence being typed after it
 * from re-rendering a mounted iframe.
 */
const TranscriptActivity = memo(function TranscriptActivity({
  message,
}: {
  message: ActivityMessage;
}) {
  const { renderActivityMessage } = useRenderActivityMessage();
  /*
   * Drawn before generative UI was switched on (a cold load: the capabilities answer or the runtime
   * connection still on its way), an activity found no renderer. Read so it redraws when the
   * renderers arrive, rather than staying blank until its own message next changes; see
   * `LateRenderersWatch`, which the transcript mounts once for all of them.
   */
  useContext(LateRenderersContext);
  // What started a turn nobody typed: the app's own line, which no Bot draws.
  if (message.activityType === TURN_ORIGIN_ACTIVITY) {
    const origin = readTurnOrigin(message.content);
    return origin ? (
      <Arriving>
        <TurnOriginLine origin={origin} />
      </Arriving>
    ) : null;
  }
  const call =
    message.activityType === VOICE_CHAT_ACTIVITY
      ? (message.content.call as VoiceChatEntry)
      : null;
  /*
   * An answer drawn in the canvas is drawn there, beside the conversation, and is a card here that
   * opens it (`canvas.tsx`). CopilotKit's chat renderer draws only the chat's own surfaces, and drew
   * nothing at all for it.
   */
  const generated =
    call || isCanvasActivity(message) ? null : renderActivityMessage(message);
  const drawn = call ? (
    <VoiceChatCard call={call} />
  ) : isCanvasActivity(message) ? (
    <CanvasCard message={message} />
  ) : generated ? (
    /*
     * An interface a Bot generated (A2UI, or its own page) is folded to fit the chat as every card
     * a Bot draws is (`ChatFold`): a connected Bot's long list or board stood taller than the window.
     * Opening it in the canvas beside the conversation is the Bot's choice, drawn as `CanvasCard`.
     */
    <div data-slot="generated-interface">
      {/* Show all lines up with the interface's own text, inside its frame's padding. */}
      <ChatFold controlsClassName="pt-1 pl-4">{generated}</ChatFold>
    </div>
  ) : null;
  if (!drawn) return null;

  return (
    <Arriving happenedAt={call?.startedAt}>
      <ToolRenderBoundary name={activityName(message.activityType)}>
        {drawn}
      </ToolRenderBoundary>
    </Arriving>
  );
});

/**
 * One drawn tool call, memoised on the same terms.
 *
 * The `toolCall` object is rebuilt here from its parts rather than passed down, because the one on
 * the message is a new object on every chunk and would defeat the memo exactly as the text items
 * did. A finished chart re-rendering on every token of the sentence after it is not free.
 *
 * `useRenderToolCall` is called HERE rather than passed in as a prop: a function whose identity the
 * parent cannot guarantee is the classic way to make a memo boundary useless.
 */
const ToolCallBody = memo(function ToolCallBody({
  toolCallId,
  name,
  args,
  result,
  latest,
  spokeAfter,
}: {
  toolCallId: string;
  name: string;
  args: string;
  result?: string;
  /** Nothing said or queued since this call, and the Bot is not working. See `CardPlace`. */
  latest: boolean;
  /** The Bot said something after this call in its turn. See `ToolPlace`. */
  spokeAfter: boolean;
}) {
  const renderToolCall = useRenderToolCall();
  /*
   * THE CARD IS GIVEN ITS ARGUMENTS IN THE SHAPE IT DECLARED. A model can write a list as a JSON
   * string, or a field as the wrong kind, and a card reading it as declared threw (`parts.map` on a
   * string, 13 December 2026). Only what the card is handed changes: the boundary, its fallback
   * line and its retry still go by the call as it arrived.
   */
  const fitted = useFittedArguments(name, args);
  const toolCall = useMemo(
    () => ({
      id: toolCallId,
      type: "function" as const,
      function: { name, arguments: fitted },
    }),
    [toolCallId, name, fitted],
  );

  /*
   * Another harness's tool under one of Claude Code's names is drawn as any other tool is.
   *
   * So is a drawing (`render_ui`) that reaches a row: only one the runtime said drew nothing does
   * (`toVisibleChatItems`), and CopilotKit's own renderer for it draws an empty fragment whatever the
   * result, which left "Didn't draw an interface" unsaid and the row an empty gap.
   */
  const drawn =
    foreignCodingCall(name, args) || name === RENDER_UI_TOOL
      ? null
      : renderToolCall({
          toolCall,
          // Handed to the page and waiting there is not answered: a question would be drawn as over.
          ...(result === undefined || onlyForwarded(result)
            ? {}
            : {
                toolMessage: {
                  id: `${toolCallId}-result`,
                  role: "tool",
                  toolCallId,
                  content: result,
                },
              }),
        });

  const place = useMemo(
    () => ({ toolCallId, latest, spokeAfter }),
    [toolCallId, latest, spokeAfter],
  );

  return (
    <ToolRenderBoundary
      // A card that can't be drawn is the call's plain line, named and opening to its answer.
      fallback={
        <PlainToolLines
          steps={[{ id: toolCallId, name, args, result }]}
          place={{ toolCallId, latest }}
        />
      }
      final={toolCallFinal(args, result)}
      name={toolCallName(name)}
      resetKey={toolCallInput(args, result)}
    >
      <ToolPlaceContext.Provider value={place}>
        {/*
         * A TOOL WITH NO REGISTERED RENDERER STILL HAPPENED, and since tools moved to the server
         * that is now the ordinary case rather than the exception: MCP tools execute in the runtime
         * and register no renderer here at all. `renderToolCall` still draws the components the app
         * registers, and everything else lands below.
         *
         * What was called, shimmering until its result arrives, and then the server's own words
         * drawn the way a Bot's prose is drawn.
         *
         * WHILE OPENBOT ASKS ABOUT IT, ITS CARD IS DRAWN HERE INSTEAD. The server stops the turn and
         * opens a request for the person, and this line would otherwise shimmer with no way to
         * answer it but the Bots page. The same card a computer step draws (see `approval-tools`),
         * read from the same inbox, and the line comes back once it is decided.
         */}
        {drawn ?? (
          <InlineApproval
            toolCallId={toolCallId}
            fallback={
              // OpenBot settings' tools draw their own cards (components/settings-tools), loaded
              // where one is drawn; the call's plain line holds its place until it is in.
              hasSettingsToolCard(name) ? (
                <LazySettingsToolCall
                  args={args}
                  fallback={
                    <ServerToolLine
                      args={args}
                      name={name}
                      place={{ toolCallId, latest }}
                      result={result}
                    />
                  }
                  name={name}
                  place={{ toolCallId, latest }}
                  result={result}
                />
              ) : (
                <ServerToolLine
                  args={args}
                  name={name}
                  place={{ toolCallId, latest }}
                  result={result}
                />
              )
            }
          />
        )}
      </ToolPlaceContext.Provider>
    </ToolRenderBoundary>
  );
});

/**
 * The cards another Bot drew with its answer, set in under that Bot's face, where its words are.
 *
 * The answer's words are drawn beside the asked Bot's avatar (`answeredBy`), and the cards it drew
 * come in the same message but are rows of their own. Drawn at the column's edge, a picture the
 * asked Bot made sat under its words but outside its block, as if the asking Bot had made it (found
 * by the end-to-end test). The indent is the avatar's width and the gap beside it, so the card's
 * edge lines up with the words' edge. Any other row is drawn as it was, with nothing around it.
 */
function SpeakerIndent({
  speaker,
  children,
}: {
  speaker: string | undefined;
  children: ReactNode;
}) {
  if (!speaker) return children;
  return (
    <div className="pl-8" data-answer-from={speaker}>
      {children}
    </div>
  );
}

/**
 * A row of tool calls, drawn by ONE component whatever it holds, so a row is never rebuilt as its
 * calls change. A lone call is the line or card it always was; a run, or a browser step, is the
 * folded group. Both a `tools` group and a single `tool` item come through here, because a lone call
 * can be either over its life (it stops folding once its answer asks the person) under one key; see
 * `groupToolSteps`.
 */
/**
 * A ROW CUT OFF AT THE END OF A JOB AT WORK IS BEING CARRIED ON, NOT INTERRUPTED: its cut-off steps
 * as still under way, or null when none of them was cut off. SEEN IN REAL USE: after
 * Hand back, the step that had waited on the person read "Run a command, interrupted pwd" until the
 * carried turn answered it ("Ran a command"). The server runs that step first in the carried turn
 * (its held step), so nothing was interrupted. The word a cut-off step says is read from the job's
 * state: "Stopped" where the person's Stop ended it (`JobStoppedByYou`); under way while the job is at
 * work and nothing has come after it (carried on after Hand back, an answer or an approval);
 * "interrupted" only for a cut-off nobody chose that nothing carries on.
 */
function carriedOnAtEnd<
  Step extends { result?: string; toolCall: { id: string } },
>(
  steps: readonly Step[],
  held: ReadonlySet<string>,
  atEnd = true,
): Step[] | null {
  /*
   * Never a step the person's take over cut (`heldSteps`): it reads held for good, live, after a
   * reload and after Hand back (`cutOffWordFor`). The turn the hand back queues answers it as cut
   * off and the Bot takes its next step afresh, so it is not under way again. FOUND IN 1.5: after
   * Hand back the step a take over cut read running beside the Bot's next step, then interrupted.
   */
  const cut = (step: Step) =>
    atEnd && !held.has(step.toolCall.id) && cutOffStep(step.result);
  if (!steps.some(cut)) return null;
  return steps.map((step) => {
    if (!cut(step)) return step;
    const { result: _cutOff, ...underWay } = step;
    return underWay as Step;
  });
}

type ToolRowProps = {
  id: string;
  steps: ToolGroup["steps"];
  active: boolean;
  /** The row's turn is still running. See `TurnInFlightContext`. */
  inFlight: boolean;
  latest: boolean;
  /**
   * The row is after the person's last message, even while a run there still winds down: where a
   * take over cut the job, its steps read held (`cutOffWordFor`). Absent: `latest`.
   */
  sinceLastMessage?: boolean;
  /** The Bot said something after this row in its turn. See `ToolPlace`. */
  spokeAfter: boolean;
  expanded?: boolean;
  /** A run of calls drawn as plain lines (a `tools` group), which folds, even a run of one. */
  folds?: boolean;
  /**
   * A lone step drawn as the folded line of work rather than as its own line: a send that delivered
   * nothing and that its reply made good (`mendedSends`), or any card or line of a call that didn't
   * work and that its turn got past (`recoveredSteps`): a settings card that read "Couldn't be read"
   * above the retry that worked.
   */
  workAlone?: boolean;
  /** The steps that didn't work and that their finished turn got past (`recoveredSteps`). */
  recovered: ReadonlySet<string>;
  /**
   * Every step has its answer and the Bot is working out what to do next: the line says so itself
   * ("Thinking", shimmering) rather than a line of its own under it (`thinkingInLine`).
   */
  thinking?: Waiting;
};

/**
 * Whether a tool row would draw the same thing. `groupToolSteps` builds new step objects and a new
 * array on every render (it has to: the agent mutates the messages in place), so the default memo
 * check saw a change on every token of a reply streaming below and redrew every finished tool group
 * in the history, markdown inside collapsed details included. What a row draws is its steps' calls
 * and results, and those are what is compared. Exported for its test.
 */
export function sameToolRow(a: ToolRowProps, b: ToolRowProps): boolean {
  return (
    a.id === b.id &&
    a.active === b.active &&
    a.inFlight === b.inFlight &&
    a.latest === b.latest &&
    a.sinceLastMessage === b.sinceLastMessage &&
    a.spokeAfter === b.spokeAfter &&
    a.expanded === b.expanded &&
    a.folds === b.folds &&
    a.workAlone === b.workAlone &&
    a.thinking === b.thinking &&
    a.steps.length === b.steps.length &&
    a.steps.every((step, index) => {
      const other = b.steps[index];
      return (
        other !== undefined &&
        step.id === other.id &&
        a.recovered.has(step.id) === b.recovered.has(other.id) &&
        step.result === other.result &&
        step.toolCall.function.name === other.toolCall.function.name &&
        step.toolCall.function.arguments === other.toolCall.function.arguments
      );
    })
  );
}

/**
 * Whether a row of calls is drawn as steps (`ToolActivity`), not as a lone call's own line or card
 * (`ToolCallBody`). A run is steps, and so is a lone browser step, and a subtask, which is drawn as
 * work even alone, so a second call joining it does not change its shape.
 *
 * A LONE STEP ON AN APP IS ITS APP'S LINE FROM ITS FIRST FRAME (`folds`). "Fetch emails", alone, was
 * a line of its own; when the Bot fetched again, the two were a run, and a run is its app's line, so
 * the same row read "Fetch emails", then "Using Gmail…". Now it is "Using Gmail…" from the first
 * call, "Used Gmail" once answered, and opens to "Fetch emails": a second call joins it and only the
 * list under it grows.
 *
 * `openAmongRows`: drawn open among a conversation's "Worked for" line's rows, where a lone call the
 * server ran is a step as theirs are. "Looked for a tool" was a muted line in a gray circle, a gap
 * above "Find free slots"; it is one more entry in the list, with its own mark. A call the app draws
 * itself (a command and its terminal) keeps its own card there.
 */
export function drawnAsSteps(
  steps: ToolGroup["steps"],
  isDrawn: (name: string) => boolean,
  { folds, openAmongRows }: { folds: boolean; openAmongRows: boolean },
): boolean {
  const [only] = steps;
  if (steps.length !== 1 || !only || isBrowserStep(only)) return true;
  const name = only.toolCall.function.name;
  if (name === SUBAGENT_TOOL) return true;
  if (folds && appOfCall(name)) return true;
  return openAmongRows && (name.startsWith("mcp__") || !isDrawn(name));
}

/** The calls among a folded line's rows, in order: a run of lines' steps, and a call drawn alone. */
function callsIn(rows: readonly { item: TranscriptItem }[]) {
  return rows.flatMap(({ item }) =>
    item.kind === "tools" ? item.steps : item.kind === "tool" ? [item] : [],
  );
}

/*
 * Exported for the lines of a shared conversation and a group (`BotTurnSteps`, turn-steps.tsx): every
 * conversation draws a Bot's tool calls through this one row, so a chart, a card or a file is the
 * same wherever a Bot drew it.
 */
export const ToolRow = memo(function ToolRow({
  id,
  steps,
  active,
  inFlight,
  latest,
  sinceLastMessage,
  spokeAfter,
  expanded,
  folds,
  workAlone,
  recovered,
  thinking,
}: ToolRowProps) {
  const [only] = steps;
  const isDrawn = useDrawnTool();
  useReportsDesktopActivity(steps, active);
  /*
   * A ROW THAT THROWS IS ITS CALLS' PLAIN LINES, not the conversation's error screen. Only a lone
   * call's own card had a boundary, and a lone call on an app became a step row (`drawnAsSteps`), so
   * a throw anywhere in a row of steps took the whole conversation down with it.
   */
  const plain = steps.map((step) => ({
    id: step.toolCall.id,
    name: step.toolCall.function.name,
    args: step.toolCall.function.arguments,
    result: step.result,
  }));
  /*
   * A step cut off in the latest turn of a conversation whose job the person stopped was cut off by
   * their Stop: it says "Stopped", the job's word. One a take over cut says "held", while the job is
   * held and for good after (`cutOffWordFor`). Any other cut-off nobody chose, "interrupted".
   */
  const stoppedByYou = useContext(JobStoppedByYou);
  const held = useContext(JobHeldSteps);
  const word = cutOffWordFor({
    stepIds: steps.map((step) => step.toolCall.id),
    latest,
    ...(sinceLastMessage === undefined ? {} : { sinceLastMessage }),
    stoppedByYou,
    held,
  });
  return (
    <CutOffWordContext.Provider value={word}>
      <TurnInFlightContext.Provider value={inFlight}>
        <ToolRenderBoundary
          fallback={<PlainToolLines steps={plain} />}
          final={plain.every((step) => toolCallFinal(step.args, step.result))}
          name={only ? toolCallName(only.toolCall.function.name) : ""}
          resetKey={plain
            .map(
              (step) =>
                `${step.id}\u0001${toolCallInput(step.args, step.result)}`,
            )
            .join("\u0002")}
        >
          <Arriving>
            {only &&
            !workAlone &&
            !drawnAsSteps(steps, isDrawn, {
              folds: Boolean(folds),
              openAmongRows: Boolean(expanded && folds),
            }) ? (
              <ArgumentsArrivingContext.Provider value={active}>
                <LineWaiting.Provider value={thinking}>
                  <ToolCallBody
                    args={only.toolCall.function.arguments}
                    latest={latest}
                    name={only.toolCall.function.name}
                    result={only.result}
                    spokeAfter={spokeAfter}
                    toolCallId={only.toolCall.id}
                  />
                </LineWaiting.Provider>
                {/* A computer step with a card of its own (a command) that the computer stopped for the person. */}
                <BrowserWaitFor steps={steps} />
              </ArgumentsArrivingContext.Provider>
            ) : !expanded && steps.every(isSubtaskCall) ? (
              // Subtasks are rows of their own, each opened to its steps (`SubtaskRows`).
              <SubtaskRows
                active={active}
                group={{ kind: "tools", id, steps }}
              />
            ) : (
              <ToolActivity
                active={active}
                expanded={expanded}
                group={{ kind: "tools", id, steps }}
                recovered={recovered}
                {...(thinking ? { thinking } : {})}
              />
            )}
          </Arriving>
          {/*
           * An app's answer, drawn as its card under the row that read it (`ConnectorResultCards`):
           * a calendar's events as a day's agenda, emails as a mailbox's rows. Inside a turn's folded
           * line none is drawn here: the line draws its steps' cards under itself.
           */}
          <ConnectorResultCards calls={steps} />
        </ToolRenderBoundary>
      </TurnInFlightContext.Provider>
    </CutOffWordContext.Provider>
  );
}, sameToolRow);

/**
 * Calls drawn as their plain lines, each in a boundary of its own: what a card or a row of steps
 * that threw is drawn as. A line that fails too is the failure line, named as the app names it.
 */
function PlainToolLines({
  steps,
  place,
}: {
  steps: readonly {
    id: string;
    name: string;
    args: string;
    result: string | undefined;
  }[];
  place?: CardPlace;
}) {
  return (
    <div className="flex flex-col">
      {steps.map((step) => (
        <ToolRenderBoundary
          final={toolCallFinal(step.args, step.result)}
          key={step.id}
          name={toolCallName(step.name)}
          resetKey={toolCallInput(step.args, step.result)}
        >
          <ServerToolLine
            args={step.args}
            name={step.name}
            {...(place ? { place } : {})}
            {...(step.result === undefined ? {} : { result: step.result })}
          />
        </ToolRenderBoundary>
      ))}
    </div>
  );
}

/**
 * A tool the runtime executed, drawn for the person watching.
 *
 * Named from the reader's side: what was done, against which server, with the server's own words
 * behind a disclosure. The identifier the model was offered never reaches the screen.
 *
 * Exported for its tests, which draw it without the CopilotKit provider `ToolCallBody` needs.
 */
export function ServerToolLine({
  name,
  args,
  result,
  place,
}: {
  name: string;
  /** What the call was given, as the model wrote it. Read only for what a step acted on. */
  args?: string;
  result?: string;
  /** Where this call sits in the conversation, for an app card that may carry the task on. */
  place?: CardPlace;
}) {
  const running = result === undefined;
  // Answered, and the Bot is working out its next move: this line says so (`LineWaiting`).
  const waiting = useContext(LineWaiting);
  // Cut off by the person's Stop, or by nothing anyone chose (`CutOffWordContext`).
  const cutOffWord = useCutOffWord();
  // A Windows step that didn't happen, waits for its computer, or ended unknown (`desktopStepEnding`).
  const desktop = desktopStepEnding(name, result);
  // Cut off with its outcome unknown: named as it is while under way, since nobody knows it was done.
  // An ask put to the person that their Stop ended unanswered: named as done, and said Stopped.
  const askStopped = askStoppedByYou(name, result, cutOffWord);
  const interrupted = cutOffStep(result) || desktop === "unknown" || askStopped;
  // Waiting for its computer to start: what was asked, not done yet ("Open program, not done yet").
  const starting = desktop === "starting";
  // Held for the check against what the Bot read: named as it was about to be, since nothing went out.
  const held = heldForCheck(result);
  /*
   * Skipped for the person by a run nobody watched: drawn as its approval stands now, never in the
   * words the Bot was given (`useSkippedStep`). Named as it was about to be until it is done.
   */
  const inPlace = useToolPlace();
  const later = useSkippedStep(
    result,
    inPlace?.toolCallId ?? place?.toolCallId,
  );
  const named = readToolName(
    name,
    running ||
      (interrupted && !askStopped) ||
      held ||
      (later !== undefined && later.state !== "done"),
  );
  const role = researchRoleOfCall(name);
  const appId =
    !role && name.startsWith("mcp__") ? name.split("__")[1] : undefined;
  const folders = useContext(FolderNamesContext);
  const appName = useAppName();
  if (later)
    return (
      <SkippedStepLine
        icon={
          appId ? (
            <AppMark appId={appId} name={appName(appId)} />
          ) : (
            <ServerStepIcon name={name} />
          )
        }
        attempted={ownToolAttempt(name) ?? named.label}
        detail={
          appId &&
          (named.detail === appId || named.detail === connectorName(appId))
            ? undefined
            : named.detail
        }
        later={later}
        past={readToolName(name, false).label}
      />
    );
  // The file a file step read or saved, as a computer's own file steps name it; a step on a folder
  // on the person's computer names the folder too ("todo.txt in share"). An app's step doesn't say
  // its app's name: its logo does, and names it on hover (`AppMark`).
  const detail =
    (appId && (named.detail === appId || named.detail === connectorName(appId))
      ? undefined
      : named.detail) ??
    folderStepSubject(name, args, folders) ??
    ownToolSubject(name, args) ??
    // The attached file a read was of, by the name its answer carries.
    (name === READ_ATTACHMENT_TOOL && result !== undefined
      ? attachmentReadName(asText(result))
      : undefined);
  /*
   * A refusal is not a result, and must not read like one.
   *
   * The server says which it is rather than the browser inferring it from the wording, because the
   * wording is a policy message an administrator can rewrite and the first rephrasing would break
   * any guess made here. See REFUSAL_MARKER in the server.
   */
  const answer = result === undefined ? undefined : asText(result);
  // Behind the marker, or a step the person declined on the conversation's card. See `refusalOf`.
  const reason = refusalOf(answer);
  const refused = reason !== undefined;
  // Asked for a tool it was never offered: it didn't work, and what the runtime said was for the model.
  const unoffered = unofferedTool(result);
  const failed =
    !refused &&
    !interrupted &&
    (unoffered || toolResultFailed(result) || desktop === "failed");
  /*
   * A search with its results in reads as done. A research step is named for what it does ("Search
   * the web"), which on a line of its own, finished, read as a search still going on; folded with
   * other steps it has always read "Searched the web".
   */
  const label =
    role === "search" && !running && !interrupted && !refused && !failed
      ? "Searched the web"
      : starting
        ? (ownToolAttempt(name) ?? named.label)
        : named.label;
  /*
   * The marker is for this component, not for the reader. Left in, a refusal reads "Blocked" in the
   * label and then "Refused." again in the first two words of the body, which is the same fact three
   * times over by the end of the sentence. Stripped here rather than on the server, because the
   * server's copy is what the model is told and "Refused." in front of a reason is right for it.
   */
  const body = refused ? reason : answer;
  // A Team Bot asking to use this person's own account draws its consent card, not the sentence.
  const consent = refused ? readTeamBotConsent(body) : null;
  if (consent) return <TeamBotConsentCard {...consent} />;
  /*
   * An app this call could not use draws a card with the step that fixes it, not the name of a
   * screen: a refusal carrying the marker, or the answer of the one tool whose whole job is to put
   * that card on screen. Only that tool's ordinary answer is read for a marker — any other result
   * is somebody else's text, and a card must not be conjured out of it.
   */
  const card = refused
    ? readConnectPrompt(body)
    : name === SHOW_APP_ACCESS_TOOL
      ? readConnectPrompt(answer)
      : null;
  if (card) return <AppAccessCard place={place} prompt={card} />;
  // Asked to connect one more account at an app: its sign-in, started from the card.
  const another =
    !refused && name === SHOW_APP_ACCESS_TOOL
      ? readAnotherAccountPrompt(answer)
      : null;
  if (another) return <AnotherAccountCard prompt={another} />;
  /*
   * THAT TOOL'S OTHER ANSWERS ARE FOR THE MODEL. An app nobody can name comes back as plain text
   * telling the Bot to say so plainly and not to browse to it — an instruction, which read by the
   * person looks like the Bot being told off in front of them. The line still says the check
   * happened; the Bot's own reply says what it found.
   */
  /*
   * A folder step that did not happen says which file and why on its line, as a step on the Bot's
   * own computer does ("Blocked: Save a file  notes.txt · You declined it."), and the reason is said
   * in the person's words, not the sentence written for the Bot.
   */
  const folderRefusal =
    refused && name.startsWith("host_")
      ? [detail, outcomeForPerson(reason ?? "")].filter(Boolean).join(" · ")
      : undefined;
  const shown =
    name === SHOW_APP_ACCESS_TOOL || folderRefusal !== undefined
      ? undefined
      : askStopped
        ? STOPPED_ASK_SENTENCE
        : interrupted
          ? // What the Bot was told is for the Bot. The person is told what happened.
            cutOffSentence(cutOffWord)
          : held
            ? HELD_FOR_CHECK_SENTENCE
            : unoffered
              ? UNOFFERED_TOOL_SENTENCE
              : refused && body
                ? outcomeForPerson(body)
                : answersTheModel(name)
                  ? // Written for the model. A tool search opens to the tools it found, in words.
                    name === SEARCH_TOOLS
                    ? foundToolsInWords(answer)
                    : undefined
                  : // A folder step's answer for the model (JSON, grant ids) is said in words or left out,
                    // and so is any of OpenBot's own steps' (`ownStepBody`): never a JSON block.
                    ownStepBody(name, folderStepBody(name, body));
  /*
   * A web search or a page read opens to the pages it found, not to the provider's JSON. The list
   * bounds itself (a few results, each cut to a few lines), so the line does not scroll around it.
   */
  const sources =
    role && shown && !refused && !failed && !interrupted
      ? readResearchSources(shown)
      : null;
  // While the Bot thinks after this step, the line says "Thinking" (or counts down a retry), its
  // icon kept, and no detail.
  const saying = waiting;
  // A page read names the page it read, by its title and its site, as the same step in a list does.
  const read = role === "fetch" ? (pageReadName(sources) ?? detail) : detail;
  if (role && sources)
    return (
      <ToolLine
        {...(read && !saying ? { detail: read } : {})}
        bare
        icon={<ServerStepIcon name={name} />}
        label={saying ?? label}
        running={running || saying !== undefined}
        announce={saying !== undefined}
      >
        <ResearchResults
          label={RESEARCH_RESULTS_LABELS[role]}
          sources={sources}
        />
      </ToolLine>
    );
  return (
    <ToolLine
      {...((folderRefusal ?? detail) && !saying
        ? { detail: folderRefusal ?? detail }
        : starting && !saying
          ? { detail: STILL_STARTING_DETAIL }
          : {})}
      // A blocked step did not happen: "Blocked: Save a file", never "Blocked: Saved a file".
      {...(refused ? { attempted: ownToolAttempt(name) ?? undefined } : {})}
      // And one that did not work, where its label would say it happened: "Didn't draw an interface".
      {...(failed && ownToolFailedLabel(name)
        ? { failedLabel: ownToolFailedLabel(name) ?? undefined }
        : {})}
      icon={
        appId ? (
          <AppMark appId={appId} name={appName(appId)} />
        ) : (
          <ServerStepIcon name={name} />
        )
      }
      label={saying ?? label}
      refused={refused}
      failed={failed}
      interrupted={interrupted}
      notYet={starting}
      running={running || saying !== undefined}
      announce={saying !== undefined}
    >
      {shown ? (
        <BotMarkdown components={markdownComponents} plugins={markdownPlugins}>
          {forDisplay(shown)}
        </BotMarkdown>
      ) : null}
    </ToolLine>
  );
}

/*
 * Moved beside the turns it also decides; re-exported for the callers that read it from here. And
 * the lightbox's picture, now in attachment-view.tsx, where the transcript's tests import it from.
 */
export { isPersonSentMessage, LightboxPicture };

/**
 * WHERE THE CONVERSATION HAS GOT TO, for an app card that may carry its task on once the app is
 * ready (see `lib/copilot/carry-on.ts`): the index from which a row is still the latest thing, or
 * past the end when none is.
 *
 * A card is the latest thing while nothing has been said to the Bot since it, nothing is queued, and
 * the Bot is not working: past that, the conversation has moved on, and an older task is not picked
 * up again underneath it. ANY USER TURN COUNTS, a routine firing included — unlike the scroll
 * machinery's `isPersonSentMessage`. A firing is not the person speaking, but it is a new task the
 * Bot has answered, and "please carry on" sent after it would land on the routine's work rather than
 * on the task the card interrupted. Exported so it can be checked without mounting anything.
 */
export function latestFrom(
  items: readonly TranscriptItem[],
  { busy, queued }: { busy: boolean; queued: number },
): number {
  if (busy || queued > 0) return items.length;
  return (
    items.findLastIndex(
      (item) =>
        (item.kind === "text" && item.role === "user") ||
        item.kind === "attachments",
    ) + 1
  );
}

/**
 * The turn a row belongs to.
 *
 * The attachments row is identified as `${messageId}:attachments` by `toVisibleChatItems`, so that
 * it and the caption beneath it can be told apart while still belonging to one turn. The id of the
 * message they were sent in is the part before the last colon.
 */
function turnOf(item: TranscriptItem): string {
  if (item.kind !== "attachments") {
    return item.id;
  }
  const separator = item.id.lastIndexOf(":");
  return separator === -1 ? item.id : item.id.slice(0, separator);
}

/**
 * Which rows the scroller may lift to the top of the viewport: THE FIRST ROW OF EACH TURN THE
 * PERSON SENT, and only that one.
 *
 * The scroller reads `data-scroll-anchor` off the rows appended in one go, takes the first it finds
 * and scrolls it to the top with a peek of the answer above it — but finding MORE THAN ONE among
 * that same batch it gives up on the ambiguity and jumps to the end instead. One turn is very often
 * several rows: a caption and its screenshot, or three files pasted together, all arrive at once.
 * So "every row a person sent" is not the rule; "the first row of every turn a person sent" is, and
 * the difference between them is the whole anchoring behaviour of an ordinary captioned message.
 *
 * A Bot's prose is never an anchor — the anchor exists to hold the QUESTION at the top while the
 * answer streams in underneath it — and neither is a routine firing, which arrived wearing
 * `role: "user"` without anybody having typed anything.
 *
 * Order is `toVisibleChatItems`' order, which puts a turn's attachments before its caption, so a
 * turn carrying a file is anchored on the first file and a plain one on its text. That is the right
 * end to hold: the picture is the top of what the person sent, and anchoring on the caption
 * underneath it would scroll the picture off the top of the pane.
 */
function anchorRowIds(items: readonly TranscriptItem[]): Set<string> {
  const anchors = new Set<string>();
  const claimed = new Set<string>();

  for (const item of items) {
    const sent =
      item.kind === "attachments" ||
      (item.kind === "text" && isPersonSentMessage(item.role, item.text));
    if (!sent) continue;

    const turn = turnOf(item);
    if (claimed.has(turn)) continue;
    claimed.add(turn);
    anchors.add(item.id);
  }

  return anchors;
}

/**
 * The only way to actually enforce exhaustiveness over `VisibleChatItem`: the
 * `item` parameter is typed `never`, so a branch that reaches here with a
 * member of the union still unhandled fails to compile, rather than a
 * trailing `: null` that accepts anything and renders nothing for it.
 */
function assertNever(_item: never): null {
  return null;
}

const SEND_SCROLL_MS = 700;

/**
 * Whether the viewport should glide for a beat because the person just sent something.
 *
 * ONLY FOR A SEND MADE WHILE THE CONVERSATION IS OPEN. The newest person-sent id also changes while
 * history is restored, batch by batch, and gliding then animated the scroller's jump to the bottom
 * of a channel being opened: the conversation visibly loaded and then slid. The first id seen once
 * history is in is the baseline, never a send.
 *
 * And history keeps arriving after that baseline, too: the gateway snapshot can lag the store, so
 * the stored thread merges in once the restore gate lifts (a join still answering at its deadline
 * shows what has arrived so far); a slow voice service delivers its cards late; a roster re-read
 * can add a turn. Any of those can bring a newer user message, which is the same signal a send
 * gives, so the glide also asks what arrived with the new id: see `arrivedAsOneSend`.
 *
 * Exported so it can be checked without mounting anything.
 */
export function shouldGlideOnSend({
  previous,
  next,
  restoring,
  reducedMotion,
  oneSend,
}: {
  previous: string | null;
  next: string | null;
  restoring: boolean;
  reducedMotion: boolean;
  /** Whether the rows that arrived with the new id are one send: see `arrivedAsOneSend`. */
  oneSend: boolean;
}): boolean {
  return (
    !restoring &&
    !reducedMotion &&
    previous !== null &&
    next !== null &&
    previous !== next &&
    oneSend
  );
}

/**
 * Whether the rows that arrived in one commit are a single send from the person.
 *
 * A send is one turn of the person's own: their words, and the files sent with them, which are a
 * row of their own (`${messageId}:attachments`), so a send with a file and words is two rows. The
 * Bot's answer arrives after it, in renders of its own. History is anything else arriving at once:
 * more than one of the person's turns (the stored thread merging in), or the Bot's rows alongside
 * theirs (a turn read back with its answer). That never glides.
 *
 * `arrived` is the rows whose ids were not in the transcript at the last commit, in order.
 * Exported so it can be checked without mounting anything.
 */
export function arrivedAsOneSend(arrived: readonly TranscriptItem[]): boolean {
  const first = arrived[0];
  if (first === undefined) return false;
  const turn = turnOf(first);
  return arrived.every(
    (item) =>
      turnOf(item) === turn &&
      (item.kind === "attachments" ||
        (item.kind === "text" && isPersonSentMessage(item.role, item.text))),
  );
}

/**
 * The person's rows that arrived in this view as a send: the only rows the scroller may lift.
 *
 * THE SCROLLER LIFTS ANY PERSON'S MESSAGE APPENDED TO IT, AS IF IT HAD JUST BEEN SENT. It finds a
 * new turn by position (see the block drawn first in the scroll content) and lifts the first
 * `data-scroll-anchor` row among the rows appended to the top of the view, with the room under it
 * for the reply. But history keeps arriving after a conversation is drawn: the read taken with the
 * join can be a moment behind, so the turn that ended just before the conversation opened comes in
 * with the replay or the read after it; a conversation gone back to is drawn from what was kept and
 * the read brings what was said meanwhile, on a phone say. Each of those brought a turn, the
 * scroller lifted its question to the top, and the conversation opened partway up its history with
 * its newest message below the fold and the scroll-to-end button showing (the 1.2.4 Windows upgrade
 * test). And a row the history drew stayed an anchor the scroller had never lifted, so a later
 * change that kept the number of rows had it lift the first of them instead (its `Ge`).
 *
 * So a row is an anchor only if it arrived as a send, told apart from history as the glide tells
 * them apart (`arrivedAsOneSend`): one turn of the person's own, in a commit of its own, after the
 * conversation was drawn. Everything the conversation opened with, and everything that arrived
 * with history, is drawn without one, and the scroller then follows the end as it does for any
 * other row.
 *
 * Decided in render, because the attribute has to be on the row in the commit that adds it: that is
 * when the scroller looks. Against the rows of the last commit, so a render run twice (StrictMode)
 * decides the same both times. Forgotten while restoring, so a conversation opened again starts with
 * no sends.
 */
function useSentHere(
  items: readonly TranscriptItem[],
  restoring: boolean,
): ReadonlySet<string> {
  const committedRef = useRef<ReadonlySet<string> | null>(null);
  const sentRef = useRef<Set<string>>(new Set());
  if (restoring) {
    if (sentRef.current.size > 0) sentRef.current = new Set();
  } else if (committedRef.current !== null) {
    const committed = committedRef.current;
    const arrived = items.filter((item) => !committed.has(item.id));
    if (arrivedAsOneSend(arrived))
      for (const item of arrived) sentRef.current.add(item.id);
  }
  useLayoutEffect(() => {
    committedRef.current = restoring
      ? null
      : new Set(items.map((item) => item.id));
  });
  return sentRef.current;
}

function useSmoothSendScroll(
  viewport: React.RefObject<HTMLDivElement | null>,
  newestUserMessageId: string | null,
  restoring: boolean,
  onSend: () => void,
  items: readonly TranscriptItem[],
) {
  const reducedMotion = useReducedMotion();
  const seenRef = useRef<string | null>(null);
  /*
   * Whether the conversation has been seen open since it was restored. Separate from `seenRef`:
   * the glide needs a previous message to compare with, but a send does not. In a routine's channel
   * that holds only firings, the person's first message has nothing before it and is still a send.
   */
  const openRef = useRef(false);
  /*
   * The rows on screen at the last commit, and whether what this commit added is one send.
   *
   * WORKED OUT IN AN EFFECT THAT RUNS ON EVERY COMMIT, NOT IN RENDER. Render can run more than once
   * for one commit (StrictMode does it on every update in development), and a count kept in render
   * saw the send the first time and nothing the second, so a send never glided. A commit happens
   * once. And on every commit, not only when the newest person-sent id changes: the Bot's rows
   * arrive in commits of their own, and must be counted as seen by the time the next send lands.
   * Declared before the glide's effect, so it has run by the time that one reads it.
   */
  const committedIdsRef = useRef<ReadonlySet<string> | null>(null);
  const oneSendRef = useRef(false);
  useLayoutEffect(() => {
    const committed = committedIdsRef.current;
    oneSendRef.current =
      committed !== null &&
      arrivedAsOneSend(items.filter((item) => !committed.has(item.id)));
    committedIdsRef.current = new Set(items.map((item) => item.id));
  });

  useLayoutEffect(() => {
    const element = viewport.current;
    const previous = seenRef.current;
    const wasOpen = openRef.current;
    // Nothing is recorded while restoring, so the first id after it is a baseline (see above).
    seenRef.current = restoring ? null : newestUserMessageId;
    openRef.current = !restoring;

    // A send picks following back up whatever the motion setting; only the glide depends on it.
    if (
      wasOpen &&
      !restoring &&
      newestUserMessageId !== null &&
      newestUserMessageId !== previous
    ) {
      onSend();
    }

    if (
      element === null ||
      !shouldGlideOnSend({
        previous,
        next: newestUserMessageId,
        restoring,
        reducedMotion: reducedMotion ?? false,
        oneSend: oneSendRef.current,
      })
    ) {
      return;
    }

    element.style.scrollBehavior = "smooth";
    const timer = window.setTimeout(() => {
      element.style.scrollBehavior = "";
    }, SEND_SCROLL_MS);

    return () => {
      window.clearTimeout(timer);
      element.style.scrollBehavior = "";
    };
  }, [newestUserMessageId, onSend, reducedMotion, restoring, viewport]);
}

/**
 * Opens the conversation on a row instead of its end (`opening-place.ts`), when the end would cut the
 * row's start off, and holds it there until the person moves. Renders nothing; inside the scroller to
 * reach it, and after it, so its layout effect runs once the scroller has landed at the end in the
 * same commit, before anything is painted.
 *
 * THROUGH THE SCROLLER, NOT AROUND IT. Its own move to a message leaves it no longer following the
 * end, so the rows the Bot is still writing below add under the person rather than carrying them
 * down; its scroll-to-end button then shows, the way back to the newest message.
 */
function OpenOn({
  id,
  onBackToEnd,
  onLanded,
  onMoved,
  viewportRef,
}: {
  id: string | null;
  /**
   * It opened on the row, off the end: the transcript stops following the end, as after a jump from
   * the rail, so neither the scroller nor a reply being written takes the view back down.
   */
  onLanded: () => void;
  /** The row it opened on gave way to one that needs no move: back to the end, following it. */
  onBackToEnd: () => void;
  /** The person scrolled, pressed, typed or touched: where it opened is theirs from now on. */
  onMoved: () => void;
  viewportRef: React.RefObject<HTMLDivElement | null>;
}) {
  const { scrollToMessage } = useMessageScroller();
  useEffect(() => untilThePersonMoves(onMoved), [onMoved]);
  /*
   * Whether the view was moved off the end for a row: one found again (the newest turn arriving a
   * moment late) starts from the end, as the scroller left it, and is landed on only if it needs it.
   */
  const movedRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (id === null || viewport === null) return;
    const movedFor = movedRef.current;
    movedRef.current = null;
    const release = openOnRow(id, viewport, () => {
      const moved = scrollToMessage(id, { align: "start" });
      if (moved) {
        movedRef.current = id;
        onLanded();
      }
      return moved;
    });
    if (movedFor !== null && movedFor !== id && movedRef.current === null)
      onBackToEnd();
    return release;
  }, [id, viewportRef, scrollToMessage, onLanded, onBackToEnd]);
  return null;
}

/** The transcript's one `LateRenderersWatch`, with what it needs from the provider and the server. */
function TranscriptRenderersWatch({
  onVersion,
}: {
  onVersion: (version: number) => void;
}) {
  const { copilotkit } = useCopilotKit();
  const { data: capabilities } = useQuery(deploymentCapabilitiesQueryOptions());
  return (
    <LateRenderersWatch
      core={copilotkit}
      onVersion={onVersion}
      settled={capabilities?.generativeUi}
    />
  );
}

/**
 * How far a row of app steps is drawn up under one drawn like it, so the two sit as two steps of one
 * list do, 8px apart: a "Worked for" line's rows are 12px apart, and an open list of steps keeps 4px
 * above and below it, a call on a line of its own 6px.
 */
const JOINED = { list: "-mt-3", line: "-mt-4" } as const;

/**
 * Whether a row with an app's steps is drawn as an open list of them or as one call's line: in a
 * "Worked for" line, a run of them is a list, a lone one in a run included (`ToolRow`).
 */
function stepsShape(item: TranscriptItem): "list" | "line" {
  return item.kind === "tools" ? "list" : "line";
}

const NO_CALLS_CARRIED: readonly string[] = [];

export function ChatTranscript({
  mainChat = false,
  hiddenMessages,
  divider,
  onFollowing,
  label,
  threadId,
  conversationId,
  busy = false,
  commandLabels = "",
  intro,
  messages: allMessages,
  onRemoveQueued,
  onSendQueuedNow,
  queued = EMPTY_QUEUE,
  restoring = false,
  unreadOnOpen,
  readThroughOnOpen,
  onReadThrough,
  readOnly = false,
  kept = false,
  carriedCalls = NO_CALLS_CARRIED,
  carriesOn = false,
  older,
  newer,
  stopped,
  refusals = NO_REFUSALS,
  stoppedNotice,
  onCarryOn,
  onSendUnsent,
  stoppedWay,
  onStopResume,
  onContinueStopped,
  onMakeArtifact,
  stoppedDismissed = false,
  onDismissStopped,
  working,
  closing,
  linesAbove,
  reconnecting = null,
  modelFallbacks = NO_FALLBACKS,
  partsNotLoaded = NO_PARTS_NOT_LOADED,
}: ChatTranscriptProps) {
  // Drawn again when a step's result cut short here has been read back whole (`live-window.ts`).
  useSyncExternalStore(onReadBack, readBackCount);
  const redesign = useRedesign();
  // A message the server hasn't confirmed yet, that a waiting correction is linked to (R14).
  const unconfirmed = useUnconfirmedIn(conversationId);
  // A main chat leaves out what a newer word on the same job replaced, with its steps.
  // Where the dock draws what a task waits for, its "needs you" line draws nothing (`drawn-once.ts`).
  const dockOwnsQuestions = useDockOwnsQuestions();
  const messages = withoutDockQuestions(
    withoutHidden(
      withoutHidden(allMessages, hiddenMessages),
      // A Stop is one message: its receipt gives way to its outcome (`supersededAcknowledgements`).
      supersededAcknowledgements(allMessages.map((message) => message.id)),
    ),
    dockOwnsQuestions,
  );
  const isDrawn = useDrawnTool();
  // Which calls draw a component, so one asked for too early is left out. See `shared/tool-steps.ts`.
  const isComponent = useComponentTest();
  /** The transcript's column, shared by the restoring state, the scroller and a group's lines. */
  const column = transcriptColumn;
  /*
   * NOT MEMOISED, AND THAT IS DELIBERATE. `useMemo` keyed on `messages` looks obviously right and
   * silently broke the transcript: the agent hands back the SAME array and mutates it, so the
   * dependency never changed, the cached items were kept forever and a reply never appeared. A Bot
   * that answered looked like a Bot that had not.
   *
   * It was never the expensive part either. Rebuilding this list is a flatMap over messages; the
   * cost was markdown parsing and chart SVGs, and those are skipped by the memoised children below,
   * which is where the 25x came from. This runs per render and is not worth guarding.
   */
  /* Which row each tool step was drawn in, so a row keeps its key; see `groupToolSteps`. */
  const rowIdsRef = useRef(new Map<string, string>());
  // One plan per turn, filling in where it first appeared and drawn done once the Bot has answered
  // (`latestPlanPerTurn`), and one card per artifact per turn, showing the newest version the turn
  // reached (`oneCardPerArtifact`).
  const drawnSoFar = latestPlanPerTurn(
    oneCardPerArtifact(
      dropRepeatedAppCards(toVisibleChatItems(messages, isComponent)),
    ),
    busy || Boolean(stopped),
  );
  const queryClient = useContext(QueryClientContext);
  // What waits on the person's approval, or they answered, stays out of the fold, its card with it.
  const approvalsWaiting = useWaitingToolCalls(queryClient, threadId);
  // The step the Bot's computer waits on the person for, drawn as a card under its line, and kept out of the fold with it.
  const browserWait = useBrowserWait(drawnSoFar);
  const waiting = useMemo(
    () =>
      browserWait
        ? new Set([...approvalsWaiting, browserWait.toolCallId])
        : approvalsWaiting,
    [approvalsWaiting, browserWait],
  );
  /*
   * NOTHING IN A TURN THAT HAS ENDED IS DRAWN UNDER WAY (`settleEndedSteps`): a step it left with no
   * answer is cut off, said with what ended it, live and after a reload. Not what waits on the person,
   * nor what the server carries on.
   */
  const visible = settleEndedSteps(drawnSoFar, {
    live: busy || carriesOn,
    ended: Boolean(stopped),
    keepOpen: carriedCalls.length ? [...waiting, ...carriedCalls] : waiting,
  });
  const items = groupToolSteps(visible, isDrawn, rowIdsRef.current);
  // A send that delivered nothing and that its reply then made good is drawn as work (`mendedSends`).
  const mended = mendedSends(visible);
  // A step that didn't work and that its finished turn got past is not counted as an issue (`recoveredSteps`).
  const recovered = recoveredSteps(visible, busy);
  // Task threads and conversations alike fold only steps: what the Bot writes stays in view.
  const taskThread = isTaskThread(threadId, items, queryClient);
  /*
   * A turn that failed has no answer: what the Bot said is the work it got to, folded under its last
   * line as a turn still going is. A turn that was stopped keeps what it had said and done in view,
   * as it stood when the person pressed Stop (ChatGPT and Claude keep a stopped reply as it was).
   * Found in Chromium CI: the stopped command's own "interrupted" line went into the fold once the
   * stop was said.
   */
  const unanswered =
    Boolean(stopped) && (stopped as TurnEnding).ending !== "stopped";
  // The job at work carries on the step its conversation ends on: its turn reads as working.
  const endsOn = items.at(-1);
  const heldSteps = useContext(JobHeldSteps).steps;
  /*
   * The person's Stop ended the latest turn, a conversation's as a job's: a step it cut off there says
   * "stopped", never "interrupted" (`cutOffWordFor`).
   */
  const stoppedByPerson =
    useContext(JobStoppedByYou) ||
    (Boolean(stopped) && (stopped as TurnEnding).ending === "stopped");
  const carriedAtEnd =
    carriesOn &&
    (endsOn?.kind === "tools" || endsOn?.kind === "tool") &&
    carriedOnAtEnd(
      endsOn.kind === "tools" ? endsOn.steps : [endsOn],
      heldSteps,
    ) !== null;
  const folds = taskThread
    ? foldTurnWork(items, busy || carriedAtEnd, waiting)
    : foldTurnWork(
        items,
        busy || unanswered || carriedAtEnd,
        waiting,
        "conversation",
        // A failed turn folds as one still going does, but nothing of it is under way (`settleEndedSteps`).
        busy || carriedAtEnd,
      );
  // What the task read and made, for its Details pane beside the thread (`thread-work.ts`).
  useEffect(() => {
    if (taskThread && threadId)
      publishThreadWork(threadId, threadWorkOf(visible));
  });
  const taskWork = {
    folds,
    lastAskId: [...folds.at.values()].at(-1)?.askId,
  };
  /*
   * A TURN'S SUBTASKS ARE ONE LIST. A Bot starts subtasks a few at a time, saying something between,
   * and with what it said gone into the turn's line each batch was a block of its own, a gap between
   * one subtask and the next. In a conversation every subtask a turn has in view is drawn as one list
   * where the first is (`SubtaskRows`), the rest left out of their own places.
   */
  const subtaskLists = new Map<string, TranscriptItem>();
  const inSubtaskList = new Set<string>();
  if (!taskThread) {
    let list: Extract<TranscriptItem, { kind: "tools" }>[] = [];
    const close = () => {
      const [first, ...rest] = list;
      if (first && rest.length) {
        subtaskLists.set(first.id, {
          kind: "tools",
          id: first.id,
          steps: list.flatMap((group) => group.steps),
        });
        for (const group of rest) inSubtaskList.add(group.id);
      }
      list = [];
    };
    for (const item of items) {
      if (
        (item.kind === "text" && isPersonSentMessage(item.role, item.text)) ||
        item.kind === "attachments"
      )
        close();
      else if (
        item.kind === "tools" &&
        item.steps.every(isSubtaskCall) &&
        !folds.inside.has(item.id)
      )
        list.push(item);
    }
    close();
  }
  /*
   * Each finished reply's words, under its last line. A task's folded working is not what it said
   * back, a steer note is the person's words, not the Bot's, and OpenBot's note on a turn it stopped
   * is OpenBot's (`RunGuardNotice`): Copy copies the Bot's answer, and its actions stay under it.
   * In the new design each job's report is a reply of its own, with its own tools and Inspect work,
   * even right after another (a Stop's receipt, then its outcome).
   */
  const replies = replyCopies(
    items,
    (id) =>
      folds.inside.has(id) ||
      readTaskReport(id)?.kind === "steer" ||
      isRunGuardNotice(id),
    (id) => redesign && (readTaskReport(id)?.kind ?? "steer") !== "steer",
  );
  // The latest reply's Copy stays shown; earlier ones show on hover (`TranscriptMessage`).
  const newestReply = [...replies.keys()].at(-1);
  /*
   * In a conversation, each reply's menu says which model wrote it (`ReplyModelLine`). What a reply
   * is in the thread's messages is worked out from the messages drawn when its menu opens, not on
   * every render, and the context stays the same object while the conversation does.
   */
  const thread = useRef({ messages: allMessages, replies });
  thread.current = { messages: allMessages, replies };
  const replyModels = useMemo(
    () =>
      conversationId
        ? {
            conversationId,
            anchors: (replyId: string) =>
              replyAnchors(
                thread.current.messages.map((message) => ({
                  id: message.id,
                  person: message.role === "user",
                  carried: answeredBy(message.id) !== null,
                })),
                new Set(thread.current.replies.keys()),
                replyId,
              ),
          }
        : null,
    [conversationId],
  );
  /*
   * When a reply whose actions are drawn away from it (under a line of steps, or a card) was written,
   * by the history store's time, so its time stays beside its Copy wherever that is drawn.
   */
  const storedTime = (id: string) => {
    const said = items.find(
      (one): one is Extract<VisibleChatItem, { kind: "text" }> =>
        one.kind === "text" && one.id === id,
    );
    return said?.createdAt ? new Date(said.createdAt) : undefined;
  };
  // A reply whose turn ends on a line of steps has its actions under that line, not its words.
  const actionsAfter = actionsAfterSteps(items, replies, folds);
  // And one whose turn ends on a card after its words has them under the card (`actionsAfterCards`).
  const actionsUnderCard = new Map(
    [...actionsAfterCards(items, replies, folds)].filter(
      ([, reply]) => ![...actionsAfter.values()].includes(reply),
    ),
  );
  const actionsMoved = new Set([
    ...actionsAfter.values(),
    ...actionsUnderCard.values(),
  ]);
  /*
   * What "Make this an artifact" asks for each answer the Bot drew, by its row. The newest one's
   * stays shown, as the newest reply's Copy does; earlier ones show on hover.
   */
  const artifactAsks = onMakeArtifact
    ? makeArtifactAsks(items)
    : NO_ARTIFACT_ASKS;
  const newestDrawn = [...artifactAsks.keys()].at(-1);
  // The id each drawn answer was drawn under, where it has one: how its row finds the artifact it became.
  const drawnSurfaces = onMakeArtifact ? drawnSurfaceIds(items) : NO_SURFACES;
  /*
   * The folders this conversation's "Check your folders" steps named, for its other folder steps.
   * The same map while the names are the same: a new one on every render is a new context value,
   * and every finished tool row under it drew again while a reply streamed.
   */
  const foldersRef = useRef<{ key: string; names: FolderNames }>({
    key: "",
    names: new Map(),
  });
  const named = folderNamesIn(
    visible.filter(
      (item): item is Extract<typeof item, { kind: "tool" }> =>
        item.kind === "tool",
    ),
  );
  const namedKey = JSON.stringify([...named]);
  if (namedKey !== foldersRef.current.key)
    foldersRef.current = { key: namedKey, names: named };
  const folders = foldersRef.current.names;

  /*
   * The people and channels this conversation's Slack steps named, so a reply that quotes Slack's
   * `<@U…>` shows "@Alex Clarke". Kept the same map while the names are the same, as the folders are,
   * so a finished message is not drawn again.
   */
  const slackRef = useRef<{ key: string; names: SlackNames }>({
    key: "",
    names: NO_SLACK_NAMES,
  });
  const slackNamed = slackNamesIn(
    visible.filter(
      (item): item is Extract<typeof item, { kind: "tool" }> =>
        item.kind === "tool",
    ),
  );
  const slackKey = JSON.stringify([...slackNamed]);
  if (slackKey !== slackRef.current.key)
    slackRef.current = { key: slackKey, names: slackNamed };
  const slackNames = slackRef.current.names;

  /*
   * The files this conversation's Bots sent, so a Bot's words that link one by its place on the
   * Bot's computer download it as its card does (`rehypeSentFileLinks`). The same list while the
   * files are the same, as the names above, so a finished message is not drawn again.
   */
  const sentRef = useRef<{ key: string; files: readonly LinkedFile[] }>({
    key: "",
    files: [],
  });
  const sent = visible.flatMap((item) => {
    if (item.kind !== "tool") return [];
    // A picture a Bot made is a file of the conversation too, linked by its name the same way.
    if (item.toolCall.function.name === GENERATE_IMAGE_TOOL) {
      const made = parseGenerateImageResult(item.result);
      return made?.ok ? [{ name: made.image.name, url: made.image.url }] : [];
    }
    // A file from the Bot's computer, or one it sent with its contents: the same answer.
    if (!isSendFileTool(item.toolCall.function.name)) return [];
    const file = sentFileOf(readOutcome(item.result));
    if (!file) return [];
    // Where it was sent from, so a link to original/a.csv is never revised/a.csv.
    const path = sentFromPath(item.toolCall.function.arguments);
    return [{ name: file.name, url: file.url, ...(path ? { path } : {}) }];
  });
  const sentKey = JSON.stringify(sent);
  if (sentKey !== sentRef.current.key)
    sentRef.current = { key: sentKey, files: sent };
  const sentFiles = sentRef.current.files;

  /*
   * ONLY WHILE THERE IS NOTHING ELSE TO LOOK AT. Once a reply starts streaming, or a tool line
   * appears, the transcript is already saying the Bot is working — a second indicator under a
   * half-written answer would claim it had stopped and started again.
   *
   * So: the turn is in flight AND the last thing in the conversation is still the person's own
   * message. A tool call that is running shimmers on its own line and needs nothing from here.
   *
   * OR the last thing is a tool row whose every call has its answer. The tools are done and the
   * model is reading what they returned, which with five emails in hand can take a while, and a
   * finished line does not shimmer. Seen on the Desktop: "Used Gmail" and its five steps sat still
   * with nothing under them, and the person took the Bot for dead while it was still writing.
   */
  const lastItem = items.at(-1);
  const toolsAllAnswered =
    lastItem?.kind === "tools"
      ? lastItem.steps.every((step) => step.result !== undefined)
      : lastItem?.kind === "tool" && lastItem.result !== undefined;
  const waitingOnTheModel =
    busy &&
    (toolsAllAnswered ||
      (lastItem?.kind === "text" && lastItem.role === "user") ||
      /*
       * A screenshot pasted with no caption is still a person sending something, and they are
       * watching the same spot under it for the Bot's answer as they would under a typed question.
       * `toVisibleChatItems` only ever produces an `attachment` item from a user turn, so seeing one
       * last means the person went last — without this an attachment-only turn silently swallowed
       * the Thinking indicator.
       */
      lastItem?.kind === "attachments");
  /*
   * WAITING TO RECONNECT IS DRAWN WHEREVER THE TURN IS. The model's connection can drop after the
   * Bot has already said something this turn, with its words the last thing on screen. Nothing else
   * says it is still working then, so the live line comes back under them until the Bot carries on.
   */
  // The countdown's words, drawn again each second of the wait; `null` while not waiting.
  const retryingWords = useRetryingLine(busy ? reconnecting : null);
  const reconnectingNow = retryingWords !== null;
  /*
   * THINKING BETWEEN STEPS IS THE LINE'S OWN. With every step of the last line answered and the Bot
   * working out what to do next, "Thinking" was drawn as a line of its own under "Used Gmail": a
   * second thing under the turn that came and went between steps. The line itself says it, its
   * icons kept, and turns back into "Using Gmail…" when the next step starts, or "Used Gmail" when
   * the Bot speaks. A lone call's line the server ran says it too ("Looked for a tool" becomes
   * "Thinking"); a card the app draws itself, and a task's "Worked for" line, keep it under them.
   */
  const thinkingInLine: Waiting | undefined =
    (waitingOnTheModel || reconnectingNow) &&
    !stopped &&
    lastItem?.kind === "tools" &&
    lastItem.steps.every((step) => step.result !== undefined) &&
    // Subtasks' rows can't say it; "Thinking" stands under them.
    !lastItem.steps.every(isSubtaskCall) &&
    (drawnAsSteps(lastItem.steps, isDrawn, {
      folds: true,
      openAmongRows: false,
    }) ||
      // A lone call drawn as the server's line (`ServerToolLine`): "Looked for a tool".
      lastItem.steps.every(
        ({ toolCall: { function: call } }) =>
          call.name.startsWith("mcp__") || !isDrawn(call.name),
      )) &&
    !taskWork.folds.inside.has(lastItem.id) &&
    !taskWork.folds.at.has(lastItem.id)
      ? (retryingWords ?? "Thinking")
      : undefined;
  const viewportRef = useRef<HTMLDivElement | null>(null);
  // The ending this transcript opened on, which is not scrolled to (`Stopped`'s `bringIntoView`).
  const openedOnEnding = useRef(stopped?.message);
  // The new design, on a touch screen: a tap on a message shows its tools (message-tools.tsx).
  useTapShowsTools(viewportRef, redesign);
  // A screen whose header steps aside while reading on a phone is told the scroller (`useConversationReading`).
  const reportScroller = useContext(TranscriptScrollerReport);
  const viewportElement = useCallback(
    (element: HTMLDivElement | null) => {
      viewportRef.current = element;
      reportScroller?.(element);
    },
    [reportScroller],
  );
  const newestUserMessageId =
    items.findLast(
      (item) =>
        (item.kind === "text" && isPersonSentMessage(item.role, item.text)) ||
        /*
         * Same reasoning as `waitingOnTheModel` above: an attachment is always the person's own,
         * so a turn that is only a file still counts as them sending something. This id decides
         * nothing but whether the viewport scrolls smoothly for a beat; where it lands is
         * `anchoredTurns` below.
         */
        item.kind === "attachments",
    )?.id ?? null;
  /* Whether every turn is already in view, when the rail of turns has nowhere to take anybody. */
  const allInView = useAllInView(viewportRef, restoring);
  /* Whether the view follows a streaming reply; see `follow-intent`. */
  const follow = useFollowIntent(viewportRef, restoring, redesign);
  const { dispatch: dispatchFollow } = follow;
  // Whether the person is at the end, for a main chat's "New messages" line (`unread-divider.ts`).
  useEffect(() => {
    onFollowing?.(follow.following);
  }, [follow.following, onFollowing]);
  /*
   * NEW UPDATE: a row has landed below since the person stopped following (moved up the page, or
   * selected some of it). The last row they had when they stopped is kept until they follow again;
   * a row after it is the new update the jump to the latest message names. Set while drawing, as
   * React's own pattern for state that follows a prop has it, so the name is right on the same frame.
   */
  const transcriptId = useId();
  const lastRowId = items.at(-1)?.id ?? null;
  const [readToRow, setReadToRow] = useState<string | null>(null);
  const keptReadTo = follow.following ? null : (readToRow ?? lastRowId);
  if (keptReadTo !== readToRow) setReadToRow(keptReadTo);
  const newUpdate =
    !follow.following && keptReadTo !== null && lastRowId !== keptReadTo;
  /*
   * Where this opening put the view (`openPlace` below), kept from here so a send can see it: an
   * opening on a row the person hasn't moved from yet.
   */
  const openPlaceRef = useRef<{
    unread: boolean;
    /** The message the person last read through, when the list said and it opened unread. */
    readThrough: string | null;
    untouched: boolean;
    landed: boolean;
    id: string | null;
  } | null>(null);
  const followOnSend = useCallback(() => {
    /*
     * NOT A SEND WHEN NOBODY HAS TOUCHED THE PAGE. The person's message arriving with the history
     * (the question an unread answer replies to, drawn in the same commit as it) reads as a send
     * here, and would have the view follow the end again just after the conversation opened on that
     * answer. A send from this page always comes with a key or a press, which marks the opening
     * touched first.
     */
    const place = openPlaceRef.current;
    if (place?.landed && place.untouched) return;
    dispatchFollow({ type: "send" });
  }, [dispatchFollow]);
  const followOnQueued = useCallback(
    () => dispatchFollow({ type: "queued" }),
    [dispatchFollow],
  );
  useSmoothSendScroll(
    viewportRef,
    newestUserMessageId,
    restoring,
    followOnSend,
    items,
  );

  /* Which tool calls are still the latest thing, for an app card: see `latestFrom`. */
  const latestIndex = latestFrom(items, { busy, queued: queued.length });
  /* Where the turn in flight starts: every row from here on is still running while the Bot works. */
  const turnStart =
    items.findLastIndex(
      (item) =>
        (item.kind === "text" && item.role === "user") ||
        item.kind === "attachments",
    ) + 1;
  /* The last thing the Bot said, so a call can tell whether its turn went on to say anything: see `ToolPlace`. */
  const lastBotWords = items.findLastIndex(
    (item) => item.kind === "text" && item.role === "assistant",
  );

  /* One rule for both kinds of row — see `anchorRowIds`, which is where it is written down. */
  const anchorRows = anchorRowIds(items);
  /* Of those, the ones sent here: history is never lifted. See `useSentHere`. */
  const sentHere = useSentHere(items, restoring);
  /* The tasks' results drawn directly under their own card, which says which task each is about. */
  const underTheirCards = reportsUnderTheirCards(items);
  const steersShown = steerLines(items);
  const withAppCards = resultsWithAppCards(items);

  /*
   * Decided once, from the rows present when the scroller mounts, and forgotten while restoring so
   * a conversation opened again staggers again. Rows that arrive later are not in it: they have
   * their own entrance (`Arriving`).
   */
  const openingRef = useRef<Map<string, string> | null>(null);
  if (restoring) {
    openingRef.current = null;
  } else if (openingRef.current === null) {
    openingRef.current = kept
      ? new Map()
      : openingStagger(items.map((item) => item.id));
  }
  const opening = openingRef.current;
  const openingProps = (id: string) => {
    const delay = opening?.get(id);
    return delay === undefined
      ? {}
      : {
          className: "history-arrive",
          style: { "--arrive-delay": delay } as React.CSSProperties,
        };
  };

  /* Which rows are drawn; see `useTranscriptPages`. */
  const pages = useTranscriptPages(
    items.map((item) => item.id),
    restoring,
    older !== undefined,
  );
  const { drawEarlier, drawTo, from: pagesFrom } = pages;
  const { windowProps, preserveScrollOnPrepend } = useTranscriptWindow(
    redesign && !restoring,
    items.length - pagesFrom,
  );
  /*
   * Use the loaded pages before reading an older one. The redesign only mounts a window of
   * these pages. Near the top, extend the scroll range by a page, holding the reader where they
   * were. When the range reaches the first row we hold, read the next older page from the server.
   * A failed read waits for Try again. A turn going holds the read back (`loadOlder`), and the check
   * runs again when it ends, since `busy` is one of what it hangs on.
   */
  const olderReading = older?.reading ?? false;
  const olderFailed = older?.failed ?? false;
  const loadOlderRef = useRef(older?.load);
  loadOlderRef.current = older?.load;
  const olderToRead = older !== undefined && !olderReading && !olderFailed;
  const olderBefore = older?.before;
  const drawEarlierNearTop = useCallback(
    (from: number) => {
      const element = viewportRef.current;
      if (element === null) return;
      const view = {
        scrollTop: element.scrollTop,
        scrollHeight: element.scrollHeight,
      };
      if (shouldDrawEarlier({ from, ...view })) {
        drawEarlier();
      } else if (from === 0 && olderToRead && !busy && shouldReadOlder(view)) {
        loadOlderRef.current?.();
      }
    },
    [drawEarlier, olderToRead, busy],
  );
  /*
   * After every page: a page that does not reach LOAD_MARGIN_PX above the fold (short rows, a tall
   * screen) draws the one before it. ON THE NEXT FRAME, NOT IN THIS COMMIT. The scroller puts the
   * reader back after a prepend from a MutationObserver callback, which runs after layout effects;
   * checked here, a reader at the very top (where the browser has nothing to anchor against) still
   * read `scrollTop` 0, drew another page, read 0 again, and drew the whole history in one burst,
   * which past about fifty pages is more nested updates than React allows. A frame later the
   * position is the restored one, and a page is only drawn if the reader really is still near the
   * top. Each extra page lands above the fold and is held in place, so the wait is never seen.
   *
   * And after every older page read, by what the next one is read before (`olderBefore`). A page
   * answered before React drew "reading" changed nothing else here, and a reader resting at the top
   * got no more until they scrolled.
   */
  // biome-ignore lint/correctness/useExhaustiveDependencies: `olderBefore` says a page came in, which is when to check again.
  useLayoutEffect(() => {
    if (restoring) return;
    const frame = window.requestAnimationFrame(() =>
      drawEarlierNearTop(pagesFrom),
    );
    return () => window.cancelAnimationFrame(frame);
  }, [pagesFrom, restoring, drawEarlierNearTop, olderBefore]);

  /* Activities that may be waiting on their renderers; see `LateRenderersWatch`. */
  const [renderersVersion, setRenderersVersion] = useState(0);
  const hasActivities = items.some(
    (item) =>
      item.kind === "activity" &&
      item.message.activityType !== VOICE_CHAT_ACTIVITY,
  );

  /* The rail's marks, and which turn is being read; see `TranscriptRail`. */
  const turns = turnsOf(items);
  const turnIds = turns.map((turn) => turn.id).join("\n");
  const [activeTurn, setActiveTurn] = useState<string | null>(null);
  /*
   * Read at most once a frame, with one query: while a reply streams the scroller scrolls on every
   * resize, and a lookup and a layout read per turn per scroll event was real work on a long
   * conversation.
   */
  const activeFrameRef = useRef<number | null>(null);
  const readActiveTurnNow = useCallback(() => {
    activeFrameRef.current = null;
    const element = viewportRef.current;
    if (element === null || turnIds === "") return;
    const wanted = new Set(turnIds.split("\n"));
    const view = element.getBoundingClientRect();
    const rows: { id: string; top: number }[] = [];
    for (const row of element.querySelectorAll<HTMLElement>(
      "[data-message-id]",
    )) {
      const id = row.dataset.messageId;
      if (id !== undefined && wanted.has(id)) {
        rows.push({ id, top: row.getBoundingClientRect().top - view.top });
      }
    }
    setActiveTurn(
      currentTurn(
        rows,
        element.clientHeight / 3,
        element.scrollHeight - element.scrollTop - element.clientHeight <=
          AT_END_PX,
      ),
    );
  }, [turnIds]);
  const readActiveTurn = useCallback(() => {
    if (activeFrameRef.current !== null) return;
    activeFrameRef.current = window.requestAnimationFrame(() => {
      // Let the virtualizer see this scroll position before prepending an older page.
      if (redesign) drawEarlierNearTop(pagesFrom);
      readActiveTurnNow();
    });
  }, [readActiveTurnNow, redesign, drawEarlierNearTop, pagesFrom]);
  useEffect(
    () => () => {
      if (activeFrameRef.current !== null) {
        window.cancelAnimationFrame(activeFrameRef.current);
      }
    },
    [],
  );
  useLayoutEffect(() => {
    if (!restoring) readActiveTurnNow();
  }, [restoring, readActiveTurnNow]);

  /*
   * A jump from the rail. A turn already drawn is gone to now; one in a page not drawn yet draws
   * every page down to it first, and is gone to a frame after that commit, once the scroller has put
   * the reader back where they were (the same wait as the fill check above). Instant, never smooth:
   * a smooth scroll up passes the top margin and draws pages above while it is moving, and the
   * scroller's hold on the reader's place would fight it.
   */
  const [jumpTo, setJumpTo] = useState<string | null>(null);
  const goToTurn = useCallback((id: string) => {
    const element = viewportRef.current;
    const row = element?.querySelector(`[data-message-id="${CSS.escape(id)}"]`);
    if (!element || !row) return;
    // Less the transcript's own top padding (`py-6`), so the turn sits where a first row would.
    element.scrollTop +=
      row.getBoundingClientRect().top -
      element.getBoundingClientRect().top -
      TURN_INSET_PX;
  }, []);
  /*
   * Following stops as the view moves, not before the pages are drawn: the scroller holds the
   * reader's place across a prepend by moving `scrollTop` down by what was added, and at the end of
   * the conversation that reads exactly like the person scrolling back to the end, which picks
   * following up again (`nextFollow`).
   */
  const goToTurnStill = useCallback(
    (id: string) => {
      goToTurn(id);
      /*
       * Not when the move left the view at the end: a short last turn is clamped there, nothing
       * scrolls, and nothing would ever pick following up again.
       */
      const element = viewportRef.current;
      if (
        element !== null &&
        element.scrollHeight - element.scrollTop - element.clientHeight >
          RESUME_PX
      ) {
        dispatchFollow({ type: "jump" });
      }
    },
    [dispatchFollow, goToTurn],
  );
  const jump = useCallback(
    (turn: Turn) => {
      setActiveTurn(turn.id);
      if (turn.index < pagesFrom || redesign) {
        setJumpTo(turn.id);
        if (turn.index < pagesFrom) drawTo(turn.index);
      } else {
        goToTurnStill(turn.id);
      }
    },
    [drawTo, goToTurnStill, pagesFrom, redesign],
  );
  useLayoutEffect(() => {
    if (jumpTo === null) return;
    const frame = window.requestAnimationFrame(() => {
      goToTurnStill(jumpTo);
      setJumpTo(null);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [jumpTo, goToTurnStill]);

  /*
   * A row the address names (`#message-<id>`, see `landing-message.ts` and `conversationAt`): the
   * conversation opens at its end, not on an unread answer, and then lands on the row by the same
   * path as Show in chat below (`useShowAddressedMessage`). The way back from a screen opened from a
   * reply carries the reply, so the person is put back where they were; a search result, an
   * artifact's source, a notice or a Bot's link to a message opens there.
   */
  const landing = useLandingMessage();
  useShowAddressedMessage(conversationId);
  /*
   * The row a message is drawn in: its own, or, where its turn's steps are folded into the turn's
   * line or a list of subtasks, that line or list. So a message the address names is found
   * wherever the transcript drew it, not only when it has a row of its own.
   *
   * A MESSAGE THAT ONLY CALLED TOOLS HAS NO ROW OF ITS OWN: each call is a row named by the call's
   * id (or its group's), and carries the message it came in (`messageId`). The server names that
   * message as an artifact's source (the Bot's message that called the tool), so it is found
   * through its calls. Before, it was looked for by its own id, never found, and said to be gone
   * while its artifact card was on screen.
   */
  const drawnPlace = (place: ChatPlace): ChatPlace => {
    const id = place.messageId;
    if (id === null) return place;
    const draws = (one: TranscriptItem) =>
      one.id === id ||
      one.id.startsWith(`${id}:`) ||
      (one.kind === "tool" && one.messageId === id) ||
      (one.kind === "tools" && one.steps.some((step) => step.messageId === id));
    const item = items.find(draws);
    if (item === undefined) return place;
    for (const [atId, work] of taskWork.folds.at)
      if (atId === item.id || work.rows.some((row) => draws(row.item)))
        return { ...place, messageId: work.id };
    if (inSubtaskList.has(item.id) && item.kind === "tools")
      for (const [firstId, list] of subtaskLists)
        if (
          list.kind === "tools" &&
          item.steps.some((step) => list.steps.includes(step))
        )
          return { ...place, messageId: firstId };
    // Its first row, by the id the row is drawn with.
    return { ...place, messageId: item.id };
  };

  /*
   * SHOW IN CHAT, from the conversation's Files and links (`lib/channels/show-in-chat.ts`), and any
   * address that names a message: draw its row (all held rows when only a card is known), with
   * older pages read one at a time until it is found or there are none, as Slack's and iMessage's
   * "Show in chat" go back through a long conversation. Found, it is put in the middle of the view,
   * marked and focused, and the view stops following the end, as after a jump from the rail. Not
   * there once every page is read: said plainly, and the view stays at the end.
   */
  const [showing, setShowing] = useState<ChatPlace | null>(null);
  useShowInChat(conversationId, setShowing);
  const olderLoading = older?.reading ?? false;
  const olderFailedNow = older?.failed ?? false;
  // biome-ignore lint/correctness/useExhaustiveDependencies: looked for again as rows arrive and pages draw.
  useLayoutEffect(() => {
    const place = showing;
    if (place === null || restoring) return;
    if (pagesFrom > 0) {
      drawTo(0);
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      const viewport = viewportRef.current;
      if (viewport === null) return;
      const found = findChatPlace(viewport, drawnPlace(place));
      if (found) {
        setShowing(null);
        landOn(viewport, found);
        /*
         * Not when the landing left the view at the end: a short last row is clamped there, nothing
         * scrolls, and nothing would ever pick following up again (`goToTurnStill`).
         */
        if (
          viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight >
          RESUME_PX
        )
          dispatchFollow({ type: "jump" });
        return;
      }
      // An older page that failed says so with its Try again; the place is looked for after it.
      if (older?.failed) return;
      if (older !== undefined) {
        if (!older.reading) older.load();
        return;
      }
      /*
       * Only the conversation's own history says a message is gone. What was kept from the last
       * time it was open (`kept`) is drawn while that history is read, and can end before the
       * message: looked for again once the history is in.
       */
      if (kept) return;
      // Not in this conversation's transcript any more: said, and the view stays where it is.
      setShowing(null);
      sayPlaceGone();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [
    showing,
    items.length,
    pagesFrom,
    restoring,
    kept,
    olderLoading,
    olderFailedNow,
  ]);

  /*
   * WHERE THE CONVERSATION OPENS WHEN THE ADDRESS NAMES NO ROW (`opening-place.ts`): where the Bot's
   * newest answer starts when the person had not read it, or it is still being written, and at the
   * end otherwise. Whether it was unread is asked once per opening.
   *
   * THE ANSWER IS FOUND AGAIN AS HISTORY KEEPS ARRIVING, until the person touches anything. The read
   * taken with the join can be a moment behind, so the newest turn comes in after the conversation
   * is drawn; opened on the answer before it, the person would have been left there, with the one
   * they came for below. Not while a turn goes: what arrives then is that turn, written below the
   * place it opened on. Only a row drawn: an answer longer than the opening page opens on the first
   * of its rows that is.
   *
   * SEVERAL ANSWERS UNREAD OPEN ON THE OLDEST OF THEM. Where the list says which message the person
   * last had on screen (`readThroughOnOpen`), it opens on the first thing a Bot said after that, as
   * Slack and Teams open where you left off (`firstUnreadAfter`). Where it doesn't (a server from
   * before it, a read that named no message, a message not among the rows), on the newest answer.
   */
  if (restoring) {
    openPlaceRef.current = null;
  } else if (openPlaceRef.current === null) {
    const unseen = unreadOnOpen?.() === true;
    openPlaceRef.current = {
      unread: landing === null && (busy || unseen),
      readThrough: unseen ? (readThroughOnOpen?.() ?? null) : null,
      untouched: true,
      landed: false,
      id: null,
    };
  }
  const openPlace = openPlaceRef.current;
  if (
    openPlace?.unread &&
    openPlace.untouched &&
    (openPlace.id === null || !busy)
  ) {
    const left =
      openPlace.readThrough === null
        ? undefined
        : firstUnreadAfter(items, openPlace.readThrough);
    const start = left === undefined ? newestAnswerStart(items) : left;
    const index =
      start === null ? -1 : items.findIndex((item) => item.id === start);
    openPlace.id =
      index === -1 ? null : (items[Math.max(index, pagesFrom)]?.id ?? null);
  }
  const openOn = openPlace?.id ?? null;
  const openPlaceTouched = useCallback(() => {
    if (openPlaceRef.current) openPlaceRef.current.untouched = false;
  }, []);
  const openedOnRow = useCallback(() => {
    if (openPlaceRef.current) openPlaceRef.current.landed = true;
    dispatchFollow({ type: "jump" });
  }, [dispatchFollow]);
  const openedAtEnd = useCallback(() => {
    if (openPlaceRef.current) openPlaceRef.current.landed = false;
    dispatchFollow({ type: "opened-at-end" });
  }, [dispatchFollow]);

  /*
   * WHAT THE CONVERSATION IS READ THROUGH: the newest message on screen, said once history is drawn
   * and again when a turn ends with something newer. Not while a turn goes, so a reply being written
   * isn't marked a step at a time (Slack asks the same of its read cursor: not too often).
   */
  const shownThrough = restoring || busy ? null : readThroughOf(items);
  useEffect(() => {
    if (shownThrough !== null) onReadThrough?.(shownThrough);
  }, [shownThrough, onReadThrough]);

  /*
   * DAY LABELS, in the new design: "Today", "Yesterday" or the date, over the first message written
   * on each day (`dayStarts`), as the design's `.dayLabel` and Slack draw them. Counted over every
   * message drawn as a row of its own, older pages included, so a day starts where it truly starts.
   * Read here, above the placeholder's return, since it keeps what arrived while open (a hook).
   */
  const dayLabels = useDayLabels(
    items.flatMap((item) =>
      item.kind === "text" &&
      !taskWork.folds.inside.has(item.id) &&
      !taskWork.folds.at.has(item.id) &&
      !inSubtaskList.has(item.id)
        ? [{ id: item.id, createdAt: item.createdAt }]
        : [],
    ),
    redesign,
    !restoring,
  );

  /*
   * NOTHING BUT THE PLACEHOLDER UNTIL HISTORY IS COMPLETE, AND THE SCROLLER MOUNTED FRESH AFTER IT.
   *
   * History arrives in pieces: the gateway snapshot, then the stored thread merged into it, then
   * the voice archive. Drawing each piece as it came showed a conversation that loaded and then
   * moved. And the scroller decides where to land ONCE, in a layout effect, the first time it sees
   * any child (`defaultScrollPosition`, applied by `ie()` in `@shadcn/react`'s message-scroller).
   * Mounted early, it spent that on the always-present `contents` block below, and the restored
   * rows then took the "rows appended" path, which pins a lone person's message to the top instead
   * of going to the end. Mounted here, with every row in the same commit, its one landing is the
   * bottom of the whole conversation, before the browser paints anything.
   */
  if (restoring) {
    return (
      <div className="flex size-full min-h-0 flex-col overflow-hidden">
        <div
          className={cn("flex flex-col gap-6 py-6", column)}
          data-transcript-column
        >
          <RestoringTranscript />
          {/*
           * A message typed while history loads is parked, not lost, and must be seen to be: a
           * composer that cleared with nothing appearing reads as a message that vanished, and the
           * person types it again.
           */}
          {queued.map((message) => (
            <Queued
              attachments={message.attachments}
              key={message.id}
              next={message.next === true}
              onRemove={
                onRemoveQueued ? () => onRemoveQueued(message.id) : undefined
              }
              onSendNow={
                onSendQueuedNow ? () => onSendQueuedNow(message.id) : undefined
              }
              text={message.text}
            />
          ))}
        </div>
      </div>
    );
  }

  /*
   * One row, wherever it is drawn. `index` is the row's place in `items`, not in the slice being
   * drawn, so "the last row" and "latest" mean the same with or without older pages above.
   */
  /*
   * What one row draws, without the scroller's wrapper: drawn on its own below, and inside a task
   * turn's "Worked for" row when it folds there (`foldTurnWork`).
   */
  /*
   * Each refused message's notice goes under its last row (its words, or its attachments when it
   * has no words), by row id. A refusal whose message isn't drawn here draws nothing.
   */
  const refusedUnder = new Map<string, string>();
  if (refusals.size > 0) {
    const lastRow = new Map<string, string>();
    for (const item of items)
      if (item.kind === "text" || item.kind === "attachments")
        lastRow.set(personMessageOf(item.id), item.id);
    for (const [messageId, sentence] of refusals) {
      const row = lastRow.get(messageId);
      if (row !== undefined) refusedUnder.set(row, sentence);
    }
  }
  /*
   * A REFUSAL A LATER TURN GOT PAST STAYS, WITHOUT ITS WAY ON. Found on staging in the key loop,
   * 14 Dec 2026: the organization's access was restored and the next message answered, and the
   * refusal above it still offered Sign in again, after every reload. Whatever refused it (access,
   * a key, a plan, a connection, a Bot no longer shared) let a later turn through, so the card is
   * history: its sentence stays where it happened, as a failed turn's does in Claude Code's
   * transcript, and only the conversation's newest outcome offers something to press.
   */
  const gotPast = new Set<string>();
  if (refusedUnder.size > 0) {
    let answeredBelow = false;
    for (let index = items.length - 1; index >= 0; index -= 1) {
      const item = items[index];
      if (item === undefined) continue;
      if (refusedUnder.has(item.id) && answeredBelow) gotPast.add(item.id);
      if (
        item.kind !== "attachments" &&
        !(item.kind === "text" && item.role === "user")
      )
        answeredBelow = true;
    }
  }
  /*
   * `stoppedNotice` goes under the latest refusal when no other failure is drawn: a run refused
   * because its AI connection stopped working is a refusal, said under its message. Not under one
   * a later turn got past.
   */
  const noticeUnder = stopped
    ? undefined
    : items.findLast(
        (item) => refusedUnder.has(item.id) && !gotPast.has(item.id),
      )?.id;

  /*
   * Where each model switch is said: above the first row that came after it, a turn's words or its
   * first call. One notice per switch, though its ids name both a message and the calls in it.
   */
  const fallbackAbove = placedAbove(items, modelFallbacks);
  // Where each run's note of parts that didn't load is said: the same way, above what came next.
  const partsAbove = placedAbove(items, partsNotLoaded);
  /*
   * Where each line a job ended on is drawn (`linesAbove`): above the first row of the message that
   * came after it, by the row's own id or its message's. Each once.
   */
  const endingAbove = new Map<string, React.ReactNode>();
  if (linesAbove && linesAbove.size > 0) {
    const drawn = new Set<React.ReactNode>();
    for (const item of items) {
      const node = linesAbove.get(item.id) ?? linesAbove.get(turnOf(item));
      if (node === undefined || drawn.has(node)) continue;
      drawn.add(node);
      endingAbove.set(item.id, node);
    }
  }

  const rowContent = (
    item: TranscriptItem,
    index: number,
    expanded = false,
  ) => {
    const fallback = fallbackAbove.get(item.id);
    const parts = partsAbove.get(item.id);
    const ending = endingAbove.get(item.id);
    const body = rowBody(item, index, expanded);
    return fallback || parts || ending ? (
      <div className={cn("flex w-full flex-col", ending ? "gap-4" : "gap-3")}>
        {ending}
        {parts ? <PartsNotLoadedNotice parts={parts} /> : null}
        {fallback ? <ModelFallbackNotice fallback={fallback} /> : null}
        {body}
      </div>
    ) : (
      body
    );
  };

  const rowBody = (item: TranscriptItem, index: number, expanded = false) => {
    if (item.kind !== "tools" && item.kind !== "tool")
      return otherRow(item, index);
    const drawn = item.kind === "tools" ? item.steps : [item];
    // A step cut off at the end of a job at work is being carried on: under way (`carriedOnAtEnd`).
    /*
     * And a step the take over cut, wherever it sits, once Hand back carries the job on: the person
     * may have worked in the subthread after it, and it is still the job's step under way.
     */
    const carried = carriesOn
      ? carriedOnAtEnd(drawn, heldSteps, index === items.length - 1)
      : null;
    const steps = carried ?? drawn;
    return (
      <SpeakerIndent
        speaker={
          item.kind === "tools"
            ? item.steps.every(
                (step) => step.speaker === item.steps[0]?.speaker,
              )
              ? item.steps[0]?.speaker
              : undefined
            : item.speaker
        }
      >
        <ToolRow
          active={(busy || carried !== null) && index === items.length - 1}
          expanded={expanded}
          folds={item.kind === "tools"}
          id={item.id}
          inFlight={
            carried !== null ||
            (busy &&
              (index >= turnStart ||
                drawn.some((step) => carriedCalls.includes(step.toolCall.id))))
          }
          latest={index >= latestIndex}
          sinceLastMessage={index >= turnStart}
          spokeAfter={lastBotWords > index}
          steps={steps}
          recovered={recovered}
          workAlone={
            mended.has(
              item.kind === "tools" ? (item.steps[0]?.id ?? "") : item.id,
            ) ||
            // A lone call's card that didn't work and that its turn got past is the line of work.
            (item.kind === "tool" && recovered.has(item.toolCall.id))
          }
          {...(thinkingInLine && index === items.length - 1
            ? { thinking: thinkingInLine }
            : {})}
        />
      </SpeakerIndent>
    );
  };
  const otherRow = (
    item: Exclude<TranscriptItem, { kind: "tools" } | { kind: "tool" }>,
    index: number,
  ) =>
    item.kind === "activity" ? (
      <TranscriptActivity message={item.message} />
    ) : item.kind === "text" &&
      item.role === "assistant" &&
      isRunGuardNotice(item.id) ? (
      <RunGuardNotice
        text={item.text}
        // Only the conversation's last word, and only while the Bot is free: an older stop has
        // already been carried on or answered.
        {...(onContinueStopped && !busy && index === items.length - 1
          ? { onContinue: onContinueStopped }
          : {})}
      />
    ) : item.kind === "text" ? (
      <TranscriptMessage
        mainChat={mainChat}
        threadId={threadId}
        messageId={item.id}
        copy={actionsMoved.has(item.id) ? undefined : replies.get(item.id)}
        createdAt={item.createdAt}
        newestReply={item.id === newestReply}
        settled={!busy || index < turnStart}
        commandLabels={commandLabels}
        role={item.role}
        slackNames={slackNames}
        underItsCard={underTheirCards.has(item.id)}
        steerShown={steersShown.has(item.id)}
        appCardsShown={withAppCards.has(item.id)}
        refused={refusedUnder.has(item.id)}
        streaming={
          busy && item.role === "assistant" && index === items.length - 1
        }
        text={item.text}
      />
    ) : item.kind === "attachments" ? (
      <TranscriptAttachments attachments={item.attachments} />
    ) : item.kind === "files" ? (
      <TranscriptBotFiles attachments={item.attachments} />
    ) : item.kind === "progress" ? (
      <ProgressLine text={item.text} />
    ) : (
      // Every member of the union is handled above. `assertNever` types `item` as
      // `never` here, so a future addition to `VisibleChatItem` fails to typecheck at
      // this call instead of silently falling into this branch and rendering nothing.
      assertNever(item)
    );

  /*
   * One row, wherever it is drawn. `index` is the row's place in `items`, not in the slice being
   * drawn, so "the last row" and "latest" mean the same with or without older pages above. In a
   * task's thread a turn's work is one row, drawn where its first step is; the rest of it is drawn
   * inside that row.
   */
  const rowGuard = readOnly ? READ_ONLY_ROW : LIVE_ROW;
  const firstDay = dayLabels.keys().next().value;
  const renderRow = (
    item: TranscriptItem,
    index: number,
    measure: RowMeasure,
  ) => {
    const work = taskWork.folds.at.get(item.id);
    // The reply this line ends, when its turn ends on it: its actions go under the line.
    const replyEnded = work ? actionsAfter.get(item.id) : undefined;
    const replyCopy =
      replyEnded === undefined ? undefined : replies.get(replyEnded);
    const opened = openingProps(item.id);
    if (work)
      return (
        <MessageScrollerItem
          key={work.id}
          messageId={work.id}
          {...measure}
          {...opened}
          {...rowGuard}
          // The actions show on hover over the turn's last row, as they do under its words.
          className={cn(
            opened.className,
            replyCopy !== undefined && "group/message",
          )}
        >
          <WorkedFor
            conversation={!taskThread}
            last={work.askId === taskWork.lastAskId}
            threadId={taskThread ? threadId : undefined}
            work={work}
            // The running turn's line counts a retry down where it would say what the Bot thinks.
            {...(retryingWords !== null && work.running && !stopped
              ? { waiting: retryingWords }
              : {})}
          >
            <InWorkFold.Provider value={true}>
              {work.rows.map((row, at) => {
                // Steps the Bot's words had split into rows of their own sit as one list: its words
                // are drawn outside this line, and the gap they left says nothing in here. Only rows
                // drawn alike: a card is not a step. In a conversation every run of steps is drawn
                // open, as a list (`drawnAsSteps`); in a task's thread, only an app's are joined.
                const above = work.rows[at - 1];
                const listOfSteps = (item: TranscriptItem) =>
                  item.kind === "tools" &&
                  drawnAsSteps(item.steps, isDrawn, {
                    folds: true,
                    openAmongRows: true,
                  });
                const shape = taskThread ? stepsShape(row.item) : "list";
                const joins =
                  above !== undefined &&
                  (taskThread
                    ? stepsShape(above.item) === shape &&
                      rowApps(above.item).last !== undefined &&
                      rowApps(row.item).first !== undefined
                    : listOfSteps(above.item) && listOfSteps(row.item));
                const content = rowContent(row.item, row.index, !taskThread);
                /*
                 * What the Bot said on the way, among its steps in a conversation's line: its own
                 * words, quieter than its answer, as the steps' rows are.
                 */
                const drawn =
                  !taskThread &&
                  row.item.kind === "text" &&
                  row.item.role === "assistant" ? (
                    <div className="text-muted-foreground text-sm [&_*]:text-inherit">
                      {content}
                    </div>
                  ) : (
                    content
                  );
                return (
                  <Fragment key={row.item.id}>
                    {joins ? (
                      <div className={JOINED[shape]}>{drawn}</div>
                    ) : (
                      drawn
                    )}
                  </Fragment>
                );
              })}
            </InWorkFold.Provider>
          </WorkedFor>
          {/*
           * WHAT THE APPS ANSWERED STAYS IN VIEW, FOLDED OR NOT. The steps fold into the line; the
           * events, emails and files they read are part of the answer, drawn as their cards under it
           * and above the Bot's words, as Claude and ChatGPT draw an app's card above its reply.
           */}
          <ConnectorResultCards calls={callsIn(work.rows)} />
          {replyEnded !== undefined && replyCopy !== undefined ? (
            <ReplyActions
              copy={replyCopy}
              messageId={replyEnded}
              newestReply={replyEnded === newestReply}
              settled={!busy || index < turnStart}
              threadId={threadId}
              writtenAt={storedTime(replyEnded)}
            />
          ) : null}
        </MessageScrollerItem>
      );
    if (taskWork.folds.inside.has(item.id)) return null;
    if (inSubtaskList.has(item.id)) return null;
    // A refused turn's notice, under the last row of the person's message it answered.
    const refusal = refusedUnder.get(item.id);
    /*
     * Under an answer the Bot drew: the way to keep it as an artifact, once its turn is over. Not on
     * a read-only row, whose presses go nowhere.
     */
    const ask = artifactAsks.get(item.id);
    const offersArtifact =
      ask !== undefined && onMakeArtifact !== undefined && !readOnly;
    // The reply this card ends, when its turn ends on it: its actions go under the card.
    const cardEnded = actionsUnderCard.get(item.id);
    const cardCopy =
      cardEnded === undefined ? undefined : replies.get(cardEnded);
    return (
      <MessageScrollerItem
        key={item.id}
        messageId={item.id}
        {...measure}
        scrollAnchor={
          item.kind === "text" || item.kind === "attachments"
            ? anchorRows.has(item.id) && sentHere.has(item.id)
            : undefined
        }
        {...openingProps(item.id)}
        className={cn(
          openingProps(item.id).className,
          // The row is the hover that brings out an earlier drawn answer's action.
          (offersArtifact || cardCopy !== undefined) && "group/message",
        )}
        {...rowGuard}
      >
        {/* In the row it stands above, not a row of its own: the scroller counts rows by position. */}
        {dayLabels.has(item.id) ? (
          <DayLabel
            first={item.id === firstDay && index === 0}
            label={dayLabels.get(item.id) ?? ""}
          />
        ) : null}
        {divider?.at === item.id ? (
          <UnreadDivider label={divider.label} />
        ) : null}
        {rowContent(subtaskLists.get(item.id) ?? item, index)}
        {cardEnded !== undefined && cardCopy !== undefined ? (
          // Lined up with the card, under the face of the Bot that drew it where it has one.
          <SpeakerIndent
            speaker={
              item.kind === "tool"
                ? item.speaker
                : item.kind === "tools"
                  ? item.steps[0]?.speaker
                  : undefined
            }
          >
            <ReplyActions
              copy={cardCopy}
              messageId={cardEnded}
              newestReply={cardEnded === newestReply}
              settled={!busy || index < turnStart}
              threadId={threadId}
              writtenAt={storedTime(cardEnded)}
            />
          </SpeakerIndent>
        ) : null}
        {/*
         * Beside the drawn answer, never around it: wrapping the row once its turn ended would mount
         * the interface again, and an interface drawn in a frame would load again.
         */}
        {offersArtifact ? (
          <MakeArtifactAction
            ask={ask}
            conversationId={conversationId}
            newest={item.id === newestDrawn}
            surfaceId={drawnSurfaces.get(item.id)}
            onMakeArtifact={onMakeArtifact}
            settled={!busy || index < turnStart}
          />
        ) : null}
        {/*
         * Inside the message's own row, not a row of its own: the scroller counts its rows by
         * position, and a row added beside a message would read as a new one arriving. The gap is
         * the column's own (`gap-6`), so it sits as the live notice does.
         */}
        {refusal !== undefined ? (
          <div className="mt-6">
            <Stopped
              history={gotPast.has(item.id)}
              notice={item.id === noticeUnder ? stoppedNotice : undefined}
              reason={{ message: refusal }}
            />
          </div>
        ) : null}
      </MessageScrollerItem>
    );
  };

  const hasConnector = visible.some(
    (item) =>
      item.kind === "tool" && item.toolCall.function.name.startsWith("mcp__"),
  );
  const transcript = (
    <ArrivalsLive hasConnector={hasConnector}>
      {hasActivities ? (
        <TranscriptRenderersWatch onVersion={setRenderersVersion} />
      ) : null}
      <BrowserWaitContext.Provider value={browserWait}>
        <FolderNamesContext.Provider value={folders}>
          <SentFilesContext.Provider value={sentFiles}>
            <LateRenderersContext.Provider value={renderersVersion}>
              <MessageScrollerProvider
                autoScroll={follow.following}
                scrollPreviousItemPeek={48}
              >
                <MessageScroller
                  className="@container"
                  // It runs on under the screen's header on a phone (phone-states.css).
                  {...(reportScroller ? { "data-phone-transcript": "" } : {})}
                >
                  <TranscriptViewport
                    preserveScrollOnPrepend={preserveScrollOnPrepend}
                    {...SCROLL_ROOT}
                    {...follow.viewportHandlers}
                    {...(label ? { "aria-label": label } : {})}
                    id={transcriptId}
                    data-following={follow.following}
                    onScroll={(event) => {
                      follow.viewportHandlers.onScroll?.(event);
                      /*
                       * Scrolled past its top, the transcript fades in under the top bar rather than
                       * being cut off at it (message-box.css; the design's `readingAbove`, at 8px).
                       */
                      event.currentTarget.toggleAttribute(
                        "data-reading-above",
                        event.currentTarget.scrollTop > 8,
                      );
                      if (!redesign) drawEarlierNearTop(pagesFrom);
                      readActiveTurn();
                    }}
                    ref={viewportElement}
                  >
                    <TranscriptWindow
                      {...windowProps}
                      drawTo={drawTo}
                      rows={items}
                      from={pages.from}
                      split={pages.split}
                      rowId={(item) =>
                        taskWork.folds.at.get(item.id)?.id ??
                        (taskWork.folds.inside.has(item.id) ||
                        inSubtaskList.has(item.id)
                          ? null
                          : item.id)
                      }
                      target={
                        showing
                          ? drawnPlace(showing).messageId
                          : (jumpTo ?? openOn ?? undefined)
                      }
                      render={renderRow}
                      history={(rows) => (
                        <ArrivalsLiveContext.Provider value={AT_REST}>
                          {rows}
                        </ArrivalsLiveContext.Provider>
                      )}
                      // The intro arrives with the earliest row so it counts as part of that prepend.
                      intro={pages.from === 0 && !older ? intro : null}
                      aria-busy={busy}
                      /*
                       * ITS END INCLUDES THE ROOM UNDER THE MESSAGE BOX (`--underlap`, use-underlap.ts),
                       * as padding, the one part of the content the scroller measures. So everything
                       * the scroller works out from where the conversation ends counts the box: the
                       * room it makes below a turn it lifts ends above the box, so an answer streaming
                       * in fills it above the box and, once it is used up, the scroller follows the
                       * answer down with its last line above the box; and it reads the view as at the
                       * end only once the last line is above the box. Held as a spacer after the
                       * content instead, it was invisible to the scroller: the room ran on under the
                       * box, an answer streaming in ended under the glass with room still to fill, and
                       * nothing followed it or offered the way down (found on staging, with the
                       * notifications banner above; the same in Chrome and Safari at every width).
                       */
                      className={cn(
                        "pt-6 pb-[calc(1.5rem+var(--underlap,0px))]",
                        column,
                      )}
                      {...(reportScroller
                        ? { "data-phone-transcript-content": "" }
                        : {})}
                      data-transcript-column
                      spacerClassName="order-2"
                    >
                      {/*
                       * DRAWN LAST, WRITTEN FIRST, AND THE SCROLLER IS WHY. Three reviewers have now arrived
                       * at this block, worked the mechanism out from the library's bundle, and reached the
                       * same place; it had no comment for any of them to read. This is that comment.
                       *
                       * `MessageScrollerContent` is `flex flex-col`, so `order` is live: the spacer takes
                       * `order-2`, these children take `order-1`, and the transcript rows below keep the
                       * default `0`. Visual order is therefore items, then anything parked or in flight, then
                       * the spacer — while DOM order puts this block first.
                       *
                       * IT CANNOT SIMPLY BE MOVED DOWN. The scroller finds a newly appended row POSITIONALLY.
                       * On every content change it takes `Array.from(content.children)` minus the spacer,
                       * compares the length against the previous length, and when it grew scans FROM THE OLD
                       * LENGTH FORWARD for the next `data-scroll-anchor="true"` (`je(a, T)` in
                       * `@shadcn/react/dist/message-scroller`). A new row is only found when it lands at the
                       * very end of that list. Put this block after `items.map` and every appended row lands
                       * one slot short of the end, the scan finds this div instead, returns null, and the
                       * caller falls through to its follow-the-bottom branch — so a new turn stops aligning
                       * to the top of the viewport with a peek of the previous one, silently, with no test
                       * failing.
                       *
                       * OLDER PAGES GO BEFORE THIS BLOCK, AND THAT IS THE SAME MECHANISM USED ON PURPOSE.
                       * When the reader nears the top, the page before is drawn (`useTranscriptPages`). Drawn
                       * here, ahead of this block, it moves whatever was the first child, and a first child
                       * that moved is the scroller's own "rows were prepended" case: it puts the row the
                       * reader was looking at back where it was (`de()`), and never runs the scan above, which
                       * would read the shifted rows as new ones and jump to an old turn. Rows that arrive
                       * live still go after this block, at the end, where that scan looks for them.
                       *
                       * ONE CASE IT DOES NOT COVER. The scroller takes one path per batch of changes, so a page
                       * drawn above and a sent message landing in the SAME commit would be held in place and
                       * the new turn not aligned to the top. They come from different updates (a scroll near
                       * the top, a send at the bottom) and in practice never commit together; if they ever
                       * do, the turn is not aligned when it arrives, and a later change that keeps the row
                       * count can align to it then instead (the scroller's `Ge`), a beat late.
                       *
                       * `display: contents` IS LOAD-BEARING FOR THE SAME REASON, and not a layout trick. It
                       * promotes these children to flex items of the column so they can carry `order`, while
                       * the div itself stays a single, always-present entry in `content.children` — one
                       * stable slot the row count can be offset by. Wrapping `items.map` the same way would
                       * be the natural symmetry and is fatal: the rows would leave `content.children`
                       * entirely and the scroller would see a transcript of two elements, neither carrying a
                       * `data-message-id`, so nothing would register, be tracked as visible, or anchor.
                       *
                       * WHAT THIS COSTS, STATED RATHER THAN LEFT TO BE REDISCOVERED. `order` moves paint and
                       * not the DOM, so it moves neither focus order nor the reading order of the enclosing
                       * `role="log"`. A keyboard user tabbing in reaches the "Remove queued message: …"
                       * button of every parked message before any control in the conversation, though those
                       * lines are drawn at the very bottom (WCAG 2.4.3); a screen reader reading the log
                       * linearly hears the parked messages, and `Stopped`, ahead of the conversation they
                       * follow on screen (WCAG 1.3.2).
                       *
                       * THAT IS A KNOWN, UNPAID DEBT AND NOT AN OVERSIGHT. The fixes available from inside
                       * this file were each tried on paper and each breaks something worse: `aria-owns` needs
                       * a generated id per row and re-sequences only the accessibility tree, leaving tab
                       * order inverted; positive `tabIndex` hijacks the tab sequence of the whole page;
                       * hoisting the queue out of `MessageScrollerContent` into a sibling region — the
                       * cleanest END STATE, since a parked message is genuinely not a log entry — puts it
                       * outside a column that is `min-h-full`, so it lands below the fold on a short
                       * transcript, outside the `gap-6` rhythm, and outside the spacer's height arithmetic.
                       * Paying it properly means the scroller identifying new rows by identity rather than by
                       * position, which is the library's to change and is worth asking for.
                       */}
                      <div className="contents [&>*]:order-1">
                        {stopped ? (
                          stoppedDismissed ? null : (
                            <Stopped
                              notice={stoppedNotice}
                              threadId={threadId}
                              messageId={
                                turnStart > 0
                                  ? turnOf(items[turnStart - 1])
                                  : undefined
                              }
                              onCarryOn={onCarryOn}
                              onSendUnsent={onSendUnsent}
                              way={stoppedWay}
                              onStopResume={onStopResume}
                              onDismiss={onDismissStopped}
                              reason={stopped}
                              bringIntoView={
                                stopped.message !== openedOnEnding.current &&
                                jumpTo === null &&
                                !showing
                              }
                            />
                          )
                        ) : (waitingOnTheModel || reconnectingNow) &&
                          !thinkingInLine &&
                          // A conversation's turn whose line is running says it on that line.
                          !(
                            !taskThread &&
                            lastItem !== undefined &&
                            taskWork.folds.inside.has(lastItem.id)
                          ) ? (
                          <RunStatusLine
                            saying={
                              retryingWords ??
                              // A correction waits behind a message the server hasn't confirmed.
                              (unconfirmed && queued.length > 0
                                ? "Not confirmed yet"
                                : "Thinking")
                            }
                            {...(retryingWords !== null && reconnecting
                              ? {
                                  announced: retryingAnnouncement(reconnecting),
                                }
                              : {})}
                          />
                        ) : null}
                        {working}
                        {closing}
                        {queued.map((message, at) => (
                          <Queued
                            attachments={message.attachments}
                            // The first waiting correction names the message it corrects.
                            {...(unconfirmed && at === 0
                              ? { correctionTo: unconfirmed }
                              : {})}
                            key={message.id}
                            next={message.next === true}
                            onRemove={
                              onRemoveQueued
                                ? () => onRemoveQueued(message.id)
                                : undefined
                            }
                            onSendNow={
                              onSendQueuedNow
                                ? () => onSendQueuedNow(message.id)
                                : undefined
                            }
                            text={message.text}
                          />
                        ))}
                      </div>
                    </TranscriptWindow>
                  </TranscriptViewport>
                  {redesign ? (
                    /*
                     * THE NEW DESIGN'S JUMP TO THE LATEST MESSAGE (the design's `#newUpdate`): the
                     * same button, drawn as a 44px glass disc over the message box, named "New
                     * update. Jump to the latest message" once something new has landed below while
                     * the person read further up. Pressed, it follows again and hands the focus to
                     * the transcript, so the keyboard carries on from the latest message rather than
                     * from a button that has gone.
                     */
                    <MessageScrollerButton
                      aria-controls={transcriptId}
                      aria-label={
                        newUpdate
                          ? "New update. Jump to the latest message"
                          : "Jump to the latest message"
                      }
                      className={JUMP_TO_LATEST}
                      data-new={newUpdate ? "" : undefined}
                      onClick={(event) => {
                        event.preventDefault();
                        dispatchFollow({ type: "button" });
                        viewportRef.current?.focus({ preventScroll: true });
                      }}
                      render={<button type="button" />}
                      title="Jump to the latest message"
                    >
                      <MessageToolIcon.latest aria-hidden="true" />
                    </MessageScrollerButton>
                  ) : (
                    <MessageScrollerButton
                      onClick={(event) => {
                        // Ours, not the scroller's: it would scroll before it had been told to follow again.
                        event.preventDefault();
                        dispatchFollow({ type: "button" });
                      }}
                    />
                  )}
                  <ScrollNewestQueuedIntoView
                    newest={queued.at(-1)?.id ?? null}
                    onQueued={followOnQueued}
                  />
                  {/* An older page on its way, or one that couldn't be read: over the top of the view. */}
                  {older && (older.reading || older.failed) ? (
                    <OlderMessagesRow older={older} />
                  ) : null}
                  {/* What's new couldn't be read: over the bottom of the view, taking no room. */}
                  {newer ? <NewerMessagesRow newer={newer} /> : null}
                  <FollowScroll request={follow.request} />
                  {/* After the scroller's own landing at the end, in the same commit: before any paint. */}
                  <OpenOn
                    id={openOn}
                    onBackToEnd={openedAtEnd}
                    onLanded={openedOnRow}
                    onMoved={openPlaceTouched}
                    viewportRef={viewportRef}
                  />
                  {/*
                   * Not while every turn is in view: beside two short turns its marks read as a stray
                   * dash in the margin, and choosing one moved nothing.
                   */}
                  {allInView ? null : (
                    <TranscriptRail
                      redesign={redesign}
                      active={activeTurn}
                      onJump={jump}
                      turns={turns}
                    />
                  )}
                </MessageScroller>
              </MessageScrollerProvider>
            </LateRenderersContext.Provider>
          </SentFilesContext.Provider>
        </FolderNamesContext.Provider>
      </BrowserWaitContext.Provider>
    </ArrivalsLive>
  );
  const withModels = (
    <JobStoppedByYou.Provider value={stoppedByPerson}>
      {replyModels ? (
        <ReplyModels.Provider value={replyModels}>
          {transcript}
        </ReplyModels.Provider>
      ) : (
        transcript
      )}
    </JobStoppedByYou.Provider>
  );
  // Previews without the app's query client draw the same transcript without reading reactions.
  if (!queryClient) return withModels;
  const hasPerson = items.some(
    (item) => item.kind === "text" && item.role === "user",
  );
  return (
    <ThreadReactions threadId={hasPerson ? threadId : undefined}>
      {withModels}
    </ThreadReactions>
  );
}
