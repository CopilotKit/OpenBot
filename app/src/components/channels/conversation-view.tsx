import type { Message } from "@ag-ui/core";
import type { Attachment } from "@copilotkit/react-core/v2";
import { midTurnMessageId } from "@openbot/shared/mid-turn-message";
import { equalJitter } from "@openbot/shared/retry-wait";
import { QueryClientContext } from "@tanstack/react-query";
import {
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { useBotLook } from "@/components/agents/bot-look";
import {
  ChatTranscript,
  type NewerMessages,
  type OlderMessages,
  skillLabels,
} from "@/components/channels/chat-transcript";
import {
  type AgentOption,
  type CommandOption,
  Composer,
  type ComposerDraft,
  type ComposerProps,
  type DroppedAttachments,
  type QueueAction,
  type QueuedMessage,
  type QueueTransition,
  reduceQueue,
} from "@/components/channels/composer";
import {
  keepUnsentOnly,
  putInBox,
  queueKeepsUnsent,
  sentUnderOf,
} from "@/components/channels/composer/kept-first-message";
import {
  putHeldWordsInBox,
  reopenBox,
} from "@/components/channels/composer/put-back";
import {
  isKeptForTheNextPage,
  StillWorkingError,
} from "@/components/channels/composer/queue";
import {
  forgetReadByTheBot,
  keepReadByTheBot,
  letGoReadByTheBot,
  onQueuedInChanged,
  placeReadByTheBot,
  queuedIn,
  queueShown,
  type ReadByTheBot,
  readByTheBotIn,
  queueSaved,
  setQueuedIn,
  showingQueue,
} from "@/components/channels/composer/queue-store";
import { ComposerColumn } from "@/components/channels/conversation-columns";
import {
  JobHeldSteps,
  JobStoppedByYou,
  NOT_HELD,
} from "@/components/channels/cut-off-word";
import type { ComposerCall } from "@/components/channels/voice-call-slot";
import { JobEndedHere } from "@/components/computer/job-ended-ask";
import { BannerStrip } from "@/components/layout/top-banner";
import {
  type JobEndedView,
  transcriptClosing,
} from "@/components/main-chat/job-ended";
import {
  NotifyPrompt,
  notifyPromptAnswered,
} from "@/components/notifications/notify-prompt";
import { BotMentionable } from "@/components/shared-chat/mention-text";
import { StarPrompt } from "@/components/star-prompt/star-prompt";
import { Card } from "@/components/ui/card";
import { deleteAttachment } from "@/lib/api/generated/conversations/conversations";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { personalSignal } from "@/lib/auth/signed-in-person";
import { pageLeaving } from "@/lib/cancelled-reads";
import { useArtifactAsks } from "@/lib/channels/artifact-asks";
import { refreshConversationFiles } from "@/lib/channels/conversation-files";
import { readThrough, useOpenedUnread } from "@/lib/channels/mark-read";
import {
  canHandToBot,
  handToBot,
  readByTheBot,
  takeBack,
} from "@/lib/channels/mid-turn";
import {
  onTurnFinishedAway,
  turnsGoingAway,
} from "@/lib/channels/turns-finished-away";
import type { ModelFallback } from "@/lib/copilot/model-fallback";
import type { PartsNotLoaded } from "@/lib/copilot/parts-not-loaded";
import type { Retrying } from "@/lib/copilot/reconnecting";
import type { ComposerAttachmentLimits } from "@/lib/deployment/queries";
import type { Failure } from "@/lib/load-failure";
import type { DividerLabel } from "@/lib/main-chat/unread-divider";
import { useNotificationPermission } from "@/lib/notifications/permission";
import { stopIfNeedsCard } from "@/lib/plan/queries";
import { isReplyDraftKey } from "@/lib/requests/dock-memory";
import { type HeldFor, HeldForRequestError } from "@/lib/requests/held-for";
import { newId } from "../../lib/new-id";
import {
  type Resend,
  type SendAsPerson,
  SendAsPersonContext,
} from "./send-as-person";

/** How soon a drain the Bot was still too busy for goes again. Nothing is sent while it waits. */
export const STILL_WORKING_RETRY_MS = 500;
/** The longest a waiting message goes between tries, however long the Bot stays busy. */
export const STILL_WORKING_RETRY_MAX_MS = 4_000;

/**
 * How long a waiting message waits after its `tries`th refusal in a row: under a ceiling that doubles
 * from {@link STILL_WORKING_RETRY_MS} up to {@link STILL_WORKING_RETRY_MAX_MS}, at least half of it and
 * the rest at random (`equalJitter`), so every tab a busy Bot turned away doesn't ask again at once.
 */
export function stillWorkingWaitMs(
  tries: number,
  random: number = Math.random(),
): number {
  return equalJitter(
    Math.min(STILL_WORKING_RETRY_MS * 2 ** tries, STILL_WORKING_RETRY_MAX_MS),
    random,
  );
}

export function ConversationView({
  mainChat = false,
  messages,
  threadId,
  busy = false,
  notice,
  attached,
  answerPrompt,
  composerPrompt,
  dock,
  agents = [],
  commands,
  channelId,
  sendAgainKey,
  holdsFilesUntilSent = false,
  severalAgents = false,
  attachmentLimits,
  disabled = false,
  onSendHeld,
  holdsForRequest,
  composerHint,
  onAddressedChange,
  pending = false,
  autoFocus = false,
  stopped,
  refusals,
  stoppedNotice,
  carryOn,
  onSendUnsent,
  stoppedWay,
  onStopResume,
  continueStopped,
  stoppedDismissed,
  onDismissStopped,
  working,
  reconnecting = null,
  modelFallbacks,
  partsNotLoaded,
  stoppable,
  waitsOnPerson,
  queueWhileBusy = false,
  queueKey,
  onReadAgain,
  midTurnMessages = false,
  freeToSend,
  restoring = false,
  readOnly = false,
  kept = false,
  carriedCalls,
  older,
  newer,
  intro,
  firstView,
  starterSuggestions,
  onSubmit,
  onStop,
  voiceCall,
  modelPicker,
  draftKey,
  composerOpening,
  starting = false,
  hiddenMessages,
  divider,
  onFollowing,
  aboveComposer,
  composerHeader,
  inPlaceOfComposer,
  composerMenuRows,
  mention,
  onTaggedChange,
  finish,
  transcriptLabel,
  jobStoppedByYou,
  jobHeld,
  jobCarriesOn,
  jobEnded,
}: {
  /** Only an orchestrating Bot's main chat frames its replies in bubbles in the new design. */
  mainChat?: boolean;
  /**
   * This conversation's job as far as the person's take over goes: held by them now, and the steps a
   * take over cut (`JobHeldSteps`). Redesign only.
   */
  jobHeld?: { now: boolean; steps: ReadonlySet<string> };
  /**
   * The person stopped this conversation's job: the step their Stop cut off says "Stopped"
   * (`JobStoppedByYou`). Redesign only.
   */
  jobStoppedByYou?: boolean;
  /**
   * This conversation's job is at work: a step cut off at the very end of it is being carried on,
   * and reads as under way (`ChatTranscript`'s `carriesOn`). Redesign only.
   */
  jobCarriesOn?: boolean;
  /** How this conversation's job ended, drawn at the end of its transcript (`JobEnded`). */
  jobEnded?: JobEndedView;
  /**
   * The message box's @ beside +, named for where it is (`mentionLabel`): in a main chat or a
   * subthread, where a tag brings in another Bot. Absent: no @ button. Redesign only.
   */
  mention?: string;
  /** The transcript's name: "Chat with {Bot}" or "Subthread, {title}". Redesign only. */
  transcriptLabel?: string;
  /** The finish of the conversation's Bot (`finishAttributes`), set on the whole conversation. Redesign only. */
  finish?: string;
  /** Told every Bot tagged in the message box: forwarded to the composer. Redesign only. */
  onTaggedChange?: ComposerProps["onTaggedChange"];
  /** Rows under "Attach a file" in the message box's + menu: Hand back, in a subthread. */
  composerMenuRows?: ComposerProps["menuRows"];
  /** Told whether the transcript follows its end: forwarded to the transcript. Redesign only. */
  onFollowing?: (following: boolean) => void;
  /** A main chat's messages left out (`shownWork`): forwarded to the transcript. Redesign only. */
  hiddenMessages?: ReadonlySet<string>;
  /** A main chat's unread line: forwarded to the transcript. Redesign only. */
  divider?: { at: string; label: DividerLabel };
  /**
   * Drawn right above the message box, under the dock, in its column: in a main chat or subthread,
   * what the screen says of who drives it (`MainChatStack`). Redesign only.
   */
  aboveComposer?: ReactNode;
  /**
   * The message box's own top line, inside its frame, in place of the notifications offer: in a main
   * chat or subthread, the line that says what Send will do with the Bots tagged. Redesign only.
   */
  composerHeader?: ReactNode;
  /**
   * Drawn in place of the message box: the bar of a subthread its Bot drives, with Take over.
   * Redesign only.
   */
  inPlaceOfComposer?: ReactNode;
  messages: readonly Message[];
  threadId?: string;
  busy?: boolean;
  /** Shown above the composer. An error, or why this conversation is read-only. */
  notice?: ReactNode;
  /**
   * A questionnaire that sits just above the composer while a Bot waits for its answer.
   */
  attached?: ReactNode;
  /** A question answered directly in the composer. */
  answerPrompt?: ComposerProps["answerPrompt"];
  /**
   * What the empty box says, and what a screen reader calls it, when the next message is not a new
   * request: an answer to a Bot's question. Absent, the composer's own ("Message…" in the new design).
   */
  composerPrompt?: { placeholder: string; label: string };
  /**
   * The new design's decision dock, right above the message box: what the conversation's Bots wait
   * on the person for, answered there and nowhere else (`useRequestDock`).
   */
  dock?: ReactNode;
  agents?: readonly AgentOption[];
  /**
   * The `/` menu for this Bot's granted skills, supplied by the route that owns grant loading.
   */
  commands?: readonly CommandOption[];
  /**
   * The channel this conversation belongs to, forwarded to the composer so it can upload
   * attachments to it. Omitted by a caller with no channel yet: `/channel/new` creates one on
   * first send.
   */
  channelId?: string;
  /**
   * For a screen with no channel yet: the key its Try again presses this box's Send by
   * (`useUnsentNotice`). Forwarded to the composer.
   */
  sendAgainKey?: string;
  /**
   * No channel yet, and files are still welcome: the composer holds them until the first message
   * creates the conversation. See `Composer`.
   */
  holdsFilesUntilSent?: boolean;
  /** One message may name several Bots, each answering in turn: a shared conversation's first one. */
  severalAgents?: boolean;
  /** How large a picked file may be, forwarded to the composer (`useAttachmentLimits`). */
  attachmentLimits?: ComposerAttachmentLimits;
  disabled?: boolean;
  /** Writing is open and sending waits on the caller; forwarded to the composer. */
  onSendHeld?: () => void;
  /**
   * The request a message about to leave here is held for (lib/requests/held-for.ts), the caller
   * having brought it forward; null when it goes. Asked of every way a message leaves: typed and
   * sent, typed while the Bot works (never queued), and drained from the queue or sent from it with
   * Send now. A held message's words go back in the box, never back in the queue, so a "yes" never
   * goes out after the request is decided.
   */
  holdsForRequest?: (draft: ComposerDraft) => HeldFor | null;
  /** Why a held message didn't go, drawn in the box (`useHeldHint`); forwarded to the composer. */
  composerHint?: ComposerProps["hint"];
  /** Which Bot the message in the box goes to, as it changes; forwarded to the composer. */
  onAddressedChange?: (agentId: string | null) => void;
  /**
   * A turn is in flight: the Bot has been asked something and has not come back yet.
   *
   * It has to mean the TURN and not the run underneath it. A turn that uses the browser is several
   * runs in a row with the agent reporting itself idle between them, and a caller that passes its
   * agent's run status straight through will tell this component the conversation is free in the
   * middle of an answer. `queueWhileBusy` is the part that cannot survive that, because the queue
   * drains on this falling.
   */
  pending?: boolean;
  /** Focus the composer the moment it can take a caret; forwarded to the composer. */
  autoFocus?: boolean;
  /** Why the last turn ended without an answer. Drawn at the end of the transcript, not here. */
  stopped?: Failure;
  /** Turns the server refused, each under its own message; see the transcript's `refusals`. */
  refusals?: ReadonlyMap<string, string>;
  /** Drawn under `stopped`, or else the latest refusal (the transcript's `stoppedNotice`). */
  stoppedNotice?: ReactNode;
  /**
   * What Continue says for the person, for a turn that was cut off part way: a button beside
   * `stopped`. Sent as a message from the composer is, so one pressed while a turn is in flight is
   * parked, drawn as queued, and sent once that turn is over.
   */
  carryOn?: string;
  /** Try again beside `stopped`, for a message that never reached the server (the transcript's). */
  onSendUnsent?: () => void;
  /** The way on beside `stopped`, for a message refused for good (the transcript's `stoppedWay`). */
  stoppedWay?: ReactNode;
  /**
   * Stops a turn that goes on by itself at a usage limit's reset, before it does (the transcript's
   * `onStopResume`), given when it would have.
   */
  onStopResume?: (resumesAt: number) => void;
  /**
   * What Continue says for the person under OpenBot's note on work it stopped at a limit (the
   * transcript's `onContinueStopped`). Sent as Continue is.
   */
  continueStopped?: string;
  /** `stopped` was dismissed for this turn: see the transcript's `stoppedDismissed`. */
  stoppedDismissed?: boolean;
  /** Dismiss `stopped`; see the transcript's `onDismissStopped`. */
  onDismissStopped?: () => void;
  /** Work the conversation waits on that is not this tab's run. Drawn at the end of the transcript. */
  working?: ReactNode;
  /** The Bot is waiting to ask its model again; see the transcript's `reconnecting`. */
  reconnecting?: Retrying | null;
  /** Answers given on another model after a refusal; see the transcript's `modelFallbacks`. */
  modelFallbacks?: ReadonlyMap<string, ModelFallback>;
  /** Parts of the Bot a run went on without; see the transcript's `partsNotLoaded`. */
  partsNotLoaded?: ReadonlyMap<string, PartsNotLoaded>;
  /**
   * There is a run for Stop to abort, which is a narrower fact than `pending` and is the honest one
   * to draw a Stop button from. Defaults to `pending` for a caller with no gap between the two.
   */
  stoppable?: boolean;
  /** The turn waits on the person with no run going; see the composer's `waitsOnPerson`. */
  waitsOnPerson?: boolean;
  /**
   * Let somebody type at a Bot that is already working, and run what they typed when it finishes.
   *
   * Off by default, and asked for rather than assumed, because it is only true of a conversation
   * that will still be here when the turn ends. The compose screen creates the channel on send and
   * navigates away; a message parked there would go down with the unmount, and a message that
   * silently disappears is a worse answer than a send button that will not go.
   *
   * The other place somebody talks to a Bot, the direct `/bot` chat, does not get this either, and
   * not by a decision made here: that screen draws CopilotKit's own chat rather than this composer,
   * so there is nothing on it for this flag to reach. Giving it the same affordance means either
   * moving it onto this composer or asking for it upstream, and neither is a queue.
   */
  queueWhileBusy?: boolean;
  /**
   * Which conversation the queue belongs to (`composer/queue-store.ts`). With it, what is queued
   * stays queued when the person looks at another conversation and comes back, or reloads, and goes
   * once the turn ends, from here or, while they are elsewhere, from this view as it closed. Without
   * it the queue is this view's own and goes when the view does.
   */
  queueKey?: string;
  /**
   * Read the conversation again: a message the Bot read out of the queue is drawn where it was read
   * until the conversation's messages hold it, and this brings it in its true place
   * (`keepReadByTheBot`).
   */
  onReadAgain?: () => void;
  /**
   * The server hands a message typed while the Bot works to the Bot at its next step
   * (`useMidTurnMessages`). With `queueKey`, a queued message of words alone is handed to it, and
   * leaves the queue once the Bot has read it (`lib/channels/mid-turn.ts`).
   */
  midTurnMessages?: boolean;
  /**
   * Whether the conversation is free for the next message, asked before what is queued goes:
   * `true` or `false` when the answer is known here, a promise when the server has to be asked
   * (after a Stop, while the stopped run may still be going there). Answered `false`, the queue
   * stays as it is, on screen with Remove, and is tried again shortly. Without it, it goes.
   */
  freeToSend?: () => boolean | Promise<boolean>;
  /** History has been asked for and has not arrived. Drawn as placeholder rows; see `ChatTranscript`. */
  restoring?: boolean;
  /**
   * The transcript's message rows are for reading only; queued messages and notices stay live. See
   * `ChatTranscript`.
   */
  readOnly?: boolean;
  /**
   * The messages are what this conversation showed the last time it was open, drawn while its history
   * is read again (`lib/copilot/kept-transcripts.ts`). They do not slide in; see `ChatTranscript`.
   */
  kept?: boolean;
  /** Earlier steps the server is still doing; see `ChatTranscript`. */
  carriedCalls?: readonly string[];
  /** Older messages of a long conversation still to read as the person scrolls back; see `ChatTranscript`. */
  older?: OlderMessages;
  /** What's new couldn't be read after every try: said over the view with Try again; see `ChatTranscript`. */
  newer?: NewerMessages;
  /**
   * The top of the conversation, drawn above the first message and scrolled away with it. Only
   * where Bots are orbs (`useBotLook`); elsewhere the transcript starts at its first message.
   */
  intro?: ReactNode;
  /**
   * A Bot's first view in its empty main chat (`FirstGreeting`), in place of `intro` whatever the
   * Bots look like. It carries the Bot's starter, so the starter suggestions aren't drawn with it.
   */
  firstView?: ReactNode;
  /**
   * One-time starter tasks, separate from the Bot introduction and its attribution. Directly above
   * the composer, and not drawn while `attached` is out.
   */
  starterSuggestions?: ReactNode;
  onSubmit: (draft: ComposerDraft) => void | Promise<void>;
  /**
   * Stop the Bot mid-answer; forwarded to turn the send button into a stop button. `forNext` is
   * Send now's stop: the turn makes way for a queued message, so it is not said to have stopped.
   */
  onStop?: (stop?: { forNext?: boolean }) => void;
  voiceCall?: ComposerCall;
  /** The composer's model picker. See `Composer`. */
  modelPicker?: ReactNode;
  /** Which conversation's unsent message the composer keeps. See `Composer`. */
  draftKey?: string;
  /**
   * Changed to open the composer again, so it reads its draft once more: it reads it only as it
   * opens, and a message put back in the draft afterwards would not show otherwise.
   */
  composerOpening?: number;
  /**
   * The conversation is still being made: the placeholder (`/start`). Its box is live, and what
   * is typed there goes on to the conversation's box (`draftKey`, `handDraftOn`); nothing about the
   * conversation itself, such as the ask to star OpenBot, is offered until it exists.
   */
  starting?: boolean;
}) {
  /*
   * THE QUEUE LIVES HERE BECAUSE BOTH HALVES OF IT DO.
   *
   * The composer is what knows a turn is in flight and is where a message is typed; the transcript
   * is where the person has to be able to see that it landed. This is the nearest thing that owns
   * them both, and putting the list in either one would mean handing it straight back out again.
   *
   * The list itself is kept by conversation (`composer/queue-store.ts`), so it outlives this view:
   * see `queueKey`.
   */
  const orbs = useBotLook() === "orb";
  const [ownKey] = useState(() => `view:${newId()}`);
  const key = queueKey ?? ownKey;
  // The store reads the person working here now. A callback outliving this visit must never
  // restore, release or send something from the queue the next person opens under this key.
  const visit = personalSignal();
  const queued = useSyncExternalStore(
    useCallback(
      (changed: () => void) => onQueuedInChanged(key, changed),
      [key],
    ),
    () => queuedIn(key),
  );
  /*
   * WHAT THE BOT READ OF THE QUEUE IS ON SCREEN AS SENT, under the id the conversation keeps it by
   * (`mid-turn-<id>`), where it was read, until the conversation's messages hold that id
   * (`keepReadByTheBot`). Only while this view is open: opened again, the conversation has it.
   */
  const readHere = useSyncExternalStore(
    useCallback(
      (changed: () => void) => onQueuedInChanged(key, changed),
      [key],
    ),
    () => readByTheBotIn(key),
  );
  useEffect(() => {
    forgetReadByTheBot(key);
    return () => forgetReadByTheBot(key);
  }, [key]);
  const drawn = useMemo(
    () => withReadByTheBot(messages, readHere),
    [messages, readHere],
  );
  const readAgainFor = useRef(new Set<string>());
  const readAgainTimers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const onReadAgainRef = useRef(onReadAgain);
  onReadAgainRef.current = onReadAgain;
  useEffect(() => {
    if (readHere.length === 0) return;
    const held = new Set(messages.map((message) => message.id));
    const arrived = new Set(
      readHere
        .filter((read) => held.has(midTurnMessageId(read.message.id)))
        .map((read) => read.message.id),
    );
    if (arrived.size > 0) letGoReadByTheBot(key, arrived);
    // Placed after the message last on screen as the Bot read it, before anything said after.
    placeReadByTheBot(key, messages.at(-1)?.id ?? null);
    // And the conversation read again for it, once, a moment later: that brings its true place.
    const unread = readHere.filter(
      (read) =>
        !arrived.has(read.message.id) &&
        !readAgainFor.current.has(read.message.id),
    );
    if (unread.length === 0) return;
    for (const read of unread) readAgainFor.current.add(read.message.id);
    readAgainTimers.current.add(
      setTimeout(
        () => onReadAgainRef.current?.(),
        equalJitter(READ_AGAIN_AFTER_MS),
      ),
    );
  }, [key, messages, readHere]);
  useEffect(() => {
    const timers = readAgainTimers.current;
    return () => {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    };
  }, []);

  /**
   * Files the queue left behind AND the reason it did, forwarded to the composer so it can say so
   * rather than leaving somebody to notice on their own that a file they attached is not going to
   * be sent. See `reduceQueue`'s `droppedAttachments` for the two ways a row gets here.
   *
   * Saying so is only half of it, and `releaseStagedAttachment` below is the other half: these rows
   * are still staged server-side, and telling somebody about them without giving them back is a
   * warning shipped alongside its own cause.
   *
   * The cause travels with them because `reduceQueue` cannot supply it — it reports the same
   * `Attachment[]` whether the files were bumped off a merged draft by the cap or carried out of the
   * queue by a message somebody removed, and the composer's sentence for one is false about the
   * other.
   *
   * Only ever set, never appended to: each transition is its own event, and the composer is what
   * turns a new object here into new rejection lines, one batch per event, rather than this file
   * accumulating a list nobody here has any other use for.
   */
  const [droppedAttachments, setDroppedAttachments] =
    useState<DroppedAttachments>();

  /**
   * A turn this screen started and has not seen finish.
   *
   * It is a backstop under `pending` rather than the thing that makes `pending` usable. A caller
   * that reports the turn honestly already covers the gap between `onSubmit` being called and the
   * turn showing up in its own state; one that does not leaves a gap in which a person typing
   * quickly would have their second message read as the start of a second turn, two runs at once on
   * one thread racing each other's history.
   *
   * It cannot be the whole answer, and it was a mistake to let it look like one. This only knows
   * about turns that came in through the composer. A channel starts turns by other routes — the
   * first message of a new channel, a button inside a rendered component — and for those the only
   * thing standing between a parked correction and a mid-answer drain is what the caller passes as
   * `pending`.
   *
   * The composer tracks the same await for its own send button. Two trackers of one promise, which
   * is duplication, and they cannot drift: they rise in the same tick and fall on the same resolve.
   * The alternative is a callback out of the composer announcing an edge, which is a larger surface
   * for the same fact.
   */
  const [running, setRunning] = useState(false);
  const notificationPermission = useNotificationPermission();
  const inFlight = pending || running;
  /*
   * A Bot's turn ended: what it made, sent, said and read is read again for the conversation's Files
   * and links, as the transcript reads its own history again then.
   */
  // Read without requiring one: a conversation drawn on its own (a test, a preview) has no cache.
  const queryClient = useContext(QueryClientContext);
  const wasInFlight = useRef(inFlight);
  useEffect(() => {
    if (wasInFlight.current && !inFlight && channelId !== undefined)
      refreshConversationFiles(queryClient, channelId);
    wasInFlight.current = inFlight;
  }, [inFlight, channelId, queryClient]);
  /**
   * Where a parked message of words goes to the Bot for its next step (`lib/channels/mid-turn.ts`):
   * a conversation that keeps its queue, on a server that takes them.
   */
  const handsTo =
    midTurnMessages && queueWhileBusy && queueKey !== undefined
      ? channelId
      : undefined;

  /**
   * Every change to the queue goes through here.
   *
   * The store is what the decisions read (`queuedIn`), not `queued`. React state is a render behind,
   * and both callers below have to know what is actually queued at the moment they are called rather
   * than at the moment they were last rendered — one of them is an effect firing on the same commit
   * that emptied the list.
   *
   * THE WHOLE TRANSITION COMES BACK, NOT JUST THE RUN. It used to hand back `next.run` alone, which
   * was every caller's whole interest until a failed run became something either of them had to
   * answer for: a run can only be put back if you know which of the messages in it the queue
   * contributed, and that is on the transition beside it. Recomputing it out here would mean
   * re-deriving from a queue this function has already emptied.
   */
  const apply = useCallback(
    (action: QueueAction) => {
      const next = applyToQueue(key, action, queueKey !== undefined);
      // Only on an actual drop, so a settle or a remove that let go of nothing does not hand the
      // composer a fresh empty array it has no reason to react to.
      if (next.droppedAttachments.length > 0) {
        /*
         * THE ACTION IS WHAT SAYS WHICH OF THE TWO CAUSES THIS WAS, and this is the only place that
         * has both halves. `reduceQueue` reports the same `Attachment[]` whether the files were
         * bumped off a merged draft by the cap or carried out of the queue by a message somebody
         * removed, so the cause cannot be recovered downstream — and the composer's sentence for one
         * of them is false about the other.
         */
        setDroppedAttachments({
          attachments: next.droppedAttachments,
          cause:
            action.type === "remove"
              ? "queued-message-removed"
              : "merged-over-cap",
        });
      }
      return next;
    },
    [key, queueKey],
  );

  /**
   * THE BOT READ A HANDED MESSAGE AT ONE OF ITS STEPS: its run streamed it into the conversation as
   * the person's message, so it leaves the queue and is in the transcript where the Bot read it.
   */
  useEffect(() => {
    const read = readByTheBot(messages);
    if (read.size === 0) return;
    if (!queuedIn(key).some((message) => read.has(message.id))) return;
    apply({ ids: read, type: "read" });
  }, [apply, key, messages]);

  /**
   * LEAVING WITH SOMETHING QUEUED.
   *
   * A queue of the conversation's own (`queueKey`) stays queued, files and all: the turn it waits
   * for goes on in this tab after the view closes, so the person comes back to it still queued, and
   * if that turn ends while they are elsewhere it goes then, sent by this view as it closed, the way
   * Claude Code sends what was queued in a session moved to the background
   * (`sendQueuedWhenTurnEndsAway`). Its staged rows are not released: a queued message still holds
   * them.
   *
   * A queue of this view's own goes with it, and its staged rows are released, since nothing else
   * holds them. Best-effort: the requests go out from a view that is already gone, and a tab
   * closing is left to the sweeper (`cull-staged-attachments.ts`).
   */
  const leaving = useRef({ channelId, disabled, idle: true });
  leaving.current = {
    channelId,
    disabled,
    idle: !(pending || running) && !disabled,
  };
  useEffect(() => {
    const shown = showingQueue(key);
    cancelSendWhenTurnEndsAway(key);
    return () => {
      shown();
      if (visit.aborted) return;
      if (queueKey === undefined) {
        for (const message of queuedIn(key)) {
          for (const attachment of message.attachments) {
            releaseStagedAttachment(attachment);
          }
        }
        setQueuedIn(key, [], { keep: false });
        return;
      }
      const { channelId: conversation, disabled: off, idle } = leaving.current;
      if (conversation === undefined || off || queuedIn(key).length === 0)
        return;
      sendQueuedWhenTurnEndsAway({
        channelId: conversation,
        idle,
        key,
        send: (draft) => startRef.current(draft),
      });
    };
  }, [key, queueKey, visit]);

  /**
   * A RUN BUILT OUT OF THIS QUEUE FAILED, SO THE DRAIN WAITS FOR A TURN BEFORE TRYING AGAIN.
   *
   * Without it the restore below is a spin. The drain effect reads the store (`queuedIn`) rather than
   * the state, so the restored messages are visible to it the instant `apply` writes them — and the
   * commit that clears `running` schedules that effect with no ordering guarantee against the
   * rejection that restores. The two land in either order, so on a server that is refusing every
   * request the queue could be re-sent immediately, fail, restore, and be re-sent again, as fast as
   * the round trip allows. A retry the person did not ask for is not a retry, it is a loop.
   *
   * A REF AND NOT STATE, for the reason the queue is read from the store: the effect that reads
   * this runs on the commit that clears `running`, and a state update made in the rejection is a
   * render behind. It also must not itself cause a render — nothing on screen changes when a queue
   * is held back; the entries are drawn as parked either way.
   */
  const heldBack = useRef(false);

  /**
   * PUT A FAILED RUN'S MESSAGES BACK WHERE THEY CAME FROM, and hold the drain until somebody asks.
   *
   * The one answer to a failed send, used by both paths that can produce a run. See the drain's
   * `catch` for why restoring rather than releasing, and `heldBack` for why the hold.
   */
  /**
   * A drain refused because the Bot still had the turn (`StillWorkingError`) asked nothing of the
   * server, so it is not held back: it goes again on this tick, until the Bot is free.
   */
  const [busyRetry, setBusyRetry] = useState(0);
  /**
   * How many tries in a row the Bot was too busy for. Each one waits twice as long as the last, up
   * to `STILL_WORKING_RETRY_MAX_MS`: a try may ask the server whether a run is still going, and a
   * run the server is still letting go of can take a while. Back to none once a send goes.
   */
  const busyTries = useRef(0);
  /**
   * Not before this, the next try: the turn that was refused ending must not send again at once,
   * which went round as fast as the server answered. `busyRetry` brings the drain back then.
   */
  const tryNotBefore = useRef(0);
  const tryAgainSoon = useCallback(() => {
    const wait = stillWorkingWaitMs(busyTries.current);
    busyTries.current += 1;
    // A few milliseconds short, so the timer that brings the drain back is never turned away.
    tryNotBefore.current = Date.now() + wait - 10;
    setTimeout(() => setBusyRetry((tick) => tick + 1), wait);
  }, []);
  const restoreFailedRun = useCallback(
    (
      messages: readonly QueuedMessage[],
      error?: unknown,
      /** The half of the run that goes back to the box instead (`queueTookBack`). */
      live?: ComposerDraft,
    ) => {
      if (visit.aborted || messages.length === 0) {
        return;
      }
      /*
       * A PAGE THAT IS GOING PUTS NOTHING BACK IN THE QUEUE THAT IT KEPT FOR THE NEXT PAGE: THE KEPT
       * COPY IS THE MESSAGE'S ONE OWNER. Leaving a page stops the requests it has out, and a send
       * stopped so can read as refused (`StillWorkingError`) or as failed. Its message is kept in
       * this browser until the server has it, and a page going never lets go of that copy
       * (`forgetUnsent`, kept-first-message.ts): the next page reads the thread and puts the words
       * back in the box only if the server never got them. Parked here as well, the queue (kept in
       * the tab, `queue-store.ts`) held the same words too, and the next page sent them by itself
       * from the queue while its box offered them again: one message with two owners, sent twice or
       * shown twice. So a run whose message was kept so (`isKeptForTheNextPage`, noted by `say` in
       * channel-chat.tsx) is not restored here, whatever it failed with. One refused before it was
       * kept (the Bot still had the turn) is parked as before: the queue is its only owner.
       */
      if (isKeptForTheNextPage(error)) return;
      /*
       * HELD FOR A REQUEST (`holdsForRequest`, or the server's own hold): the words go back in the
       * box, where the person decides what to send, and never back in the queue. Queued again, they
       * went out with the next turn once the request was decided: a "yes" posted after the fact.
       */
      if (
        error instanceof HeldForRequestError &&
        // With a half typed in the box, that box settles the copy as it takes its own words back.
        heldBackInBox(
          channelId,
          messages,
          live ? undefined : sentUnderOf(error),
        )
      )
        return;
      const stillWorking = error instanceof StillWorkingError;
      // Before the restore, not after: the effect reads both off refs, and the guard has to be
      // true by the moment the queue is non-empty again rather than one statement later.
      heldBack.current = !stillWorking;
      apply({ messages, type: "restore" });
      queueTookBack(key, channelId, error, live);
      if (stillWorking) tryAgainSoon();
    },
    [apply, channelId, key, tryAgainSoon, visit],
  );
  /** Read through a ref, so a caller's inline function does not re-run the drain effect. */
  const freeToSendRef = useRef(freeToSend);
  freeToSendRef.current = freeToSend;
  /** A drain asking `freeToSend` and not answered yet: one ask at a time. */
  const askingFree = useRef(false);
  /** A drain taking back what was handed to the Bot, not answered yet (`takeBackHanded`). */
  const takingBack = useRef(false);
  /** `inFlight` and `disabled` as of now, for a drain that goes once the server has answered. */
  const nowIdle = useRef(true);
  nowIdle.current = !(pending || running) && !disabled;

  const start = async (draft: ComposerDraft) => {
    /*
     * HELD BEFORE IT GOES, whichever way it leaves: drained from the queue, sent from it with Send
     * now, or pressed as Continue. The caller puts the words back in the box (`restoreFailedRun`),
     * never back in the queue.
     */
    const held = holdsForRequestRef.current?.(draft);
    if (held) throw new HeldForRequestError(held);
    setRunning(true);
    try {
      await onSubmit(draft);
      busyTries.current = 0;
      // The person's files are in the conversation now: its Files and links list them.
      if (
        !visit.aborted &&
        draft.attachments.length > 0 &&
        channelId !== undefined
      )
        refreshConversationFiles(queryClient, channelId);
    } finally {
      setRunning(false);
    }
  };
  /** Read through a ref, as `onSubmit` is: an inline function from the route re-runs nothing. */
  const holdsForRequestRef = useRef(holdsForRequest);
  holdsForRequestRef.current = holdsForRequest;
  /** The same ask for the composer, one function for the life of the view. */
  const composerHolds = useCallback(
    (draft: ComposerDraft) => Boolean(holdsForRequestRef.current?.(draft)),
    [],
  );
  /** Read through a ref so an inline `onSubmit` from the route does not re-run the drain effect. */
  const startRef = useRef(start);
  startRef.current = start;

  /**
   * Send now, or park it. Which one is the composer's call: it holds the only accurate view of
   * whether a turn is in flight, and `reduceQueue` holds what follows from the answer.
   */
  const submit = useCallback(
    (draft: ComposerDraft, whileBusy: boolean) => {
      const id = newId();
      // Sent now, with the queue: whatever of it was handed to the Bot is taken back, so no step
      // of the next turn reads it a second time.
      if (!whileBusy)
        void takeBackHanded(key, channelId, queueKey !== undefined);
      const next = apply({
        busy: whileBusy,
        draft,
        id,
        type: "submit",
      });
      if (!next.run) {
        /*
         * PARKED WHILE THE BOT WORKS, AND HANDED TO IT FOR ITS NEXT STEP, where the server takes
         * them. Marked before it goes, so a turn that ends meanwhile takes it back before sending
         * the queue rather than sending it twice. Refused, it is an ordinary queued message.
         */
        const parked = next.queue.find((message) => message.id === id);
        if (whileBusy && handsTo && parked && canHandToBot(parked)) {
          apply({ id, type: "handed" });
          void handToBot(handsTo, parked).then((taken) => {
            if (!visit.aborted && !taken)
              apply({ ids: new Set([id]), type: "returned" });
          });
        }
        return undefined;
      }
      const run = next.run;
      const started = startRef.current(run);
      /*
       * A SEND THE BOT WAS STILL TOO BUSY FOR IS PARKED, NOT HANDED BACK. Nothing was sent: the Bot
       * still had the turn here, or the server still had a run going. The words wait as queued,
       * with Remove, and go by themselves once the Bot is free. Handed back to the box, they waited
       * for the person to send them again, which no other assistant asks of anybody.
       *
       * With the queue they joined, in the order they were typed. The live draft carries what of
       * its files the join kept.
       */
      const live: QueuedMessage = {
        attachments: draft.attachments.filter((attachment) =>
          run.attachments.includes(attachment),
        ),
        commandIds: [...draft.commandIds],
        id,
        text: draft.text,
      };
      const parkWhenBusy = started.catch((error: unknown) => {
        if (!(error instanceof StillWorkingError)) throw error;
        restoreFailedRun(
          [
            ...next.restoreIfRunFails,
            ...(live.text.trim() ||
            live.commandIds.length > 0 ||
            live.attachments.length > 0
              ? [live]
              : []),
          ],
          error,
        );
      });
      /*
       * A SEND THAT TOOK THE QUEUE WITH IT AND THEN FAILED LEAVES THE PARKED HALF HELD BY NOBODY,
       * which is the same shape the drain effect below answers, and with the same line.
       *
       * The ordinary send is not this. Its run IS the draft in the box, and the composer's `catch`
       * puts those words and those chips straight back — so `restoreIfRunFails` is empty for it and
       * this branch never runs. It is only the join, where `reduceQueue` empties the queue into an
       * outgoing draft, that produces a run carrying messages the composer never had.
       *
       * WHICH MESSAGES IS THE QUEUE'S ANSWER AND NOT ONE COMPUTED HERE. By the time this rejects,
       * the queue that knew where each message came from is empty; `restoreIfRunFails` was decided
       * on the transition that emptied it. Restoring the composer's own as well would queue a
       * second copy of the words that are back in somebody's box.
       *
       * `parkWhenBusy` IS WHAT GOES BACK TO THE COMPOSER. It rejects as `started` does for every
       * failure but a busy one, so the composer still restores the words of a send that failed; a
       * busy one is parked above and resolves, so the box stays clear. The promise below exists
       * only to hang the restore off, is settled by its own `catch`, and is deliberately dropped.
       */
      if (next.restoreIfRunFails.length > 0) {
        const carried = next.restoreIfRunFails;
        void started.catch((error: unknown) => {
          // Parked whole with the live draft, above.
          if (error instanceof StillWorkingError) return;
          restoreFailedRun(carried, error, draft);
        });
      }
      return parkWhenBusy;
    },
    [apply, channelId, handsTo, key, queueKey, restoreFailedRun, visit],
  );

  /**
   * SEND NOW ON A QUEUED MESSAGE: stop the turn, keep what it did, and send this one next.
   *
   * Idle, the message simply goes. Busy, `reduceQueue` marks it to run alone when the turn ends,
   * and Stop ends it: the same Stop as the button, so the work the turn has done so far (its
   * finished steps, their results, the reply up to that point) stays in the conversation and the
   * Bot reads all of it with this message. The drain below does the sending, on the turn ending,
   * as it does for everything else that is parked.
   *
   * A turn Stop cannot reach yet (its run has not started) is stopped once it can be. One it cannot
   * reach at all (the server carrying on after an approval) is not stopped from here, and the
   * message goes as soon as it ends, ahead of the rest.
   */
  const stopWhenStoppable = useRef(false);
  const canStop = Boolean(onStop) && (stoppable ?? pending);
  const sendQueuedNow = (id: string) => {
    /*
     * A HANDED MESSAGE IS TAKEN BACK FIRST. Read already, the Bot has it and is acting on it, so
     * there is nothing to stop the turn for: it leaves the queue. Unread, it is sent now like any
     * other queued message.
     */
    if (queuedIn(key).some((message) => message.id === id && message.handed)) {
      void takeBack(channelId, id).then((answer) => {
        if (visit.aborted) return;
        if (answer === "read") {
          apply({ ids: new Set([id]), type: "read" });
          return;
        }
        apply({ ids: new Set([id]), type: "returned" });
        sendQueuedNowRef.current(id);
      });
      return;
    }
    const next = apply({ busy: inFlight, id, type: "sendNow" });
    if (next.run) {
      const carried = next.restoreIfRunFails;
      void startRef.current(next.run).catch((error: unknown) => {
        // As a drain's failure is answered: back in the queue, nothing lost. See the drain below.
        restoreFailedRun(carried, error);
      });
      return;
    }
    if (!next.queue.some((message) => message.next)) return;
    if (canStop) onStop?.({ forNext: true });
    else stopWhenStoppable.current = true;
  };
  /** The latest, for a Send now that goes once its message is taken back. */
  const sendQueuedNowRef = useRef(sendQueuedNow);
  sendQueuedNowRef.current = sendQueuedNow;
  /** Remove on a queued message; a handed one is taken back first, and goes if the Bot read it. */
  const removeQueued = (id: string) => {
    if (!queuedIn(key).some((message) => message.id === id && message.handed)) {
      apply({ id, type: "remove" });
      return;
    }
    void takeBack(channelId, id).then((answer) => {
      if (visit.aborted) return;
      apply(
        answer === "read"
          ? { ids: new Set([id]), type: "read" }
          : { id, type: "remove" },
      );
    });
  };
  useEffect(() => {
    if (!inFlight) {
      stopWhenStoppable.current = false;
      return;
    }
    if (canStop && stopWhenStoppable.current) {
      stopWhenStoppable.current = false;
      onStop?.({ forNext: true });
    }
  }, [canStop, inFlight, onStop]);

  /**
   * CARRY ON IS SENT AS A MESSAGE TYPED HERE IS: at once while the conversation is free, parked
   * while a turn is in flight, and sent once that turn is over, by the drain below.
   *
   * Found on OpenBot Cloud: the server carried a cut-off turn on by itself, and Continue, pressed
   * then, was refused because the Bot still had the turn. The refusal was dropped, so the press did
   * nothing at all: no message, no run, nothing on screen. A send refused that way here is parked
   * the same way (`StillWorkingError`), and goes again as soon as the Bot is free. Any other failure
   * is put back as a failed drain is, and the turn says what went wrong under it.
   *
   * Offered once: not while its words are already waiting, nor while the send a press started is
   * going, so two presses never become two turns. Only that send: a turn the person typed that is
   * cut off says so with its Continue at once, while its stream is still closing, as it always has.
   * Pressed then, it waits as queued like anything sent while a turn is in flight.
   */
  const [carryOnSending, setCarryOnSending] = useState(false);
  /** The same, known before the next draw: a second press can land before the button is gone. */
  const carryOnGoing = useRef(false);
  const sendCarryOn = (text: string, resend?: Resend) => {
    if (
      carryOnGoing.current ||
      queuedIn(key).some((message) => message.text === text)
    )
      return;
    if (stopIfNeedsCard()) return;
    const started = resend
      ? resend.send()
      : submit(
          {
            agentId: null,
            attachments: [],
            commandIds: [],
            isEmpty: false,
            text,
          },
          inFlight,
        );
    if (!started) return;
    carryOnGoing.current = true;
    setCarryOnSending(true);
    void started
      .catch((error: unknown) => {
        restoreFailedRun(
          [
            {
              attachments: resend?.attachments ?? [],
              commandIds: [],
              id: newId(),
              text,
            },
          ],
          error,
        );
      })
      .finally(() => {
        carryOnGoing.current = false;
        setCarryOnSending(false);
      });
  };
  /** Whether these words are already waiting to be sent, or a press is sending: offered once. */
  const carryOnHeld = (text: string | undefined) =>
    text === undefined ||
    carryOnSending ||
    queued.some((message) => message.text === text);
  const pressCarryOn =
    carryOn === undefined || carryOnHeld(carryOn)
      ? undefined
      : () => sendCarryOn(carryOn);
  /**
   * CONTINUE ON A STOP AT A LIMIT IS THE SAME REPLY, SENT THE SAME WAY (`RunGuardNotice`): OpenBot's
   * note under the work says a reply carries it on, and Continue is that reply in one press.
   */
  const pressContinueStopped =
    continueStopped === undefined || carryOnHeld(continueStopped)
      ? undefined
      : () => sendCarryOn(continueStopped);

  /** The same press for a card in the transcript that sends for the person (`SendAsPerson`). */
  const sendAsPerson: SendAsPerson | null =
    disabled || readOnly
      ? null
      : (text, resend) =>
          carryOnHeld(text) ? undefined : () => sendCarryOn(text, resend);

  /**
   * "MAKE THIS AN ARTIFACT" IS THE PERSON ASKING, SENT AS A MESSAGE TYPED HERE IS.
   *
   * The ask goes to the Bot as an ordinary message from the person, which any Bot answers by making
   * the artifact with the `artifact_create` it already holds: a Bot connected over plain AG-UI gets
   * exactly what a built-in one does. Like Continue, it goes at once while the conversation is free
   * and waits as queued while a turn is in flight. Pressed again while the same ask is waiting or
   * still being sent, it does nothing, so two presses never become two artifacts.
   */
  const [artifactAskSending, setArtifactAskSending] = useState<string | null>(
    null,
  );
  const pressMakeArtifact = (ask: string) => {
    if (artifactAskSending === ask) return;
    if (queuedIn(key).some((message) => message.text === ask)) return;
    if (stopIfNeedsCard()) return;
    const started = submit(
      {
        agentId: null,
        attachments: [],
        commandIds: [],
        isEmpty: false,
        text: ask,
      },
      inFlight,
    );
    if (!started) return;
    setArtifactAskSending(ask);
    void started
      .catch((error: unknown) => {
        restoreFailedRun(
          [{ attachments: [], commandIds: [], id: newId(), text: ask }],
          error,
        );
      })
      .finally(() => setArtifactAskSending(null));
  };
  // The same press from the canvas in the side panel ("Make this an artifact"), while one is offered.
  useArtifactAsks(channelId, disabled || readOnly ? null : pressMakeArtifact);

  /**
   * The turn ended. Whatever was waiting for it goes now, as one message.
   *
   * KEYED ON THE TURN BEING OVER AND NOT ON HOW IT ENDED, which is what makes Stop useful rather
   * than final: a person who parks a correction and then presses Stop has said "not that, this",
   * and this is the line that hears the second half of it. A finished run, a failed one and a
   * stopped one all arrive here the same way, so there is no stop path to forget.
   *
   * The one edge it watches is `inFlight` falling, and it does not watch the queue. Nothing can be
   * parked while the conversation is idle: the composer only parks when it believes a turn is in
   * flight, and it believes that from the same value this effect reads. A queue that grew here
   * without a turn to wait for would be a queue that never drains, so if that ever becomes possible
   * this dependency list is where it will show up.
   *
   * IT REFUSES WHILE THE CONVERSATION IS DISABLED, which is the one thing "however it ended" must
   * not be read to cover. A coworker deleted mid-turn takes the channel with it: the composer stops
   * accepting messages and the notice under it says the conversation can no longer reply, and a
   * queue that drained anyway would post one more user turn into a channel the screen has already
   * said is finished. The cost is that anything parked when that happens stays on screen unrun,
   * under a notice that explains why, which is the honest half of the trade.
   *
   * AND IT REFUSES ONCE A DRAIN HAS FAILED, until a turn starts. See `heldBack`. A drain the Bot
   * was only too busy for is no failure: it goes again on `busyRetry`.
   */
  // biome-ignore lint/correctness/useExhaustiveDependencies: `busyRetry` is the trigger to try a drain the Bot was too busy for again.
  useEffect(() => {
    if (inFlight) {
      /*
       * A TURN STARTING IS WHAT LETS A HELD-BACK QUEUE GO AGAIN, and it is the only thing that
       * does. Every way a turn starts is somebody asking for one — a send, a parked message joined
       * to it, a button inside a rendered card — so the retry is always something a person did,
       * never this effect trying again on its own.
       */
      heldBack.current = false;
      return;
    }
    if (
      visit.aborted ||
      disabled ||
      heldBack.current ||
      askingFree.current ||
      queuedIn(key).length === 0 ||
      Date.now() < tryNotBefore.current
    ) {
      return;
    }
    // Reload can end the stream before it replaces this page. Leave the queue for the next
    // page rather than starting a send here that it would have to recover as unsent.
    if (pageLeaving()) {
      // The person can cancel navigation, or this page can come back from the browser cache.
      tryAgainSoon();
      return;
    }
    /*
     * ASKED BEFORE IT GOES, AND WHILE IT IS ASKED THE QUEUE STAYS ON SCREEN. A drain the server
     * then refused would take the messages out of the queue, draw them as sent for as long as the
     * refusal took, and put them back. Asked first, they stay where they are, with Remove, until the
     * conversation is free.
     */
    const free = freeToSendRef.current?.() ?? true;
    if (free === false) {
      tryAgainSoon();
      return;
    }
    if (free !== true) {
      askingFree.current = true;
      void free
        .catch(() => true)
        .then((answer) => {
          askingFree.current = false;
          if (answer) {
            // Asked and free: the next look goes without asking (`freeToSend` answers `true`).
            if (nowIdle.current) setBusyRetry((tick) => tick + 1);
          } else tryAgainSoon();
        });
      return;
    }
    /*
     * WHAT WAS HANDED TO THE BOT IS TAKEN BACK BEFORE THE QUEUE GOES: a message a step of the turn
     * read is in the conversation already and leaves the queue, and one the turn ended without
     * reading goes with the rest, as everything queued did before.
     */
    if (queuedIn(key).some((message) => message.handed)) {
      if (takingBack.current) return;
      takingBack.current = true;
      void takeBackHanded(key, channelId, queueKey !== undefined).finally(
        () => {
          takingBack.current = false;
          if (nowIdle.current) setBusyRetry((tick) => tick + 1);
        },
      );
      return;
    }
    const next = apply({ type: "settle" });
    if (!next.run) {
      return;
    }
    const carried = next.restoreIfRunFails;
    void startRef.current(next.run).catch((error: unknown) => {
      /*
       * Swallowed on purpose, and only here. A failed send from the composer throws so the composer
       * can put the words back in the box; the box for these is the queue they came out of, and the
       * screen already reports the failed turn through its own notice.
       *
       * IT USED TO DELETE THE STAGED ROWS INSTEAD, AND THAT WAS DATA LOSS. The reasoning was that
       * the queue had emptied to build this draft and nothing retried it, so the rows behind
       * `run.attachments` were referenced by nothing and might as well be given back rather than
       * waiting for the sweep. The second half of that sentence was never true: `channel-chat.tsx`
       * adds the user message to the transcript BEFORE the run and leaves it there when the run
       * fails, so the files were referenced by a message the person is looking at. Releasing them
       * emptied the tiles under a message that stayed on screen, with nothing said and no way back.
       *
       * SO THE MESSAGES GO BACK IN THE QUEUE, WHOLE. Their words, their `/` chips and the rows the
       * run actually carried return as parked entries — visible in the transcript, carried by the
       * next turn, and released only if somebody takes one back by hand. Deleting on an explicit
       * removal is the one gesture that has ever justified it; a run that failed is not that.
       *
       * `restoreIfRunFails` RATHER THAN THE QUEUE THIS DRAINED, WHICH FOR A DRAIN IS NEARLY THE
       * SAME LIST AND IS NOT THE SAME CLAIM. The cap may have bumped attachments off the joined
       * draft on the way out, and `apply` released those as the run was built; restoring the
       * original entries would re-queue messages pointing at rows that are gone. Spelling it as the
       * queue's own answer is also what lets `submit` — where the two are further apart still — use
       * the identical line.
       *
       * NOT INSIDE `start`, AND THAT IS LOAD-BEARING. `start` is also called from `submit`, where
       * the promise goes back to the composer and the composer restores its own draft. Restoring
       * everything a run carries from inside `start` would queue a second copy of the words that
       * are back in the box, so the decision belongs to the call sites — this one, and the join in
       * `submit`, which answers the same question from the same list.
       */
      restoreFailedRun(carried, error);
    });
  }, [
    apply,
    channelId,
    disabled,
    inFlight,
    key,
    queueKey,
    restoreFailedRun,
    tryAgainSoon,
    visit,
    busyRetry,
  ]);

  const dropArea = useRef<HTMLDivElement>(null);
  // Whether it opens where the Bot's newest answer starts (`opening-place.ts`).
  const openedUnread = useOpenedUnread(channelId);
  const unreadOnOpen = useCallback(() => openedUnread().unseen, [openedUnread]);
  // Where the person left off, which several unread answers open after (`firstUnreadAfter`).
  const readThroughOnOpen = useCallback(
    () => openedUnread().readThrough,
    [openedUnread],
  );
  // What the conversation is marked read through: the newest message on screen.
  const onReadThrough = useCallback(
    (messageId: string) => {
      if (channelId !== undefined) readThrough(channelId, messageId);
    },
    [channelId],
  );

  // Offer once the person has sent a message. A question, custom header or replacement
  // for the composer still takes priority. The new frame owns the space for the offer.
  const strip = useContext(BannerStrip);
  const offerNotifications =
    inPlaceOfComposer == null &&
    composerHeader == null &&
    !attached &&
    !answerPrompt &&
    messages.some((message) => message.role === "user");

  return (
    // The whole conversation takes a dropped file, as the box does (`dropArea`).
    <div
      className="flex flex-col flex-1 min-h-0"
      data-slot="conversation"
      // The conversation's Bot's colour, for everything in it that takes one (`finishAttributes`).
      {...(finish ? { "data-finish": finish } : {})}
      ref={dropArea}
    >
      {/* Under the new design's glass the transcript runs on under the box (message-box.css). */}
      <div className="flex flex-1 min-h-0" data-slot="conversation-transcript">
        {/*
         * The commands and their names as one string, rather than the option objects.
         *
         * The transcript needs them only to tell a real skill chip from a message that happens to
         * begin with a slash, and to name it; its message rows are memoised on primitives — handing them an
         * array would give every message a new prop identity on each refetch and re-render the whole
         * conversation to change nothing.
         */}
        <SendAsPersonContext.Provider value={sendAsPerson}>
          <JobStoppedByYou.Provider value={jobStoppedByYou === true}>
            <JobHeldSteps.Provider value={jobHeld ?? NOT_HELD}>
              {/* Once the job ended, no step of it asks the person at the browser (`JobEndedHere`). */}
              <JobEndedHere.Provider value={jobEnded?.end ?? null}>
                <BotMentionable>
                  <ChatTranscript
                    mainChat={mainChat}
                    {...(hiddenMessages ? { hiddenMessages } : {})}
                    {...(divider ? { divider } : {})}
                    {...(onFollowing ? { onFollowing } : {})}
                    {...(transcriptLabel ? { label: transcriptLabel } : {})}
                    threadId={threadId}
                    {...(channelId ? { conversationId: channelId } : {})}
                    busy={busy}
                    commandLabels={skillLabels(commands ?? [])}
                    {...(firstView
                      ? { intro: firstView }
                      : orbs && intro
                        ? { intro }
                        : {})}
                    messages={drawn}
                    onRemoveQueued={removeQueued}
                    onSendQueuedNow={disabled ? undefined : sendQueuedNow}
                    queued={queued}
                    restoring={restoring}
                    unreadOnOpen={unreadOnOpen}
                    readThroughOnOpen={readThroughOnOpen}
                    onReadThrough={onReadThrough}
                    readOnly={readOnly}
                    kept={kept}
                    {...(carriedCalls ? { carriedCalls } : {})}
                    {...(jobCarriesOn ? { carriesOn: true } : {})}
                    older={older}
                    {...(newer ? { newer } : {})}
                    {...(stopped ? { stopped } : {})}
                    {...(refusals ? { refusals } : {})}
                    {...((stopped || refusals) && stoppedNotice
                      ? { stoppedNotice }
                      : {})}
                    {...(stopped && pressCarryOn && !disabled
                      ? { onCarryOn: pressCarryOn }
                      : {})}
                    {...(stopped && onSendUnsent && !disabled && !readOnly
                      ? { onSendUnsent }
                      : {})}
                    {...(stopped && stoppedWay && !disabled && !readOnly
                      ? { stoppedWay }
                      : {})}
                    {...(pressContinueStopped && !disabled && !readOnly
                      ? { onContinueStopped: pressContinueStopped }
                      : {})}
                    {...(disabled ? {} : { onMakeArtifact: pressMakeArtifact })}
                    {...(stopped && stoppedDismissed
                      ? { stoppedDismissed }
                      : {})}
                    {...(stopped && onDismissStopped
                      ? { onDismissStopped }
                      : {})}
                    {...(stopped && onStopResume && !readOnly
                      ? { onStopResume }
                      : {})}
                    working={working}
                    {...transcriptClosing(jobEnded, busy)}
                    reconnecting={reconnecting}
                    {...(modelFallbacks ? { modelFallbacks } : {})}
                    {...(partsNotLoaded ? { partsNotLoaded } : {})}
                  />
                </BotMentionable>
              </JobEndedHere.Provider>
            </JobHeldSteps.Provider>
          </JobStoppedByYou.Provider>
        </SendAsPersonContext.Provider>
      </div>
      {/* The composer's column, shared with a group conversation; see `ComposerColumn`. */}
      {strip && offerNotifications
        ? createPortal(<NotifyPrompt banner />, strip)
        : null}
      <ComposerColumn dock={dock}>
        {notice}
        {/*
         * The ask to star OpenBot on GitHub, when the server says it is due (`StarPrompt`), and never
         * beside the notifications offer: one card above the composer at a time, and the offer that
         * is useful to this person goes first.
         *
         * Never right after an error: not while the last turn here ended without an answer
         * (`stopped`, where a failed run is said). Not read off `notice`: a conversation passes one
         * every time, mostly empty, so its presence says nothing. It also waits while OpenBot Desktop has not yet
         * said whether notifications are on (`checking`), or the card could draw, be counted as
         * shown, and vanish when the answer is "not asked yet". And never in a conversation that
         * cannot take a message yet or at all: the brief placeholder (`/start`), or one whose Bot was
         * deleted.
         */}
        {attached ||
        answerPrompt ||
        dock ||
        disabled ||
        starting ||
        stopped ||
        // A turn refused here is said under its message, and counts as an error the same way.
        (refusals?.size ?? 0) > 0 ||
        notificationPermission === "checking" ||
        (notificationPermission === "default" &&
          !notifyPromptAnswered()) ? null : (
          <StarPrompt />
        )}
        {/* Give the waiting question the space above the composer until it is answered or dismissed. */}
        {attached ? (
          <Card className="mb-2 rounded-xl" data-slot="composer-drawer">
            {attached}
          </Card>
        ) : answerPrompt || dock || firstView ? null : (
          starterSuggestions
        )}
        {/*
         * The design's order: the dock, then the box, whose own top line says what Send will do. The
         * dock is drawn on the box's glass, by its stack (`ComposerColumn`'s `dock`).
         */}
        {aboveComposer}
        {inPlaceOfComposer ?? (
          <Composer
            answerPrompt={answerPrompt}
            header={
              composerHeader ??
              (strip === undefined && offerNotifications ? (
                <NotifyPrompt />
              ) : undefined)
            }
            // A reply to a request keeps a draft of its own: the box opens again on it, and back.
            key={`${composerOpening ?? 0}:${draftKey && isReplyDraftKey(draftKey) ? draftKey : ""}`}
            modelPicker={modelPicker}
            {...(composerMenuRows ? { menuRows: composerMenuRows } : {})}
            {...(mention ? { mentionButton: true, mentionLabel: mention } : {})}
            {...(onTaggedChange ? { onTaggedChange } : {})}
            {...(composerPrompt ?? {})}
            {...(draftKey ? { draftKey } : {})}
            agents={agents}
            autoFocus={autoFocus}
            // Typing anywhere in the conversation writes here, as ChatGPT's does.
            takesPageTyping
            {...(channelId ? { channelId } : {})}
            {...(sendAgainKey ? { sendAgainKey } : {})}
            holdsFilesUntilSent={holdsFilesUntilSent}
            // No channel yet: this box's Send makes the conversation (`/channel/new`).
            startsConversation={channelId === undefined}
            dropArea={dropArea}
            severalAgents={severalAgents}
            {...(attachmentLimits ? { attachmentLimits } : {})}
            {...(commands ? { commands } : {})}
            className="relative w-full mt-auto"
            compact
            glass="conversation"
            voiceCall={voiceCall}
            disabled={disabled}
            {...(onSendHeld ? { onSendHeld } : {})}
            {...(holdsForRequest ? { holdsForRequest: composerHolds } : {})}
            hint={composerHint ?? null}
            {...(onAddressedChange ? { onAddressedChange } : {})}
            droppedAttachments={droppedAttachments}
            onQueue={
              queueWhileBusy
                ? (draft) => {
                    submit(draft, true);
                  }
                : undefined
            }
            onStop={onStop}
            onSubmit={(draft) => submit(draft, false)}
            /*
             * `inFlight` rather than the `pending` this was given. A drained turn is started from the
             * effect above rather than from the composer, so the composer's own send tracking knows
             * nothing about it — told only `pending`, it would believe the conversation was idle for
             * as long as the drained run took to start, and the next thing typed would open a third
             * turn instead of joining the queue.
             */
            pending={inFlight}
            /*
             * THE HALF OF THE PER-MESSAGE CAP THE COMPOSER CANNOT SEE.
             *
             * The composer counts what is on its own strip, and parking a message empties it. The
             * server counts every row this person has staged in that composer's `uploadGroup` that
             * has not been sent, and parking a message changes nothing about those: `attachedAt` is
             * written when the message really goes. So without this the two disagree by exactly the
             * size of the queue, and a ninth pick behind eight parked files is accepted here and
             * refused on arrival — a 409 the person was given no chance to avoid, phrased as a count
             * against a strip they can see is empty.
             *
             * READ OFF THE QUEUE ON EVERY RENDER RATHER THAN ACCUMULATED, which is what makes it fall
             * as well as rise. A running total would be right until somebody took a parked message
             * back, and then it would hold slots that nothing occupies — the same refusal, now issued
             * by their own client with no round trip to blame it on.
             *
             * `queued` and not `queuedIn`: this is a render, so the snapshot is the value React is
             * drawing from, and the store read exists for the callbacks that cannot wait a render.
             */
            queuedAttachmentCount={queued.reduce(
              (total, message) => total + message.attachments.length,
              0,
            )}
            /*
             * The caller's answer, not `inFlight`. `running` is true from the instant `start` is
             * entered, which is before `onSubmit` has done anything at all, so a Stop drawn from
             * `inFlight` appears while there is still nothing to stop — the press is swallowed and the
             * message goes anyway.
             */
            stoppable={stoppable ?? pending}
            waitsOnPerson={waitsOnPerson}
          />
        )}
      </ComposerColumn>
    </div>
  );
}

/**
 * A PRESS THAT SPEAKS FOR THE PERSON (a button a Bot drew) WHILE THE BOT STILL HAS THE TURN WAITS AS
 * QUEUED, exactly as a message typed then does: drawn as Queued, with Send now and Remove, and sent
 * once the turn is over. Claude Code queues what is sent while it works ("Queue messages while Claude
 * works", code.claude.com/docs/en/interactive-mode), and ChatGPT's Work and Codex queue while a run
 * goes. It used to go in the box with "Your message wasn't sent", which was false: nothing failed.
 * Pressed again while the same words wait, it changes nothing. `key` is the conversation's queue
 * (`conversationQueueKey`), kept where a reload finds it, as a typed message's is.
 */
export function queueBehindTurn(key: string, text: string): void {
  // Its kept copy, if a run had carried it, is let go by the caller (`queueTookBack`).
  if (queuedIn(key).some((message) => message.text === text)) return;
  applyToQueue(
    key,
    {
      type: "submit",
      id: newId(),
      draft: {
        agentId: null,
        attachments: [],
        commandIds: [],
        isEmpty: false,
        text,
      },
      busy: true,
    },
    true,
  );
}

/**
 * A SEND THAT FAILED IS IN THE QUEUE AGAIN, which keeps it from here on: the copy its send kept
 * (`keepUnsent`) goes, in the same step, and only if a reload would find the queue (`queueSaved`).
 * Left on its way as well, the next page would put the words in the box and send them from the queue
 * too. `live`: the half of the run that was typed in the box and goes back there: the copy is that
 * half's until the box has saved it.
 */
export function queueTookBack(
  key: string,
  channelId: string | undefined,
  error: unknown,
  live?: ComposerDraft,
): void {
  const sentAs = sentUnderOf(error);
  if (!sentAs || !channelId || !queueSaved(key)) return;
  if (live) keepUnsentOnly(channelId, sentAs, live.text, live.attachments);
  else queueKeepsUnsent(channelId, sentAs);
}

/** How long after a message the Bot read goes unseen the conversation is read again for it, at most. */
const READ_AGAIN_AFTER_MS = 1_500;

/**
 * The conversation's messages with every message the Bot read out of the queue that they don't hold
 * yet, as the person's message under its id in the conversation (`mid-turn-<id>`), drawn after the
 * message it was read after (`ReadByTheBot.after`). Not drawn where that message isn't on screen: the
 * page that holds it has it. Matched by id alone: the same words already on screen are another
 * message. The same array when there is nothing to add.
 */
function withReadByTheBot(
  messages: readonly Message[],
  read: readonly ReadByTheBot[],
): readonly Message[] {
  if (read.length === 0) return messages;
  const held = new Set(messages.map((message) => message.id));
  const missing = read.filter(
    (one) =>
      !held.has(midTurnMessageId(one.message.id)) &&
      (one.after === undefined || one.after === null || held.has(one.after)),
  );
  if (missing.length === 0) return messages;
  const drawnAs = (one: ReadByTheBot): Message => ({
    id: midTurnMessageId(one.message.id),
    role: "user",
    content: one.message.text,
  });
  const atStart = missing.filter((one) => one.after === null).map(drawnAs);
  const atEnd = missing.filter((one) => one.after === undefined).map(drawnAs);
  return [
    ...atStart,
    ...messages.flatMap((message) => [
      message,
      ...missing.filter((one) => one.after === message.id).map(drawnAs),
    ]),
    ...atEnd,
  ];
}

/**
 * A HELD MESSAGE'S WORDS GO BACK IN THE BOX, NOT THE QUEUE (`holdsForRequest`): the queue would send
 * them with the next turn, after the request is decided, and the box is where the person says what
 * goes. Ahead of anything typed since, its files with it, and the box opened again to show them.
 * False without a conversation to keep them for: the caller queues them again instead.
 */
function heldBackInBox(
  channelId: string | undefined,
  messages: readonly QueuedMessage[],
  /** The id they went under, when a send had carried them. */
  sentAs?: string,
): boolean {
  if (channelId === undefined) return false;
  const text = messages
    .map((message) => message.text)
    .filter((words) => words.trim().length > 0)
    .join("\n");
  const attachments = messages.flatMap((message) => message.attachments);
  // Held words carry no files (the rule holds only words that agree): the box on screen takes them.
  if (attachments.length === 0 && putHeldWordsInBox(channelId, text, sentAs))
    return true;
  // No box open here (the person went to another conversation): kept for it, read as it opens.
  if (text.trim() || attachments.length > 0)
    putInBox(channelId, text, attachments, sentAs);
  reopenBox(channelId);
  return true;
}

/**
 * One change to a conversation's queue: the store written, and whatever it let go of released.
 * `keep` writes the queue where a reload finds it (`queue-store.ts`).
 */
function applyToQueue(
  key: string,
  action: QueueAction,
  keep: boolean,
): QueueTransition {
  // What a step of the Bot's read leaves the queue for the conversation, drawn as sent until the
  // conversation's messages hold it (`keepReadByTheBot`): never gone from the screen in between.
  if (action.type === "read")
    keepReadByTheBot(
      key,
      queuedIn(key).filter((message) => action.ids.has(message.id)),
    );
  const next = reduceQueue(queuedIn(key), action);
  setQueuedIn(key, next.queue, { keep });
  for (const attachment of next.droppedAttachments) {
    releaseStagedAttachment(attachment);
  }
  return next;
}

/**
 * Take back every queued message handed to the Bot (`lib/channels/mid-turn.ts`): one a step read
 * leaves the queue, being in the conversation already; one no step read is an ordinary queued
 * message again, and goes with the next turn. Never rejects: a take-back the server could not answer
 * reads as unread, so the message goes rather than being lost.
 */
async function takeBackHanded(
  key: string,
  conversationId: string | undefined,
  keep: boolean,
): Promise<void> {
  const handed = queuedIn(key).filter((message) => message.handed);
  if (handed.length === 0) return;
  const visit = personalSignal();
  const answers = await Promise.all(
    handed.map(async (message) => ({
      answer: await takeBack(conversationId, message.id),
      id: message.id,
    })),
  );
  if (visit.aborted) return;
  const read = new Set(
    answers.filter(({ answer }) => answer === "read").map(({ id }) => id),
  );
  const returned = new Set(
    answers.filter(({ answer }) => answer !== "read").map(({ id }) => id),
  );
  applyToQueue(key, { ids: read, type: "read" }, keep);
  applyToQueue(key, { ids: returned, type: "returned" }, keep);
}

/** How many times a send away from the conversation goes again while the Bot is still busy. */
const AWAY_TRIES = 6;

/** The send waiting for a turn to end while its conversation is not on screen, by queue. */
const awayDrains = new Map<string, () => void>();

/** The conversation is on screen again: it sends its own queue from here on. */
function cancelSendWhenTurnEndsAway(key: string): void {
  awayDrains.get(key)?.();
}

/**
 * SEND WHAT IS QUEUED WHEN THE TURN ENDS, WITH THE CONVERSATION CLOSED.
 *
 * The turn goes on in this tab after its view closes (`turns-finished-away.ts`), and says so when it
 * ends. Then what is queued goes as the one follow-up turn, as it would have with the conversation
 * open, through the closed view's own send: that turn is counted as going on away from its view
 * too, so the conversation opened meanwhile says the Bot is working and streams it in. A send the
 * Bot is still too busy for goes again shortly, a few times; any other failure puts the messages
 * back, queued, for the conversation to send when it is opened again. Not while a view of the
 * conversation is on screen: that one sends.
 *
 * A turn that is not this tab's (the server carrying it on after an approval) tells nothing here
 * when it ends, so what waits on it goes when the conversation is opened again.
 */
function sendQueuedWhenTurnEndsAway({
  channelId,
  idle,
  key,
  send,
}: {
  channelId: string;
  /** No turn was going as the view closed: try at once rather than wait for one to end. */
  idle: boolean;
  key: string;
  send: (draft: ComposerDraft) => Promise<void>;
}): void {
  cancelSendWhenTurnEndsAway(key);
  const visit = personalSignal();
  let tries = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sending = false;
  const stop = () => {
    off();
    visit.removeEventListener("abort", stop);
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    if (awayDrains.get(key) === stop) awayDrains.delete(key);
  };
  const again = () => {
    const wait = stillWorkingWaitMs(tries);
    tries += 1;
    timer = setTimeout(drain, wait);
  };
  const drain = () => {
    timer = undefined;
    if (sending) return;
    if (visit.aborted || queueShown(key) || queuedIn(key).length === 0) {
      stop();
      return;
    }
    // Another of its turns is still going: its end comes here too.
    if (turnsGoingAway(channelId) > 0) return;
    // The same queue can drain in the background. A departing page keeps it in this tab.
    // Wait for a return without spending a retry for a busy Bot.
    if (pageLeaving()) {
      timer = setTimeout(drain, stillWorkingWaitMs(tries));
      return;
    }
    // What was handed to the Bot is taken back first, as the open view does.
    if (queuedIn(key).some((message) => message.handed)) {
      sending = true;
      void takeBackHanded(key, channelId, true).finally(() => {
        sending = false;
        drain();
      });
      return;
    }
    const next = applyToQueue(key, { type: "settle" }, true);
    if (!next.run) {
      stop();
      return;
    }
    const carried = next.restoreIfRunFails;
    sending = true;
    void send(next.run).then(
      () => {
        sending = false;
        stop();
      },
      (error: unknown) => {
        sending = false;
        if (visit.aborted) return;
        // Held for a request: back in the box, never the queue (`restoreFailedRun`).
        if (
          error instanceof HeldForRequestError &&
          heldBackInBox(channelId, carried, sentUnderOf(error))
        ) {
          stop();
          return;
        }
        applyToQueue(key, { messages: carried, type: "restore" }, true);
        queueTookBack(key, channelId, error);
        if (
          error instanceof StillWorkingError &&
          tries < AWAY_TRIES &&
          awayDrains.get(key) === stop
        ) {
          again();
          return;
        }
        stop();
      },
    );
  };
  const off = onTurnFinishedAway(channelId, drain);
  visit.addEventListener("abort", stop, { once: true });
  awayDrains.set(key, stop);
  if (idle) again();
}

/**
 * GIVE BACK THE STAGED ROW BEHIND AN ATTACHMENT THE QUEUE HAS LET GO OF.
 *
 * The composer hands its staged attachments to the queue as a message is parked and clears its own
 * strip in the same breath, so a parked entry holds the only reference anything has to those rows.
 * When `reduceQueue` reports one in `droppedAttachments` — a message taken back before it ran, or
 * the excess the cap re-check bumped off a drained turn — this is the last chance to release it.
 *
 * WHAT NOT DOING THIS COSTS. The row stays with `attachedAt IS NULL` until `cull-staged-
 * attachments.ts` sweeps it a day later. Until then the upload handler counts it against this
 * person's per-channel limit and refuses their ninth pick by naming files that are on nobody's
 * screen, with no way back to them. For the cap case that is the exact 409 the on-screen notice
 * exists to pre-empt, so leaving the row behind shipped the warning together with its cause.
 *
 * ONLY A ROW THAT EXISTS. `metadata.attachmentId` is written by `attachmentsConfigFor` from the
 * upload response, so an attachment that never finished uploading carries none and there is
 * nothing to delete — the same test `composer.tsx` applies before its own DELETE.
 *
 * BEST-EFFORT, AND DELIBERATELY UNINSPECTED, for the reason `composer.tsx` records against the
 * same request: the person did not ask for this, so neither of the two answers it can fail with —
 * 404 for a non-uploader, 409 for an attachment already sent — is anything they could act on.
 *
 * THE SECOND CALLER OF THIS ENDPOINT, and deliberately not shared with the first. `composer.tsx`
 * owns the identical two lines for its own strip; a common helper is the right end state and is a
 * change to a file this one does not own, so the duplication is written down here rather than
 * reached across for.
 */
function releaseStagedAttachment(attachment: Attachment): void {
  const metadata = attachment.metadata as
    | { attachmentId?: unknown }
    | undefined;
  if (typeof metadata?.attachmentId !== "string") {
    return;
  }
  void deleteAttachment(organizationId(), metadata.attachmentId, {
    "Idempotency-Key": idempotencyKey(),
  }).catch(() => undefined);
}
