import {
  type Attachment,
  type AttachmentsConfig,
  useAttachments,
} from "@copilotkit/react-core/v2";
import { PromptArea, type PromptAreaHandle } from "prompt-area";
import {
  chip,
  isSegmentsEmpty,
  mergeAdjacentTextSegments,
  type Segment,
  segmentsToPlainText,
  text,
} from "prompt-area/helpers";
import {
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { attachmentModality } from "@/components/channels/chat-messages";
import {
  listenForFailedSend,
  listenForHeldWords,
  putBackFailedSend,
  wordsAhead,
} from "@/components/channels/composer/put-back";
import type { ComposerCall } from "@/components/channels/voice-call-slot";
import {
  IconArrowUp,
  IconAt,
  IconLoader2,
  IconPlayerStopFilled,
} from "@/components/icons";
import { IconWaveform } from "@/components/icons/waveform";
import { ReadOnlyNotice } from "@/components/licence/read-only";
import { SCOPE_TYPE } from "@/components/main-chat/type";
import {
  MessageBoxPlus,
  MessageBoxStack,
  useFittingPlaceholder,
  useFullDraft,
} from "@/components/message-box/message-box";
import { useFilesOnBox } from "@/components/organizations/switch-guard";
import { TrialNote } from "@/components/plan/trial-note";
import { useSkipTarget } from "@/components/redesign-shell/skip-links";
import { useTouchTyping } from "@/hooks/use-touch-typing";
import {
  attachmentAddress,
  claimedTypeOfName,
  classifyAttachment,
  DEFAULT_ATTACHMENT_LIMITS,
  LARGEST_PICTURE_DRAWN_INLINE,
  largestAttachmentBytes,
  MAX_ATTACHMENTS_PER_MESSAGE,
  mayBeTruncatedForModel,
  mediaTypeOf,
  shouldClaimPaste,
} from "@/lib/channels/attachments";
import { MESSAGE_PROMPT } from "@/lib/channels/message-box-words";
import { cancelUpload, wasCancelled } from "@/lib/channels/upload-progress";
import { attachmentLimitsNow } from "@/lib/deployment/attachment-limits-now";
import type { ComposerAttachmentLimits } from "@/lib/deployment/queries";
import { useRedesign } from "@/lib/deployment/queries";
import {
  type MentionedBot,
  useTypeToFocus,
  writeAtCaret,
} from "@/lib/hotkeys/type-to-focus";
import { useReadOnly } from "@/lib/licence/read-only";
import { newId } from "@/lib/new-id";
import { stopIfNeedsCard } from "@/lib/plan/queries";
import { SEND_SPOT, useSwapPress } from "@/lib/swap-press";
import { cn } from "@/lib/utils";
import { onAppleMobile } from "@/lib/web-push/browser";
import { Button } from "../../ui/button";
import { PopupBoundary } from "../../ui/popup-boundary";
import { AttachmentStrip } from "./attachment-strip";
import {
  attachmentsConfigFor,
  discardStagedAttachment,
  filePickerAccept,
  heldAttachmentsConfig,
  heldFileOf,
  heldReadsAsText,
  previewUrlOf,
  putBackStoredFiles,
  refusedHeldAttachments,
  stagedRowId,
} from "./attachments";
import {
  DictationButton,
  DictationPanel,
  DictationSurface,
  LiveDictationNotice,
} from "./dictation-controls";
import {
  type DictationPoint,
  dictationPointIn,
  insertDictation,
} from "./dictation-draft";
import {
  AGENT_TRIGGER,
  applyCommandChips,
  type CommandOption,
  type ComposerDraft,
  canSendDraft,
  enforceSingleAgent,
  taggedBotIds,
  toDraft,
  wordsToSegments,
} from "./draft";
import { DraftMentions } from "./draft-mentions";
import { CONTROLS_ROW, MESSAGE_BOX_FRAME } from "./frame";
import {
  handBackUnsent,
  leaveUnsent,
  type PutBack,
  recordPutBack,
  sendsInstead,
  sentUnderOf,
} from "./kept-first-message";
import { keepLinesAsTyped } from "./line-breaks";
import { type ComposerMenuRow, MessageOptions } from "./message-options";
import { setOutgoingIn } from "./outgoing";
import {
  attachesPaste,
  isPastedText,
  keepPastedText,
  pastedTextFile,
  pastesOn,
  readPastedText,
} from "./pasted-text";
import { screenPickedFiles, unshowablePictureOf } from "./picked-files";
import { usePlaceholderFiles } from "./placeholder-files";
import { type RejectedFile, RejectedFiles } from "./rejected-files";
import {
  followUpDraftKey,
  forgetSavedDraft,
  loadHeldFiles,
  readSavedDraft,
  type SavedStagedFile,
  savedDraftKey,
  saveHeldFiles,
  stillHeld,
  takeHandedDrafts,
  toSavedStagedFile,
  wasHandedOn,
  writeSavedDraft,
} from "./saved-draft";
import { listenForSendAgain, takeSendOnOpen } from "./send-on-open";
import { type AgentOption, buildTriggers } from "./triggers";
import { useUnansweredPress } from "./unanswered-press";
import { useDictation } from "./use-dictation";

/**
 * When a box that had the caret went, for the box that takes its place to take the caret too. A
 * screen whose box opens later than this (a slow conversation) leaves the caret where it is.
 */
let caretHandedAt: number | undefined;
const CARET_HANDED_FOR_MS = 10_000;

function handCaretOn() {
  caretHandedAt = Date.now();
}

/** For a test: no box had the caret, as in a page just opened. */
export function forgetHandedCaret() {
  caretHandedAt = undefined;
}

/** Whether a box that had the caret went just now; asked once, by the next box to open. */
function takeHandedCaret(): boolean {
  const at = caretHandedAt;
  caretHandedAt = undefined;
  return at !== undefined && Date.now() - at < CARET_HANDED_FOR_MS;
}

/** One shared empty list for a box with no commands. */
const NO_COMMANDS: readonly CommandOption[] = [];
const NO_MENU_ROWS: readonly ComposerMenuRow[] = [];

/** Send was pressed while live dictation listened, it heard nothing, and the box had nothing else. */
const NOTHING_HEARD = "No words were heard, so nothing was sent. Try again.";

/** What an empty box says in today's design, where a screen asks nothing else of it. */
const OLD_DESIGN_PLACEHOLDER = "Ask anything";

/**
 * The SDK's upload failure, derived rather than imported for the reason `attachments.ts` records
 * against the same derivation: `@copilotkit/shared` declares `AttachmentUploadError` and is not a
 * dependency of `app/`, so the only public spelling of this shape is the config it is passed to.
 */
type UploadFailure = Parameters<
  NonNullable<AttachmentsConfig["onUploadFailed"]>
>[0];

/**
 * WHY A STAGED ATTACHMENT LEFT THE COMPOSER WITHOUT BEING SENT.
 *
 * Two different things push files down this channel and they want different words. The composer
 * used to build ONE sentence for both — "dropped when queued messages were merged into one: a
 * message can carry at most 8" — which was true of the first and false of the second: nothing is
 * merged when somebody removes a parked message, and no cap is hit. Telling them about a limit they
 * never reached is worse than saying nothing, because it sends them looking for a limit to work
 * around.
 *
 * `reduceQueue` reports the same `Attachment[]` either way, so the cause cannot be recovered from
 * the files. It is read off the queue ACTION instead, by `conversation-view.tsx`, which is the one
 * place that has both halves in hand.
 */

export type DroppedAttachmentCause =
  /** Several parked messages became one turn, and the joined message overran the per-message cap. */
  | "merged-over-cap"
  /** A parked message was taken back out of the queue, and it was carrying these. */
  | "queued-message-removed";

export type DroppedAttachments = {
  cause: DroppedAttachmentCause;
  attachments: readonly Attachment[];
};

/**
 * WHAT A STAGED ATTACHMENT ACTUALLY IS, rather than what the browser called it when it was picked
 * up. See the `images` memo for the whole account, and `attachmentModality` in `chat-messages.ts`
 * for the rule itself — the send path and the parked tiles ask this same question the same way, and
 * a second copy of the rule here would be a second thing to get wrong.
 *
 * A one-line function rather than an inline expression because BOTH halves of the strip call it and
 * they are complements: `images` keeps what this calls an image and `files` keeps everything else,
 * so the two must never be able to drift into disagreeing about one attachment.
 */
function stagedModality(attachment: Attachment) {
  const { source } = attachment;
  // Only a `url` source has been past the server, which sniffed the bytes. A `data` source's
  // `mimeType` is `file.type`: the same claim, not a second opinion on it.
  const corroborated =
    source.type === "url" && source.mimeType ? source.mimeType : undefined;
  return attachmentModality(attachment.type, corroborated);
}

/**
 * Whether a staged attachment is drawn as a picture on the strip, from the file on this device or
 * from the server's address; everything else is a file's tile (`files`), the two halves asking this
 * one question so an attachment lands in exactly one.
 *
 * A PICTURE A SAVED DRAFT PUT BACK HAS NO COPY HERE TO BE DRAWN FROM (`restoringFile`), so it is
 * drawn from the server's address, which downloads the whole stored file for an 80px square. One
 * over `LARGEST_PICTURE_DRAWN_INLINE` is its file's tile instead, as in the conversation. Not while
 * it uploads (its skeleton, for a picture OpenBot shows), nor a picture this tab has (a preview, or
 * a held file).
 */
function drawnAsPicture(attachment: Attachment): boolean {
  if (stagedModality(attachment) !== "image") return false;
  // A held or uploading file has no server type yet, and the SDK calls anything the browser typed
  // `image/*` an image: a Photoshop file or a CAD drawing too, which pass the screen and are kept as
  // downloads. Only a picture OpenBot shows is drawn, as it will be once sent. An uploading file's
  // source is the SDK's placeholder, whose type is the browser's (`file.type`).
  const held = heldFileOf(attachment);
  if (held) return classifyAttachment(held.type) === "image";
  if (attachment.status === "uploading")
    return classifyAttachment(attachment.source.mimeType ?? "") === "image";
  if (previewUrlOf(attachment) !== undefined) return true;
  return (
    attachment.size === undefined ||
    attachment.size <= LARGEST_PICTURE_DRAWN_INLINE
  );
}

/** A staged attachment's type: the one the server sniffed when there is one, else the browser's. */
function stagedMimeType(attachment: Attachment): string {
  return attachment.source.mimeType ?? heldFileOf(attachment)?.type ?? "";
}

/**
 * Whether the model may read a staged attachment as text, for the "may be cut" hint: by the type the
 * server sniffed when there is one, else the browser's. A file OpenBot keeps as a download (a zip)
 * is never read, so "may be cut" would be false about it, and a document's words are extracted by
 * the server, which says where it cut them.
 *
 * Before the server has the file (a held one), a browser's type OpenBot doesn't read says nothing:
 * a `.csv` is `application/vnd.ms-excel` on Windows with Excel, a `.md` may have no type, a `.ts` is
 * `video/mp2t`. The name decides then, as the server claims the file by its name and reads a text
 * claim as text (`claimedTypeOfName`). A name that claims nothing (`.pdb`, `README`) leaves the
 * server to read the bytes, and the hint reads them as it will (`heldReadsAsText`); not read, it
 * says "may", which is never false.
 *
 * BYTES THAT AREN'T TEXT ANSWER FOR EVERY HELD FILE, whatever its name or type claims: the
 * server keeps a text claim only on text bytes, and keeps any other file as an unread download.
 */
function mayBeReadAsText(attachment: Attachment): boolean {
  const kind = classifyAttachment(stagedMimeType(attachment));
  if (attachment.source.mimeType) return kind === "text";
  if (heldReadsAsText(attachment) === false) return false;
  if (kind !== "file") return kind === "text";
  const name = heldFileOf(attachment)?.name ?? attachment.filename ?? "";
  const claimed = claimedTypeOfName(name);
  if (claimed) return classifyAttachment(claimed) === "text";
  return true;
}

const MAX_HEIGHT_PX = 220;
/**
 * Two lines: the compact composer's message box opens two lines tall and grows from there. 22.5px
 * lines at 15px; 24px lines at the 16px a touch screen gets (see `inputClassName`).
 */
const COMPACT_MIN_HEIGHT_PX = 45;
const COMPACT_TOUCH_MIN_HEIGHT_PX = 48;

/** What in the message box a press is for, rather than for the box: its controls, and the editor. */
const PRESSED_FOR_ITSELF =
  'a, button, input, textarea, select, label, summary, [contenteditable], [tabindex], [role="button"]';
/**
 * One 24px line: a one-line box opens at this height. Given to PromptArea itself, whose own
 * minimum (80px) is an inline style no class can beat.
 */
const ONE_LINE_HEIGHT_PX = 24;
const COMPACT_MAX_HEIGHT_PX = 160;

export type ComposerProps = {
  className?: string;
  /**
   * Classes for the editor itself rather than the frame. `className` styles the box — border,
   * background, width; the type inside it is PromptArea's, so changing it (a hero composer's
   * `text-lg`) goes through here, where tailwind-merge lets it beat the built-in `text-sm`.
   */
  editorClassName?: string;
  /** Every @ chip is kept and sent (a shared conversation), rather than only the newest one. */
  severalAgents?: boolean;
  compact?: boolean;
  voiceCall?: ComposerCall;
  /** A single question answered in this editor. Rendered inside the composer frame. */
  answerPrompt?: {
    content: ReactNode;
    acceptsDraft(draft: ComposerDraft): boolean;
  };
  /** Content attached to the top of the composer, such as the notifications offer. */
  header?: ReactNode;
  /**
   * Who the message goes to, drawn first in the controls' row: Home's pill in the new design
   * (`HomeRecipient`). Only on the glass; absent draws nothing.
   */
  recipient?: ReactNode;
  /**
   * The model picker, drawn beside the microphone. Built by the screen, which knows the Bot and the
   * conversation; the composer only gives it a place. Absent draws nothing.
   */
  modelPicker?: ReactNode;
  /**
   * Rows under "Attach a file" in the + menu, such as Hand back in a subthread the person took over.
   * With any, the + is "Message options" and opens a menu; without, it opens the file picker.
   */
  menuRows?: readonly ComposerMenuRow[];
  /**
   * "Mention someone": an @ button beside the +, and the same row in its menu, each writing `@` at
   * the caret so the mention menu opens on the people and Bots `agents` lists (a shared
   * conversation, as the design's message box draws it). Compact box only.
   */
  mentionButton?: boolean;
  /**
   * What the @ button is called where it is (`mentionLabel` in lib/channels/message-box-words.ts):
   * "Mention someone" in a group, the default; "Work with another Bot" in a main chat; "Mention a
   * Bot" elsewhere. With `mentionButton`, the list `@` opens is headed with the same words.
   */
  mentionLabel?: string;
  /**
   * Why this box takes no files, where the screen would otherwise offer them: said in the + menu in
   * place of Attach a file, and for each file dropped or pasted on it. Absent, a box with no files
   * says nothing in the menu and refuses a dropped file in its usual words.
   */
  noFilesReason?: string;
  /** Told every Bot tagged with `@` in the box, in the order tagged, as that changes. */
  onTaggedChange?: (agentIds: readonly string[]) => void;
  /** Agents that `@` can address. Empty means the mention menu reports an empty channel. */
  agents?: readonly AgentOption[];
  /**
   * The Bot this box sends to, for good: its `@` chip starts the words, as one typed with `@` would,
   * and is put back whenever something takes it out. Every message goes to it whatever an `@` in the
   * words says, and the chip itself is no part of the message. Home's box, opened by pressing a Bot in
   * the Bots panel.
   */
  lockedAgent?: AgentOption;
  /** What `/` offers: the skills of the Bot this box sends to. Empty offers nothing. */
  commands?: readonly CommandOption[];
  /**
   * Receives the whole draft rather than a string, so a mention or a command reaches the caller as
   * structured data instead of something it would have to re-parse out of the text.
   */
  onSubmit?: (draft: ComposerDraft) => void | Promise<void>;
  /**
   * Told which Bot the message in the box goes to whenever that changes: the locked Bot, the one
   * named with `@`, or null for nobody yet. For a screen that shows something about that Bot
   * before sending, such as the model its first message runs on.
   */
  onAddressedChange?: (agentId: string | null) => void;
  /**
   * The Bot the box's words speak to by name with no `@` ("Chief of Staff, plan my week"), or null,
   * for a box whose send picks that Bot (`pickBotFor`): `onAddressedChange` is told it too, so the
   * screen names and offers the models of the Bot the message will go to.
   */
  addressedByWords?: (text: string) => string | null;
  /**
   * Park this message until the turn in flight is over, instead of refusing the keystroke.
   *
   * Its presence is what lets a person type at a Bot that is already working. Without it the
   * composer goes on refusing mid-turn sends, which is still the right answer for a screen that has
   * nowhere to put a parked message — the compose screen creates the channel on send and then
   * navigates away, so anything parked there would be dropped on unmount, and a message that
   * silently disappears is worse than a send button that visibly will not go.
   *
   * Called instead of `onSubmit`, not as well as it, and it does not return a promise: parking is
   * a state change, and awaiting one would hold the composer's send lock for the length of somebody
   * else's turn and block the next correction.
   */
  onQueue?: (draft: ComposerDraft) => void;
  /** Stop the Bot mid-answer; while pending, the send button becomes a stop button. */
  onStop?: () => void;
  /**
   * The conversation cannot take another message at all, which is a property of the conversation
   * rather than of the moment: a channel whose coworker was deleted. This is the only thing that
   * stops a person typing.
   */
  disabled?: boolean;
  /**
   * The message can be written but has nowhere to go yet: a new conversation with nobody in To:.
   * Enter and Send call this instead of sending and leave the words in the box, so the caller can
   * say what is missing. Unlike `disabled`, it does not stop anybody writing.
   */
  onSendHeld?: () => void;
  /**
   * Asked of every message before it is sent or parked, busy or not: true when it is held for a
   * request waiting on the person (lib/requests/held-for.ts), and the caller has brought that request
   * forward. Nothing is cleared, sent or queued, and the keyboard stays in the box.
   */
  holdsForRequest?: (draft: ComposerDraft) => boolean;
  /**
   * A turn is in flight. It gates sending, not writing: a channel is `pending` while it is still
   * connecting and restoring its history, and the composer is on screen throughout.
   */
  pending?: boolean;
  /**
   * Put the caret in the editor the first moment it can take one, and then leave it alone. For the
   * screens where typing is the next thing a person does — choosing a coworker answers the "to"
   * field, and the message is what remains.
   *
   * Once, not on every change: it used to re-claim the caret whenever the editor became interactive
   * again, so a person who had clicked into something else — a search box, another channel's row —
   * had the cursor yanked back the moment a turn finished. A send of their own still returns the
   * caret, because that one they asked for.
   */
  autoFocus?: boolean;
  /**
   * The channel a picked file is uploaded to. With it, every file is uploaded the moment it is
   * picked, and the draft carries stored attachments.
   *
   * WITH NEITHER THIS NOR `holdsFilesUntilSent`, THIS COMPOSER TAKES NO FILES: no config reaches
   * `useAttachments`, so it installs no paste listener, no file input is rendered, the `+` button
   * says it has nothing to offer, and a drop is refused with a sentence. That is the onboarding
   * poster, the start placeholder and a group conversation.
   */
  channelId?: string;
  /**
   * The conversation whose Try again presses this box's Send (`sendBoxAgain`), for a box that has no
   * `channelId` because it takes no files: a group's. Defaults to `channelId`.
   */
  sendAgainKey?: string;
  /**
   * For a screen whose conversation is created by its first message: `/channel/new` and the home
   * screen. Picked, pasted and dropped files are held in this tab and shown on the strip exactly as
   * in a conversation, and `onSubmit` receives them on the draft with nothing uploaded yet. The
   * caller creates the conversation and sends them with `uploadHeldFiles` before the first message
   * goes. See `heldAttachmentsConfig` for why the files wait instead of the conversation being
   * created at the first pick. Ignored when there is a `channelId`.
   */
  holdsFilesUntilSent?: boolean;
  /**
   * The box's Send makes its conversation, as `holdsFilesUntilSent` says, for a screen whose
   * messages carry no files (a new conversation with two Bots). What is typed while that Send is
   * out is kept for the conversation's box (`followUpDraftKey`). Implied by `holdsFilesUntilSent`.
   */
  startsConversation?: boolean;
  /**
   * The page this box belongs to, where a file let go anywhere is taken as if let go on the box:
   * a conversation, or Home. A file is attached, or named with the reason it can't be.
   */
  dropArea?: RefObject<HTMLElement | null>;
  /**
   * How large a picked file may be, as the server says (`useAttachmentLimits`), and how to ask it
   * again. The screen refuses with these numbers, and asks again after any refusal, because a
   * refusal may be the first sign the server's limits changed. Absent is the defaults in
   * `shared/attachments.ts`, the smallest any server takes.
   */
  attachmentLimits?: ComposerAttachmentLimits;
  /**
   * Files to put back on the strip when this composer mounts, as `initialValue` puts words back:
   * the home screen restoring a first message whose start failed after it had navigated away.
   * Screened like any other pick. Read once.
   */
  initialFiles?: readonly File[];
  /**
   * There is a run on the wire for Stop to reach.
   *
   * Not the same question as `pending`, and telling them apart is the whole reason this exists. A
   * turn is in flight from the moment somebody presses send; the run it becomes does not exist
   * until the caller has waited for whatever it has to wait for, which on a channel that is still
   * joining is up to a second and a half. A Stop button drawn in that window aborts a controller
   * nobody has made yet: the press is swallowed, the message goes anyway, and the one control the
   * whole affordance leans on has quietly lied.
   *
   * Defaults to `pending`, which is the right answer for a caller with no gap between the two.
   */
  stoppable?: boolean;
  /**
   * The turn is stopped on the person (a question, an approval, the Bot's browser), with no run going:
   * Stop stands in the empty box, and gives way to Send the moment something is typed, a reply.
   */
  waitsOnPerson?: boolean;
  initialValue?: string;
  /**
   * Files a caller's queue left behind, and WHY, reported so they read as a refusal rather than
   * vanishing.
   *
   * Two causes reach here and they are not interchangeable — see `DroppedAttachments` above.
   * Joining several parked messages into one drained turn can overflow
   * `MAX_ATTACHMENTS_PER_MESSAGE` in a way no per-draft check ever saw coming (see `reduceQueue`'s
   * `droppedAttachments` in `queue.ts`), and removing a parked message takes whatever it was
   * carrying with it. Either way those files are still staged server-side, so saying nothing is not
   * neutral: it is a person finding out from a 409 on their next upload, with nothing connecting
   * that refusal to the files that silently disappeared.
   *
   * A FRESH OBJECT EACH TIME SOMETHING IS DROPPED is what this relies on — see the effect below.
   * The caller builds one per event, which it has to do anyway to say which cause it was.
   */
  droppedAttachments?: DroppedAttachments;
  /**
   * HOW MANY ATTACHMENTS ARE SITTING IN THE CALLER'S QUEUE, BECAUSE THE SERVER IS STILL COUNTING
   * THEM AND THIS COMPOSER CANNOT SEE THEM.
   *
   * Parking a message takes its chips off the strip — the queue owns them now — but nothing about
   * the rows behind them changes: `attachedAt` is written only when the message is really sent, so
   * they stay `attached_at IS NULL` in this composer's `uploadGroup` for the whole life of the
   * in-flight turn, and the server's upload cap counts exactly that set. The strip is empty,
   * `screenPickedFiles` is told `alreadyStaged: 0`, the pick is accepted, the upload round-trips,
   * and the server answers 409 for a file the client had already said yes to. Park eight files
   * during a turn — or three messages carrying three each — and the next one is refused.
   *
   * A per-draft cap that ignores the queue cannot agree with a per-group cap that does not, so the
   * one number the client screens against has to include both halves.
   *
   * NOT THE CLOSED-TAB LOCKOUT, and worth saying so because the sentence is the same: parked files
   * are drawn in the transcript, come back if the message is taken out of the queue, and their rows
   * are stamped the moment the turn drains. The cost is a refusal that should have been instant and
   * in our words arriving after a round trip in the server's.
   *
   * The count rather than the attachments, because that is all the screen needs and the queue's
   * shape is the caller's business. `conversation-view.tsx` owns the queue and is the only thing
   * that can sum this; a caller with no queue leaves it out and nothing changes.
   */
  queuedAttachmentCount?: number;
  /**
   * Which conversation's unsent message this box holds, so it is kept in this browser and put back
   * when the box opens again (`saved-draft.ts`): after switching conversations and back, or a
   * reload. A conversation's id, or a name for a screen with no conversation yet. Absent keeps
   * nothing, as before.
   */
  draftKey?: string;
  /**
   * What the empty box says. Unless a screen asks something else of it, the new design's "Message…"
   * (shared/message-box-words.ts), and today's design's "Ask anything".
   */
  placeholder?: string;
  /**
   * What a screen reader calls the box. "Message" unless a screen asks something else of it, and
   * then the same words the empty box shows, so hearing it and seeing it say one thing.
   */
  label?: string;
  /** What can't be done here while OpenBot is read-only for want of a payment: "You can't reply right now." */
  offWords?: string;
  /** False leaves the microphone out, for a box whose words are not a message (Routines). */
  dictates?: boolean;
  /**
   * True turns the send arrow into a spinner while `onSubmit` is out, for a box with no Stop to
   * show that it is working (Routines). A conversation has Stop, so it leaves this off.
   */
  spinsWhileSending?: boolean;
  /**
   * True draws the words and the controls in one row, so the empty box is one line tall and grows
   * as the words wrap (Routines). Only the full-size box has it; a compact box keeps its two rows.
   */
  oneLine?: boolean;
  /**
   * Where this box sits in the new design: a conversation's box, or Home's. Under the `redesign`
   * switch it is drawn on its glass (components/message-box); otherwise, and anywhere unnamed, the
   * box is today's.
   */
  glass?: "conversation" | "home";
  /**
   * True makes this the box a key typed anywhere on the page writes in, when the caret is in nothing
   * else (`type-to-focus.ts`), as ChatGPT's does: a conversation's box, and Home's.
   */
  takesPageTyping?: boolean;
  /** The person's words changed: a shared conversation tells the others they are typing. */
  onTyping?: () => void;
  /**
   * A line at the top of the box that says why nothing happened, drawn as the design's scope line
   * (`.scopeLine`) is: a held "yes" (channels/requests/held-hint.ts). The box names it as its
   * description. Never a live region: what happened is said once, by whoever owns the news.
   */
  hint?: ComposerHint | null;
};

/** What `hint` draws: its own id, for the box to name; its words; and what editing the box does. */
export type ComposerHint = {
  id: string;
  words: string;
  /** The person changed the words in the box. */
  onEdit: () => void;
};

/**
 * The hint's line, inside the box at its top, as the design's `#scopeDraft` and `.scopeLine` are
 * drawn (components/main-chat/send-scope-line.tsx): 2px 10px 6px around 12px muted text on a 21px
 * line. It wraps rather than cuts short, since the sentence is the whole point.
 */
function ComposerHintLine({ hint }: { hint: ComposerHint }) {
  return (
    <div className="px-2.5 pt-0.5 pb-1.5" data-slot="composer-hint">
      <p
        className={`flex min-h-6 items-center text-muted-foreground ${SCOPE_TYPE}`}
        id={hint.id}
      >
        {hint.words}
      </p>
    </div>
  );
}

/**
 * A draft holding more files than one message may carry.
 *
 * A function rather than a comparison written twice, because the two readers must never disagree:
 * the button that refuses the press, and `submitDraft`, which refuses the Enter key that never
 * looks at the button. See `tooManyStaged` for how a strip gets over the cap at all.
 */
function overCap(draft: ComposerDraft): boolean {
  return draft.attachments.length > MAX_ATTACHMENTS_PER_MESSAGE;
}

/** What the person is told when Send is held shut by the cap, and what to do about it. */
function tooManyStagedReason(count: number): string {
  return (
    `A message can take at most ${MAX_ATTACHMENTS_PER_MESSAGE} attachments. ` +
    `Remove ${count - MAX_ATTACHMENTS_PER_MESSAGE} to send.`
  );
}

/**
 * One sentence per cause, and they say different things because different things happened.
 *
 * A merge names the cap, because that is the limit the person can work around — send fewer at once.
 * A removal names the removal and nothing else: there is no limit to explain, and inventing one
 * would send somebody hunting for a rule they never hit.
 */
const DROPPED_REASON: Record<DroppedAttachmentCause, string> = {
  "merged-over-cap":
    "dropped when your queued messages were merged. A message can take " +
    `at most ${MAX_ATTACHMENTS_PER_MESSAGE} attachments.`,
  "queued-message-removed": "removed with its queued message.",
};

/**
 * WHAT A FILE DROPPED ON A COMPOSER THAT CANNOT TAKE IT IS TOLD, AND WHY IT IS TOLD ANYTHING.
 *
 * Catching the drop (see `refuseDragOver`/`refuseDrop` below) is what stops the browser from
 * navigating the app away, and that alone would be a fix. It would also be a file that vanished:
 * the person aimed a screenshot at the one box on the screen that takes screenshots, let go, and
 * got nothing back — no chip, no error, no cursor change that outlasts the gesture. That is the
 * exact failure `rejected` exists to end for every other door into this composer, and a drop is
 * not a lesser door than the `+` button.
 *
 * TWO SENTENCES, BECAUSE THE TWO REFUSALS ARE NOT THE SAME REFUSAL. One is a "not yet" with a next
 * step the person can take immediately; the other is a "not here, ever". Sharing one string
 * between them would either promise a send that will never work or hide the send that will.
 *
 * NEITHER NAMES A CAUSE THIS COMPONENT CANNOT SEE. `disabled` is a plain boolean prop —
 * `channel-chat.tsx` passes `!channel.active` and its own notice says the coworker was deleted,
 * but that is the CALLER'S knowledge, and a composer that repeated it would be guessing on behalf
 * of every future caller that disables it for some other reason. So this says only what is true of
 * all of them: nothing can be sent from here, so nothing can be attached to it either.
 *
 * The filename is not inside the reason: `RejectedFiles` renders `<name>: <reason>`, matching
 * `DROPPED_REASON` above. The refusals from `picked-files.ts` and the server are whole sentences
 * that start with the quoted name, and `RejectedFiles` drops that start (`refusalAfterName`), so
 * every line names its file once.
 */
const UNACCEPTED_FILE_REASON = {
  "cannot-send": "not attached. This conversation can no longer take messages.",
  "no-conversation":
    "not attached. There is no conversation here yet. Send your message " +
    "first, then attach files in the conversation it starts.",
} as const;

/**
 * A drop that announced files and delivered none (see `handleDrop`). The `+` button reads the file
 * through the system's own picker, so it is the next step that works.
 */
const UNREADABLE_DROP_REASON =
  "couldn't be attached. Attach it with + instead.";

/** A file a saved draft had staged more than a day ago: OpenBot holds an unsent file for a day. */
const LAPSED_REASON =
  "was removed after a day without being sent. Attach it again.";

/** A long paste became an attachment (`pasted-text.ts`), told to a screen reader. */
const PASTE_ATTACHED_NOTICE =
  "Your paste was attached as Pasted text. Press it to edit it in the message box.";

/** A paste went back in the box from its tile, told to a screen reader. */
const PASTE_IN_BOX_NOTICE = "Your paste is back in the message box.";

/** A paste's tile was pressed and its words could not be read back. */
const PASTE_UNREADABLE_REASON =
  "couldn't be put back in the message box. Try again.";

/**
 * The message box, or while OpenBot is read-only for want of a payment, why nothing can be sent and
 * what to do about it, in the box's own place.
 *
 * A box that was open when that happened stays, out of sight, so what is typed in it is there again the
 * moment somebody has paid. A Bot still working on an earlier message can still be stopped, and a
 * question it asked can still be read.
 */
export function Composer({
  offWords = "You can't send messages right now.",
  ...props
}: ComposerProps) {
  const off = useReadOnly();
  const [opened, setOpened] = useState(!off);
  if (!off && !opened) setOpened(true);
  const stops =
    off && props.onStop && (props.stoppable ?? props.pending) === true;
  return (
    <>
      {off ? (
        <div
          className={cn(
            !props.compact && "w-xl",
            "flex flex-col",
            props.className,
          )}
        >
          {props.answerPrompt ? (
            <div className="mb-2 rounded-xl border border-border bg-muted/35">
              {props.answerPrompt.content}
            </div>
          ) : null}
          <ReadOnlyNotice what={offWords}>
            {stops ? (
              <Button onClick={props.onStop} size="sm" variant="outline">
                Stop
              </Button>
            ) : null}
          </ReadOnlyNotice>
        </div>
      ) : null}
      {off ? (
        opened ? (
          <MessageBox
            {...props}
            answerPrompt={undefined}
            autoFocus={false}
            disabled
            dropArea={undefined}
            outOfSight
            takesPageTyping={false}
            voiceCall={undefined}
          />
        ) : null
      ) : (
        <MessageBox {...props} />
      )}
    </>
  );
}

function MessageBox({
  outOfSight = false,
  placeholder: askedPlaceholder,
  label = MESSAGE_PROMPT.label,
  dictates = true,
  spinsWhileSending = false,
  oneLine = false,
  glass,
  onTyping,
  hint = null,
  className,
  editorClassName,
  compact = false,
  severalAgents = false,
  voiceCall,
  answerPrompt,
  header,
  recipient,
  modelPicker,
  menuRows = NO_MENU_ROWS,
  mentionButton = false,
  mentionLabel = "Mention someone",
  noFilesReason,
  onTaggedChange,
  agents = [],
  lockedAgent: givenLockedAgent,
  commands = NO_COMMANDS,
  onSubmit,
  onAddressedChange,
  addressedByWords,
  onQueue,
  onStop,
  disabled = false,
  onSendHeld,
  holdsForRequest,
  pending = false,
  autoFocus = false,
  channelId,
  sendAgainKey = channelId,
  holdsFilesUntilSent = false,
  startsConversation: startsConversationAsked = false,
  dropArea,
  attachmentLimits,
  initialFiles,
  stoppable,
  waitsOnPerson,
  initialValue,
  droppedAttachments,
  // Nothing parked is the right answer for every caller without a queue, which is most of them.
  queuedAttachmentCount = 0,
  draftKey,
  takesPageTyping = false,
}: Omit<ComposerProps, "offWords"> & {
  /** Kept with everything in it, and drawn for nobody. */
  outOfSight?: boolean;
}) {
  const startsConversation =
    !channelId && (holdsFilesUntilSent || startsConversationAsked);
  /*
   * THE BOT THE BOX IS LOCKED TO, KEPT THE SAME OBJECT WHILE IT SAYS THE SAME THING.
   *
   * Home builds it afresh on every render (`toAgentOptions(...)[0]`), and the box's words are drawn
   * from it (`shownValue`), so each new one was a new `value` for PromptArea, which then draws the
   * box again from that `value` after the render that brought it: the race `triggers` below
   * describes, for the keys typed into Home's box. Kept the same, it changes only when the Bot does.
   */
  const lockedAgent = useKeptWhileSame(
    givenLockedAgent,
    givenLockedAgent ? JSON.stringify(agentKey(givenLockedAgent)) : "",
  );
  /*
   * Where this composer keeps its unsent message, and what it had kept, read once as it mounts.
   * Words handed in by the caller (`initialValue`, `initialFiles`) are a message being put back on
   * purpose, so they take the place of a saved one, and become the saved one from then on.
   */
  const [savedKey] = useState(() =>
    draftKey ? savedDraftKey(draftKey) : undefined,
  );
  const [saved] = useState(() => {
    // What was typed while this conversation was being made comes in first (`handDraftOn`).
    if (draftKey && !initialValue && !initialFiles?.length)
      takeHandedDrafts(draftKey);
    return savedKey && !initialValue && !initialFiles?.length
      ? readSavedDraft(savedKey)
      : undefined;
  });
  const [value, setValue] = useState<Segment[]>(() =>
    // A Bot link in words put back is its chip again (`wordsToSegments`).
    initialValue ? wordsToSegments(initialValue) : (saved?.segments ?? []),
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submitInFlight = useRef(false);
  const promptAreaRef = useRef<PromptAreaHandle>(null);
  /**
   * The composer's outer element, and the reason the hook's own `containerRef` is left on the
   * floor.
   *
   * `useAttachments` scopes its `document` paste listener with exactly this test — is the event's
   * target inside the element holding my ref — so an unheld ref is a listener that returns on
   * every paste. That is the point. This composer deliberately does its own paste handling (see
   * the listener below for why), and while ours claimed every paste carrying a file the SDK's
   * never got a look in. It does now, on the pastes we decline, and it does not decline them: a
   * spreadsheet cell was staged TWICE, once by us and once by it, and a Word paste that we
   * correctly let through as text had its picture attached anyway. Holding the ref ourselves is
   * what makes this composer the only thing in the app that decides what a paste means.
   */
  const containerRef = useRef<HTMLDivElement>(null);
  /** A send has completed and the caret is owed back, as soon as the editor will take it. */
  const wantsFocus = useRef(false);
  const sendDictatedDraft = useRef(false);
  /**
   * The box as it is now, for live dictation to add its words to: as it shows, a locked Bot's chip
   * included, so where the words and the caret go is measured in the text the person sees.
   */
  const valueRef = useRef(value);
  valueRef.current = withLocked(value, lockedAgent);
  /** The box as it was when live dictation began: each transcript replaces what came after it. */
  const liveBase = useRef<Segment[]>([]);
  /**
   * The box as live dictation last wrote it, kept as it is written rather than read back from
   * `value`: Send waits for the last words, and sends these even if the render showing them has not
   * happened yet. Typing lets dictation go, so nothing else writes the box while this is in use.
   */
  const liveLatest = useRef<Segment[]>([]);
  /**
   * WHERE DICTATED WORDS GO: where the person left the caret in the box when they pressed the
   * microphone, with the box's text at that moment, or null for the end of the box. Claude Code
   * inserts its transcript at the caret, and Gemini's dictation types at it; the end is where a box
   * nobody had put a caret in takes them. Kept with the text it was measured in, so a box that has
   * changed since takes the words at its end rather than at an offset that no longer means anything.
   */
  const dictationPoint = useRef<DictationPoint | null>(null);
  /** The point live dictation writes at, fixed when it began: each transcript replaces the last. */
  const liveAt = useRef<number | null>(null);
  /**
   * THE CARET IS OWED RIGHT AFTER THE LAST DICTATED WORD, as Claude Code leaves it, so the person can
   * carry on typing or press Enter. prompt-area redraws the box whenever its value is set
   * from outside and puts the caret back at the offset it had before, which for dictation is the
   * start of what was just written: at 0 in an empty box, the start of the line. Kept with the value
   * dictation wrote, and paid only while the box still holds exactly that: by the effects below,
   * which run after prompt-area's redraw.
   */
  const dictationCaret = useRef<{ at: number; value: Segment[] } | null>(null);
  const pointIn = (segments: Segment[]) =>
    dictationPointIn(dictationPoint.current, segments);
  /** The microphone was pressed: note where the person's caret is in the box, if it is there. */
  const markDictationPoint = useCallback(() => {
    const selection = promptAreaRef.current?.getSelection() ?? null;
    dictationPoint.current = selection
      ? { at: selection.end, text: segmentsToPlainText(valueRef.current) }
      : null;
  }, []);
  /** Put the caret after the words dictation just wrote, if `shown` is still them. True if it did. */
  const payDictationCaret = useCallback((shown: Segment[]) => {
    const owed = dictationCaret.current;
    if (!owed) return false;
    dictationCaret.current = null;
    if (owed.value !== shown) return false;
    promptAreaRef.current?.setCursorPosition(owed.at);
    return true;
  }, []);
  /** Drawn as the new design's box, on its glass: see the branch that draws it, below. */
  const redesign = useRedesign();
  const onGlass = redesign && glass !== undefined;
  // The design's "Message…" (shared/message-box-words.ts), unless the screen says who it goes to.
  const emptyPlaceholder =
    askedPlaceholder ??
    (redesign ? MESSAGE_PROMPT.placeholder : OLD_DESIGN_PLACEHOLDER);
  /**
   * What live dictation has heard so far, drawn in the new design's dictation line where a recording
   * draws its waveform: the recognizer gives no sound to draw, and the words are what it heard.
   */
  const [liveHeard, setLiveHeard] = useState("");
  const dictation = useDictation(
    {
      onTranscript: (transcript, intent) => {
        const current = valueRef.current;
        const next = insertDictation(current, transcript, pointIn(current));
        valueRef.current = next.segments;
        setValue(next.segments);
        dictationCaret.current = { at: next.caret, value: next.segments };
        sendDictatedDraft.current = intent === "send";
        wantsFocus.current = true;
      },
      onLiveStart: () => {
        liveBase.current = valueRef.current;
        liveLatest.current = valueRef.current;
        liveAt.current = pointIn(valueRef.current);
        setLiveHeard("");
      },
      onLiveText: (transcript) => {
        setLiveHeard(transcript);
        const next = insertDictation(
          liveBase.current,
          transcript,
          liveAt.current,
        );
        liveLatest.current = next.segments;
        setValue(next.segments);
        dictationCaret.current = { at: next.caret, value: next.segments };
      },
    },
    disabled || voiceCall?.active === true,
    onGlass,
  );
  /**
   * CANCEL IN THE DICTATION LINE: stop listening and put the box back as it was when listening began.
   * The words heard are dropped, and nothing is sent. Once listening has failed, what it wrote before
   * it failed stays, as it does today, and Cancel only lets the problem go.
   */
  const cancelLiveDictation = useCallback(() => {
    const phase = dictation.live.session.getSnapshot().phase;
    dictation.live.session.release();
    setLiveHeard("");
    if (phase !== "listening" && phase !== "stopping") return;
    dictationCaret.current = null;
    liveLatest.current = liveBase.current;
    setValue(liveBase.current);
  }, [dictation.live.session]);
  /** `autoFocus` has been honoured once, and is not owed again for the life of this composer. */
  const claimedAutoFocus = useRef(false);
  /**
   * EVERY REFUSAL THIS COMPOSER HAS EVER MADE, BECAUSE NOTHING ELSE REMEMBERS THEM.
   *
   * An `Attachment` has no error state and the hook has no retry: a failed upload removes the
   * placeholder from the strip and calls `onUploadFailed` exactly once, so a refusal that is not
   * kept here is a file that vanished from the composer with nothing said about it. Our own
   * pre-check adds to the same list, so the two sources of "no" read as one list of reasons.
   */
  const [rejected, setRejected] = useState<RejectedFile[]>([]);
  /**
   * What a screen reader is told when a paste becomes an attachment, or goes back in the box: the
   * words it pasted are not where it would look for them otherwise.
   */
  const [pasteNotice, setPasteNotice] = useState("");

  const dismissRejections = useCallback(() => setRejected([]), []);

  /**
   * `newId()` rather than `crypto.randomUUID()`, for the reason `uploadGroup` below sets out at
   * length: the function is ABSENT outside a secure context, so on a deployment served over plain
   * `http://<address>` this throws rather than returning something worse.
   *
   * The throw would land in the worst possible place. This is the SDK's `onUploadFailed`, called
   * from inside `processFiles` — so the report of a failed upload would itself fail, the file
   * would leave the strip the way a failed upload always does, and the sentence explaining it
   * would never arrive. Every upload refusal in the app comes through here.
   */
  const limits = attachmentLimits?.limits ?? DEFAULT_ATTACHMENT_LIMITS;
  /*
   * THE LIMITS A PICK IS SCREENED AGAINST, AND THE SDK'S OWN `maxSize` WITH THEM: what this render
   * was given, except while the deployment answer is still on its way (`pending`), when those are
   * only the defaults standing in. Then a pick waits for the answer (`stageFiles`) and puts it here,
   * and the SDK's backstop reads it here too, so a file the screen passed isn't refused by the SDK
   * before the render that brings the answer has happened.
   */
  const limitsPending = useRef(false);
  limitsPending.current = attachmentLimits?.pending === true;
  const screeningLimits = useRef(limits);
  if (!limitsPending.current) screeningLimits.current = limits;
  /** The gesture waiting to be screened, which the next one waits for (`stageFiles`). */
  const screening = useRef<Promise<void>>(Promise.resolve());
  /** How many gestures are waiting their turn to be screened. */
  const waitingTurns = useRef(0);
  // Whether the Bot can read a large text file to its end: then nothing on the tile warns it is cut.
  const readsWhole = attachmentLimits?.readsWhole === true;
  // For the paste listener, which is installed once and reads it when a paste lands.
  const readsWholeRef = useRef(readsWhole);
  readsWholeRef.current = readsWhole;
  /*
   * A ref, so the callbacks below that report a refusal keep their identity (the SDK config is
   * rebuilt from them) while still reaching the latest way to ask again.
   */
  const refreshLimits = useRef(attachmentLimits?.refresh);
  refreshLimits.current = attachmentLimits?.refresh;

  const recordRejection = useCallback((failure: UploadFailure) => {
    // Stopped because the person removed it: what they asked for, so nothing to say.
    if (wasCancelled(failure.file)) return;
    setRejected((current) => [
      ...current,
      {
        id: newId(),
        name: failure.file.name,
        reason: failure.message,
      },
    ]);
    refreshLimits.current?.();
  }, []);

  /**
   * THIS COMPOSER'S UPLOAD GROUP: one key, minted once, sent with every upload it makes.
   *
   * The per-message cap has two enforcers, and before this they counted different sets. The client
   * counts what is on its own screen; the server counted every unsent row this person had in this
   * channel. They agree only while nothing has been left behind — and a closed tab, a stopped run
   * or a removed queued message leaves exactly that. The client would then accept a pick the server
   * refused with a 409 naming files nobody could see, and eight orphans locked uploads in that
   * channel until the sweeper's 24-hour window expired. Grouping the rows by the composer that
   * staged them is what makes both sides count the same set.
   *
   * NOT A DRAFT ID, but kept with the draft (`saved-draft.ts`): a composer putting back the files a
   * saved draft staged goes on in the group they were staged in, so the server still counts the set
   * this composer can see. A composer with nothing to put back mints a new one.
   *
   * `newId()` rather than `crypto.randomUUID()`, which does not exist outside a secure context —
   * on a deployment reached at plain `http://<address>` the call is not merely wrong, it throws,
   * and the throw here would abort the whole screening pass rather than fail one upload. See
   * `lib/new-id.ts`.
   *
   * Lazy `useState` rather than `useRef(newId())`, whose argument would be evaluated on every
   * render to be thrown away — cheap, but it would also mean the id nobody keeps is minted
   * hundreds of times per composer.
   */
  const [uploadGroup] = useState(() => saved?.uploadGroup ?? newId());

  /**
   * EVERY SERVER ROW THIS COMPOSER HAS CREATED AND NOT YET ACCOUNTED FOR.
   *
   * A row leaves this set exactly one of two ways: a message takes ownership of it
   * (`releaseStagedRows`, on send and on queue), or the reconciler below finds it has no chip left
   * and gives it back to the server. Anything still in here is a row whose fate is undecided.
   *
   * A ref rather than state: nothing on screen is drawn from it, and a set that re-rendered the
   * composer on every upload would invalidate all four attachment memos for no visible reason.
   */
  const uploadedRows = useRef<Set<string>>(new Set());

  /** When each row was uploaded, kept with a saved draft so a stale one is not put back. */
  const stagedAt = useRef<Map<string, number>>(
    new Map(saved?.staged.map((file) => [file.attachmentId, file.stagedAt])),
  );

  const recordUpload = useCallback((attachmentId: string) => {
    uploadedRows.current.add(attachmentId);
    if (!stagedAt.current.has(attachmentId)) {
      stagedAt.current.set(attachmentId, Date.now());
    }
  }, []);

  /**
   * These rows belong to a message now, not to this composer, so it must stop offering to delete
   * them. Called before the chips are taken off, on both paths where a draft carries its
   * attachments away — the send that became a message, and the parked message the queue now owns.
   *
   * Getting this wrong in the other direction is the expensive one: leave a row in the set and the
   * reconciler will notice the chip has gone and DELETE an attachment that has just been sent, or
   * that a queued message is still waiting to send.
   */
  const releaseStagedRows = useCallback((released: readonly Attachment[]) => {
    for (const attachment of released) {
      const rowId = stagedRowId(attachment);
      if (rowId !== undefined) {
        uploadedRows.current.delete(rowId);
      }
    }
  }, []);

  /**
   * The object URLs a held composer made for its chips' previews, revoked once the chip is gone.
   * A ref for the reason `uploadedRows` is one: nothing is drawn from it.
   */
  const heldPreviews = useRef<Set<string>>(new Set());

  const recordHeld = useCallback((previewUrl: string) => {
    heldPreviews.current.add(previewUrl);
  }, []);

  const attachmentsConfig = useMemo(
    () =>
      channelId
        ? attachmentsConfigFor(
            channelId,
            uploadGroup,
            recordRejection,
            recordUpload,
            () => screeningLimits.current,
            recordHeld,
          )
        : holdsFilesUntilSent
          ? heldAttachmentsConfig(
              recordRejection,
              recordHeld,
              () => screeningLimits.current,
            )
          : undefined,
    [
      channelId,
      holdsFilesUntilSent,
      uploadGroup,
      recordRejection,
      recordUpload,
      recordHeld,
    ],
  );

  /**
   * The queue just left these behind, and they need the same rejection treatment a pick-time
   * refusal gets — see `droppedAttachments` above for why staying quiet is not an option.
   *
   * Keyed on the object itself rather than on something derived from it, because the caller is
   * expected to hand over a fresh one only when a new drop actually happened; an empty one on
   * mount, or between drops, runs this once for nothing and then not again until the next real
   * drop.
   */
  useEffect(() => {
    if (!droppedAttachments || droppedAttachments.attachments.length === 0) {
      return;
    }
    const reason = DROPPED_REASON[droppedAttachments.cause];
    setRejected((current) => [
      ...current,
      ...droppedAttachments.attachments.map((attachment) => ({
        // `newId()` again, and this is the least survivable of the three sites: an effect body
        // that throws propagates out of React's commit, so on a deployment served over plain
        // `http://` a queue drop would answer by tearing down the tree that was about to explain
        // it — a blank conversation instead of a list of the files it just lost.
        id: newId(),
        name: attachment.filename ?? "Attachment",
        reason,
      })),
    ]);
  }, [droppedAttachments]);

  /**
   * Called unconditionally, with a config only when there is a channel to upload to. The hook
   * reads no React context — it is state, refs and one `document` paste listener that it does not
   * install while disabled — so an undefined config is a hook that does nothing, not a hook that
   * throws.
   */
  const {
    attachments,
    enabled: attachmentsEnabled,
    fileInputRef,
    processFiles,
    handleDragOver,
    handleDragLeave,
    removeAttachment,
  } = useAttachments({ config: attachmentsConfig });
  /** The strip as it is now, for the paste listener to number a paste after those on it. */
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;

  /*
   * Which `File` each uploading tile is, so a file sent in parts shows how far it has got and stops
   * when it is removed. Every file reaches `processFiles` through `processNoted`, which notes it
   * first; see `usePlaceholderFiles`.
   */
  const { willProcess, fileOf } = usePlaceholderFiles(attachments);
  const processNoted = useCallback(
    (files: File[]) => {
      willProcess(files);
      return processFiles(files);
    },
    [willProcess, processFiles],
  );

  /**
   * THERE IS A CHANNEL TO UPLOAD TO **AND** THIS CONVERSATION CAN STILL TAKE A MESSAGE.
   *
   * `disabled` used to gate sending and nothing else, so every one of the three doors — the drop,
   * the paste, and the `+` button with its input — went on accepting files for a channel whose
   * coworker has been deleted. Each one becomes a row staged server-side that counts against that
   * channel's cap and waits for the sweeper, attached to a message the screen has already said can
   * never be sent, with nothing connecting the two.
   *
   * Every door reads this rather than `attachmentsEnabled`, and `stageFiles` re-asks it besides:
   * `onImagePaste` is PromptArea's call and not ours, so the choke point has to answer for itself.
   */
  const canAttach = attachmentsEnabled && !disabled;

  /**
   * THE ATTACHMENTS A SEND IN FLIGHT IS ALREADY CARRYING, HIDDEN FOR THE LENGTH OF THE RUN.
   *
   * `onSubmit` does not resolve until the whole run does, so between the press and the answer a
   * screenshot was on screen twice — once in the transcript and once still in the strip — and
   * `canSendDraft` unlocks on attachments alone, so the text box being empty did not disable
   * anything: one more press queued the identical attachment ids into a second message. That
   * duplicate is what this exists to close.
   *
   * THE OTHER WAY TO CLOSE IT, AND WHY NOT IT. Calling `consumeAttachments()` optimistically
   * alongside `setValue([])` is three lines and loses the strip whenever a send fails. This file
   * will not make that trade: a failed send already puts the words back, and files that vanished
   * from the composer at the same moment would be exactly the thing it never does quietly — the
   * whole `RejectedFiles` apparatus above exists because a file that disappears with nothing said
   * about it is the worst outcome here, and these ones are still staged server-side, so nothing on
   * screen would connect them to the 409 they later cause. So the send takes a snapshot of the ids
   * instead, they are hidden while it runs, and the catch hands them straight back with the words.
   *
   * State rather than a ref, because `images`, `files` and `draft` are memos keyed on the
   * attachments: a ref would not invalidate them, and the chips would sit there for the whole run,
   * which is the bug itself.
   */
  const [sending, setSending] = useState<readonly string[]>([]);

  /**
   * What is on the composer right now: everything staged, less whatever a send in flight already
   * took. Every reader goes through this — the per-message cap, both halves of the strip, and the
   * draft both buttons are enabled from — so there is no path left on which an attachment that has
   * already been sent can be counted, drawn, or sent again.
   */
  const staged = useMemo(
    () => attachments.filter((attachment) => !sending.includes(attachment.id)),
    [attachments, sending],
  );
  // Files on the box, uploading or uploaded, hold an organization switch (switch-guard.ts).
  useFilesOnBox(staged.length > 0);

  /**
   * Take a chip off the strip. That is all this does, and the row it stood for is deliberately
   * somebody else's problem — `reconcileStagedRows` below.
   *
   * IT USED TO DELETE THE ROW ITSELF, AND COULD ONLY EVER DO HALF THE JOB. It read the id off the
   * attachment, so it worked for a `ready` chip and did nothing at all for one whose upload was
   * still in flight — there is no id on that one yet. The comment said the in-flight case was the
   * sweeper's and treated it as harmless. It is not: `uploadGroup` is minted once per composer and
   * lives for the whole mount, so the row that lands a moment later is counted by the server
   * against THIS composer, while the chip it belonged to is gone from the strip. The screen counts
   * seven, the server counts eight, and the next pick comes back 409 naming a file nobody can see —
   * verbatim the failure `uploadGroup` was introduced to remove, reached through a Remove button
   * instead of through a closed tab.
   *
   * Splitting the answer across two functions is what left the gap, so there is one function now,
   * and it is the one that can see both halves.
   */
  const discardAttachment = useCallback(
    // Unconditional: the person asked for the chip to be gone, and nothing here is allowed to make
    // that wait on a round trip.
    (id: string) => {
      /*
       * A file still going up in parts stops, so it no longer holds the line every file's parts
       * share. Its tile is the one being removed, so nothing is said about it (`recordRejection`).
       */
      const uploading = attachments.find(
        (attachment) =>
          attachment.id === id && attachment.status === "uploading",
      );
      const file = uploading ? fileOf(uploading) : undefined;
      if (file) cancelUpload(file);
      removeAttachment(id);
    },
    [attachments, fileOf, removeAttachment],
  );

  /**
   * GIVE BACK EVERY ROW THAT NO LONGER HAS A CHIP — THE ONE PLACE THAT DECIDES THIS.
   *
   * A row this composer uploaded is either on the strip, or owned by a message, or nobody's. The
   * third is the leak, and it has two sources that used to be handled differently and one of them
   * not at all: a `ready` chip removed by hand, and a chip removed while its upload was still in
   * the air. Reconciling what was uploaded against what is drawn catches both without having to
   * know which happened.
   *
   * WHY IT CANNOT BE DONE AT THE MOMENT OF THE REMOVAL, WHICH IS THE OBVIOUS PLACE. `onUpload` is
   * handed a `File` and nothing else; the SDK mints the placeholder id itself and never says which
   * placeholder a given call belongs to. So at the moment somebody removes an uploading chip there
   * is no id to record, and when the upload lands there is no way to ask whether the chip it
   * belonged to is the one that went. Absence is the only signal that survives that, and it is a
   * complete one.
   *
   * WAITING FOR NOTHING TO BE UPLOADING IS THE WHOLE OF THE SAFETY. Between `onUpload` returning an
   * id and the SDK writing it onto its placeholder there is a window in which the row is known and
   * not yet drawn, and deleting there would destroy a live attachment. While that window is open
   * the placeholder is still `uploading` in committed state, so this gate closes exactly over it.
   * The gate is read off `attachments` rather than off the `staging` ref next to `stagedCount`
   * deliberately: a ref is not a render, so a ref-gated pass could skip the last commit and never
   * be woken again — a stale count self-corrects on the next commit, an un-deleted row does not.
   *
   * `attachments` and not `staged`: a send in flight only HIDES its attachments, and they are still
   * the composer's until the send becomes a message.
   */
  useEffect(() => {
    if (uploadedRows.current.size === 0) {
      return;
    }
    if (attachments.some((attachment) => attachment.status === "uploading")) {
      return;
    }
    const drawn = new Set<string>();
    for (const attachment of attachments) {
      const rowId = stagedRowId(attachment);
      if (rowId !== undefined) {
        drawn.add(rowId);
      }
    }
    for (const rowId of uploadedRows.current) {
      if (drawn.has(rowId)) {
        // Still on the strip. Left in the set on purpose: it may yet be removed, and this is the
        // only thing watching for that.
        continue;
      }
      uploadedRows.current.delete(rowId);
      void discardStagedAttachment(rowId);
    }
  }, [attachments]);

  /*
   * A held chip's preview is released once the chip is gone: removed by hand, or sent. Gated on
   * nothing uploading for the reason the reconciler above is: the URL exists a moment before the
   * SDK writes it onto its placeholder, and revoking it in that window would blank a live preview.
   */
  useEffect(() => {
    if (heldPreviews.current.size === 0) {
      return;
    }
    if (attachments.some((attachment) => attachment.status === "uploading")) {
      return;
    }
    const drawn = new Set(
      attachments.flatMap((attachment) => [
        attachment.source.value,
        previewUrlOf(attachment) ?? "",
      ]),
    );
    for (const previewUrl of heldPreviews.current) {
      if (!drawn.has(previewUrl)) {
        heldPreviews.current.delete(previewUrl);
        URL.revokeObjectURL(previewUrl);
      }
    }
  }, [attachments]);

  // And all of them when the composer goes, whatever is still on the strip.
  useEffect(() => {
    const previews = heldPreviews.current;
    return () => {
      for (const previewUrl of previews) {
        URL.revokeObjectURL(previewUrl);
      }
      previews.clear();
    };
  }, []);

  /**
   * How many attachments the next screen must count, including any this tick has already accepted.
   *
   * `staged.length` is a number captured at render, and `stageFiles` is async, so two gestures in
   * one tick — two drops in a row, or a drop landing on a paste — both read the same stale count
   * and both accept a full cap's worth. Five files and five more went out as ten uploads against a
   * cap of eight, and the server refused the surplus: a 409 the person had been given no chance to
   * avoid, which is the exact failure this whole change exists to remove.
   *
   * A ref, because the correction has to be visible to the second caller in the SAME tick, and no
   * state update is.
   */
  const stagedCount = useRef(0);

  /**
   * How many accepted files are between `stageFiles` and their placeholders.
   *
   * This exists only to say when `stagedCount` may be resynced, and it is not optional: the hook
   * adds placeholders ONE AT A TIME, so mid-flight `staged.length` is a number that is still
   * climbing. Resyncing from it there would hand the reservation straight back — the first version
   * of this did, and the second gesture screened against 1 instead of 5.
   */
  const staging = useRef(0);

  /*
   * Every commit, and cheap: whenever nothing is in flight, the hook's own count is the truth, and
   * that is how a removal, a send taking its attachments off, or a file the SDK refused after we
   * accepted it all get back into the number. No dependency array on purpose — the condition that
   * matters is a ref, which no dependency list can watch.
   */
  useEffect(() => {
    if (staging.current === 0) {
      stagedCount.current = staged.length;
    }
  });

  /**
   * The one way a file gets from a person's hands into the upload queue.
   *
   * SCREENING HAPPENS HERE, BEFORE `processFiles`, AND THAT ORDER IS THE WHOLE POINT. The SDK
   * enforces `accept` and `maxSize` itself and phrases its refusals for a machine — `File
   * "logo.svg" is not accepted. Supported types: image/png,…` — where `screenPickedFiles` writes a
   * sentence naming the file and the limit it hit. Anything this refuses never reaches the SDK, so
   * a refused file produces exactly one reason, in our words.
   */
  const stageFiles = useCallback(
    async (picked: readonly File[]) => {
      // The last gate, and the only one `onImagePaste` passes: PromptArea decides on its own when
      // to hand an image over, so a door we do not own still arrives here.
      if (disabled) {
        return;
      }
      /*
       * EACH GESTURE IS SCREENED IN TURN, AFTER THE ONE BEFORE IT HAS COUNTED ITS FILES.
       *
       * A pick made while the deployment answer is still on its way, holding a file the defaults
       * standing in for it might refuse on size, waits for the answer, so it is screened against
       * this OpenBot's limits (a 10MB PDF was refused at 8MB on an OpenBot that takes 100MB).
       * Waiting would let a second gesture screen against a count that doesn't yet hold the first
       * one's files, so a gesture that arrives while another waits queues behind it: each
       * screens, and bumps the counts, only once the one before it has.
       *
       * Every other pick is screened here and now, in the event that brought it, as it always
       * was, so its tile is drawn in that same event. Screened a moment later, the tile came a
       * task after the pick in WebKit, and anything reading the strip straight after the pick
       * found nothing on it.
       */
      const mayWait = () =>
        limitsPending.current &&
        picked.some(
          (file) => file.size > largestAttachmentBytes(screeningLimits.current),
        );
      /** Screen the pick against `screeningLimits`, and count what it accepts. */
      const screenAndCount = (): File[] | undefined => {
        const screened = screenPickedFiles(picked, {
          // What is on the composer, not what the hook is holding: an attachment riding on a
          // send in flight belongs to that message's count, not to the one being built now.
          //
          // WHICH IS TRUE OF A SEND THAT LANDS AND NOT OF ONE THAT FAILS, and this number cannot
          // tell them apart at the moment it is read — the send is still out. A failure hands
          // the riding files back onto a strip that has filled up behind them, and the draft is
          // then over the cap however carefully this counted. `tooManyStaged` is what catches
          // that, because it asks about the strip as it actually is rather than predicting it.
          //
          // PLUS WHAT IS PARKED, which is on nobody's strip and is still counted by the server —
          // see `queuedAttachmentCount`. Without the second half the client accepts a pick the
          // server then refuses with a 409 the person was given no chance to avoid.
          alreadyStaged: stagedCount.current + queuedAttachmentCount,
          limits: screeningLimits.current,
        });
        if (screened.rejected.length > 0) {
          setRejected((current) => [...current, ...screened.rejected]);
          refreshLimits.current?.();
        }
        if (screened.accepted.length === 0) {
          return undefined;
        }
        // Both bumps happen as the pick is screened, so the next gesture screens against a
        // number that already includes these.
        stagedCount.current += screened.accepted.length;
        staging.current += screened.accepted.length;
        return screened.accepted;
      };
      let accepted: File[] | undefined;
      if (waitingTurns.current === 0 && !mayWait()) {
        accepted = screenAndCount();
      } else {
        waitingTurns.current += 1;
        const turn = screening.current.then(async () => {
          try {
            if (mayWait())
              screeningLimits.current = (await attachmentLimitsNow()).limits;
            return screenAndCount();
          } finally {
            waitingTurns.current -= 1;
          }
        });
        screening.current = turn.then(
          () => undefined,
          () => undefined,
        );
        accepted = await turn;
      }
      if (!accepted) {
        return;
      }
      try {
        await processNoted(accepted.map(withMediaTypeOnly));
      } finally {
        staging.current -= accepted.length;
      }
    },
    [disabled, processNoted, queuedAttachmentCount],
  );

  /**
   * THE ONE DOOR FOR A FILE ADDED BY HAND: a paste, a drop on the box, a drop anywhere on the page
   * the box belongs to (`dropArea`), and the image PromptArea hands over. Where the box takes files
   * they go to `stageFiles`, the `+` button's own path, so they are screened, capped and refused in
   * the same words. Where it can't, each is named with the reason, as a drop on it always was: a
   * file that vanishes without a word reads as the app being broken.
   */
  const takeFiles = useCallback(
    (files: readonly File[]) => {
      if (files.length === 0) return;
      if (canAttach) {
        void stageFiles(files);
        return;
      }
      /*
       * CHOSEN BY WHAT IS DEAD, NOT BY WHAT IS MISSING. `disabled` is the question the sentence
       * answers: can this person do what it tells them to? A composer both `disabled` and
       * channel-less told to "send your message first" would be sent to a Send that is shut.
       *
       * `setRejected` directly, not `recordRejection`, which would mean fabricating an upload
       * failure for a file no upload was tried for. One line per file, as every other refusal here.
       */
      const reason = disabled
        ? UNACCEPTED_FILE_REASON["cannot-send"]
        : noFilesReason
          ? `not attached. ${noFilesReason}`
          : UNACCEPTED_FILE_REASON["no-conversation"];
      setRejected((current) => [
        ...current,
        ...files.map((file) => ({ id: newId(), name: file.name, reason })),
      ]);
    },
    [canAttach, disabled, noFilesReason, stageFiles],
  );

  /** `initialFiles` has been put back once, and is not owed again for the life of this composer. */
  const restoredFiles = useRef(false);
  useEffect(() => {
    if (restoredFiles.current || !canAttach || !initialFiles?.length) {
      return;
    }
    restoredFiles.current = true;
    void stageFiles(initialFiles);
  }, [canAttach, initialFiles, stageFiles]);

  /*
   * THE SAVED DRAFT'S FILES, PUT BACK ON THE STRIP ONCE THE STRIP CAN TAKE THEM.
   *
   * Until they are back, the draft that is written below still lists them, so a composer that
   * cannot take files right now (a conversation whose Bot was deleted) does not forget them by
   * saving an empty strip over them.
   */
  const pendingStaged = useRef<SavedStagedFile[]>(saved?.staged ?? []);
  const pendingHeld = useRef(Boolean(saved && saved.heldFiles > 0 && savedKey));
  const [draftRestored, setDraftRestored] = useState(false);
  const restoringDraft = useRef(false);
  useEffect(() => {
    if (restoringDraft.current || !savedKey || !canAttach) {
      return;
    }
    restoringDraft.current = true;
    const now = Date.now();
    // A file staged on a conversation is put back only there, and only while the server holds it.
    const restorable = channelId
      ? pendingStaged.current.filter((file) => stillHeld(file, now))
      : [];
    const lapsed = channelId
      ? pendingStaged.current.filter((file) => !stillHeld(file, now))
      : [];
    if (lapsed.length > 0) {
      setRejected((current) => [
        ...current,
        ...lapsed.map((file) => ({
          id: newId(),
          name: file.filename ?? "Attachment",
          reason: LAPSED_REASON,
        })),
      ]);
    }
    /*
     * Files held in this browser come back on a box that holds files, and on a conversation's box,
     * which uploads them as it would a pick: they were attached while the conversation was being
     * made, and handed on to it with the words (`handDraftOn`). Uploaded, they are the
     * conversation's staged files from then on, and the bytes kept for them are let go.
     */
    const heldWanted =
      pendingHeld.current && (channelId !== undefined || holdsFilesUntilSent);
    void (async () => {
      try {
        if (restorable.length > 0) {
          // Counted as a pick is, so a file dropped while these come back is screened against them.
          stagedCount.current += restorable.length;
          staging.current += restorable.length;
          try {
            // The server took these: no limit is asked of them again (`putBackStoredFiles`).
            await putBackStoredFiles(processNoted, restorable);
          } finally {
            staging.current -= restorable.length;
          }
        }
        if (heldWanted) {
          const files = await loadHeldFiles(savedKey);
          if (channelId !== undefined) saveHeldFiles(savedKey, []);
          if (files.length > 0) await stageFiles(files);
        }
      } finally {
        pendingStaged.current = [];
        pendingHeld.current = false;
        setDraftRestored(true);
      }
    })();
  }, [
    canAttach,
    channelId,
    holdsFilesUntilSent,
    processNoted,
    savedKey,
    stageFiles,
  ]);

  /*
   * Keep the words, each uploaded file and every file held here. Pressing Send takes what it
   * carries off `staged`. A failed send puts the words and files back and saves them again.
   * A parked message leaves the strip the same way, and the queue owns it from then on.
   */
  // Undefined until the first save, which so forgets any files a draft no longer lists.
  const savedHeld = useRef<readonly File[] | undefined>(undefined);
  /** Where what was typed during a Send that makes a conversation was kept, until that Send is over. */
  const wroteFollowUp = useRef<string | undefined>(undefined);
  const followUpHeld = useRef(0);
  /**
   * A failed Send's words and files, put back in the box (`submitDraft`) under the id the message
   * went under: recorded with the draft they are saved in, so a next page can take them out again if
   * the server had the message after all (`recordPutBack`, kept-first-message.ts).
   */
  const putBackPending = useRef<Omit<PutBack, "whole" | "between"> | null>(
    null,
  );
  /** Whether this box is on screen, so a Send that fails after it closed knows nothing took its words. */
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `draftRestored` is the trigger to save once the saved files are back.
  useEffect(() => {
    if (!savedKey) {
      return;
    }
    // Home holds the file locally as soon as its tile appears. Its text check can still
    // be reading it when the person leaves, before the SDK puts the file in its metadata.
    // A conversation upload still waits for its stored row.
    const held = staged
      .map((attachment) => {
        if (attachment.status === "ready") return heldFileOf(attachment);
        if (
          holdsFilesUntilSent &&
          !channelId &&
          attachment.status === "uploading"
        )
          return fileOf(attachment);
        return undefined;
      })
      .filter((file): file is File => file !== undefined);
    /*
     * ON A SCREEN WHOSE SEND STARTS A CONVERSATION, THE MESSAGE IS KEPT UNTIL THE CONVERSATION HAS
     * IT. Cleared at Send, a page closed while the conversation was still being made lost the words.
     * So the draft stays as it was sent until the start keeps the message with its conversation and
     * forgets this one (`useStartChannel`), or a failed send puts the words back.
     */
    if (startsConversation && isSubmitting) {
      /*
       * What is typed or attached while that Send makes the conversation is the conversation's next
       * message, kept under a name of its own and handed on to the conversation's box once it is
       * made (`handDraftOn`). Kept in the box alone, it went with the screen.
       */
      const followUpName = draftKey ? followUpDraftKey(draftKey) : undefined;
      const followUp = followUpName ? savedDraftKey(followUpName) : undefined;
      if (!followUpName || !followUp) return;
      writeSavedDraft(followUp, {
        segments: value,
        staged: [],
        heldFiles: held.length,
        savedAt: Date.now(),
      });
      if (held.length > 0 || followUpHeld.current > 0)
        saveHeldFiles(followUp, held);
      followUpHeld.current = held.length;
      wroteFollowUp.current = followUpName;
      return;
    }
    /*
     * The Send is over. A failed one put the words back in the box, which keeps them from here on;
     * a Send that made its conversation handed them on to it, and they are its box's now.
     */
    if (wroteFollowUp.current) {
      if (!wasHandedOn(wroteFollowUp.current))
        forgetSavedDraft(wroteFollowUp.current);
      followUpHeld.current = 0;
      wroteFollowUp.current = undefined;
    }
    const current = staged.flatMap((attachment) => {
      const rowId = stagedRowId(attachment);
      if (rowId === undefined) return [];
      const file = toSavedStagedFile(
        attachment,
        stagedAt.current.get(rowId) ?? Date.now(),
      );
      return file ? [file] : [];
    });
    const shown = new Set(current.map((file) => file.attachmentId));
    const inStorage = writeSavedDraft(savedKey, {
      segments: value,
      uploadGroup,
      staged: [
        ...pendingStaged.current.filter(
          (file) => !shown.has(file.attachmentId),
        ),
        ...current,
      ],
      heldFiles: pendingHeld.current
        ? Math.max(saved?.heldFiles ?? 0, held.length)
        : held.length,
      savedAt: Date.now(),
    });
    /*
     * The first save after a failed Send put its words back: the box as the put-back left it. The
     * message's kept copy is marked as handed back here, in the step that saved its words, and not if
     * the browser refused them (kept-first-message.ts): a page that goes before this keeps the copy.
     */
    const putBack = putBackPending.current;
    if (putBack && !isSubmitting && inStorage) {
      putBackPending.current = null;
      recordPutBack(savedKey, {
        ...putBack,
        between: " ",
        whole: segmentsToPlainText(value),
      });
      if (channelId) handBackUnsent(channelId, putBack.id);
    }
    const before = savedHeld.current;
    if (
      holdsFilesUntilSent &&
      !channelId &&
      !pendingHeld.current &&
      (before === undefined ||
        held.length !== before.length ||
        held.some((file, index) => file !== before[index]))
    ) {
      savedHeld.current = held;
      saveHeldFiles(savedKey, held);
    }
  }, [
    savedKey,
    value,
    staged,
    fileOf,
    uploadGroup,
    draftRestored,
    holdsFilesUntilSent,
    startsConversation,
    channelId,
    isSubmitting,
  ]);

  /**
   * The image half of a paste that our own listener let through.
   *
   * `PromptArea` has its own rule for a clipboard carrying BOTH text and an image: if the
   * `text/html` is Microsoft Office markup it inserts the TEXT and ignores the image, because a
   * copied Excel cell or Word block is text that happens to ship a picture of itself. Anything else
   * it treats as an image, calls this, and RETURNS — having already called `preventDefault` and
   * inserted nothing.
   *
   * WHICH SOURCES LAND WHERE, SAID PLAINLY, BECAUSE THE SECOND GROUP IS NOT COVERED. Word and Excel
   * write Office markup, so their text is typed. Google Sheets and Numbers do not, so they take the
   * second branch: this prop attaches their image and THEIR TEXT IS NOT TYPED. Having the prop is
   * still strictly better than not having it — without it that same paste calls nothing at all, so
   * there is no text AND no attachment, which is the failure our own listener was written to avoid
   * — but it does not make the spreadsheet case right, and this does not claim it does. See
   * `shouldClaimPaste` in `shared/attachments.ts` for the rule and for why it is being kept.
   *
   * Routing it into `stageFiles` means the file arrives by the same door as the picker and the
   * drop, so it is screened, capped and refused in the same words.
   *
   * EVERY BRANCH BELOW HAS TO PASS IT, WHICH IS THE WHOLE OF THIS PROP'S CORRECTNESS. It went on
   * the compact one alone for a while, and the full-size branch — the shape the home screen draws
   * — swallowed exactly this paste in silence. `composer-paste.test.tsx` renders that branch for
   * no other reason.
   */
  const stagePastedImage = useCallback(
    (file: File) => {
      takeFiles([file]);
    },
    [takeFiles],
  );

  /**
   * THE THIRD DOOR, SHUT — AND SHUT AHEAD OF THE SDK'S OWN.
   *
   * `useAttachments` installs a bubble-phase `document` paste listener that pre-filters the
   * clipboard with the same exact `file.type === filter` comparison `withMediaTypeOnly` exists to
   * survive, and then calls `processFiles` directly. A pasted `text/plain;charset=utf-8` file —
   * which is what a browser reports for some clipboard entries — fails that comparison, and the
   * listener then returns having uploaded nothing, said nothing and called no `onUploadFailed`.
   * Silent. Paste also skipped the per-message cap and `MAX_FILE_BYTES`, which our screen enforces
   * and the SDK's does not.
   *
   * So this one listens in the CAPTURE phase, which runs before the hook's, and `stopPropagation`
   * on a paste we claim means the hook's listener never runs at all. What we claim goes through
   * `stageFiles`, the same path the `+` button and the drop already take, so screening, the cap and
   * the wording of a refusal are identical whichever way the file arrived.
   *
   * `shouldClaimPaste` decides whether the paste is ours: text wins whenever the clipboard carries
   * any, and a file is ours only when there is none. Copying a cell from a spreadsheet puts BOTH an
   * image and text on the clipboard, and claiming that paste attached a screenshot of the cell and
   * typed nothing.
   *
   * DECLINING IS NOT THE SAME AS THE TEXT BEING TYPED. What a declined paste does next is
   * PromptArea's rule, and it types the text only when the `text/html` is Microsoft Office markup.
   * So Word and Excel are handled; Google Sheets and Numbers are not — their image is attached
   * through `stagePastedImage` below and their text is lost. That is a known defect being kept for
   * now, and it is written out in full on `shouldClaimPaste` in `shared/attachments.ts`.
   *
   * INSTALLED IN A BOX THAT CAN'T TAKE FILES TOO, so a file pasted there is named with the reason
   * (`takeFiles`), as a file dropped there is, instead of going nowhere.
   */
  useEffect(() => {
    const handlePaste = (event: ClipboardEvent) => {
      // The hook's own containment gate, kept exactly: several composers can be mounted at once,
      // and a paste into a search box is nobody's attachment.
      const target = event.target as Node | null;
      if (!target || !containerRef.current?.contains(target)) {
        return;
      }
      const clipboard = event.clipboardData;
      if (!clipboard) {
        return;
      }
      /*
       * A LONG PASTE IS ATTACHED, NOT TYPED: see `pasted-text.ts`. Asked first, because text wins
       * whenever the clipboard carries any (`shouldClaimPaste`), and a long text is still text.
       */
      const plainText = clipboard.getData("text/plain");
      if (
        attachesPaste({
          text: plainText,
          canAttach,
          alreadyStaged: stagedCount.current + queuedAttachmentCount,
          limits: screeningLimits.current,
          readsWhole: readsWholeRef.current,
        })
      ) {
        event.preventDefault();
        event.stopPropagation();
        const index = pastesOn(attachmentsRef.current) + 1;
        void stageFiles([pastedTextFile(plainText, index)]);
        setPasteNotice(PASTE_ATTACHED_NOTICE);
        return;
      }
      const files = filesOf(clipboard);
      const claimed = shouldClaimPaste({
        // A picture the browser gave no type is a picture by its name, as the pick screens it.
        kinds: files.map((file) =>
          unshowablePictureOf(file)
            ? "unsupported-image"
            : classifyAttachment(file.type),
        ),
        plainText,
        names: files.map((file) => file.name),
      });
      if (!claimed) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      takeFiles(files);
    };
    document.addEventListener("paste", handlePaste, true);
    return () => document.removeEventListener("paste", handlePaste, true);
  }, [canAttach, stageFiles, takeFiles, queuedAttachmentCount]);

  /*
   * A LINE THE BROWSER MADE KEEPS ITS LINE BREAK (see `line-breaks.ts`). Text set in the box in one
   * go with a line break in it arrives as a block, which PromptArea reads as no break at all, so the
   * lines ran together in the box, in what was sent and in the transcript. Turned into line breaks
   * in the CAPTURE phase on the document, before PromptArea's own `onInput` reads the box.
   */
  useEffect(() => {
    const handleInput = (event: Event) => {
      const target = event.target;
      if (
        !(target instanceof HTMLElement) ||
        !target.isContentEditable ||
        !containerRef.current?.contains(target)
      ) {
        return;
      }
      keepLinesAsTyped(target);
    };
    document.addEventListener("input", handleInput, true);
    return () => document.removeEventListener("input", handleInput, true);
  }, []);

  /** A paste was just put back in the box, and the caret is owed after it (the effect below). */
  const pasteCaretOwed = useRef(false);

  /**
   * PUT A PASTE BACK IN THE BOX, TO EDIT IT: ChatGPT's "Show in text field". The tile goes and its
   * words are added after whatever the box holds, on a line of their own, with the caret after them.
   */
  const editPastedText = useCallback(
    async (id: string) => {
      const attachment = attachments.find((one) => one.id === id);
      if (!attachment) return;
      const words = await readPastedText(attachment).catch(() => undefined);
      if (words === undefined) {
        setRejected((current) => [
          ...current,
          {
            id: newId(),
            name: attachment.filename ?? "Pasted text",
            reason: PASTE_UNREADABLE_REASON,
          },
        ]);
        return;
      }
      discardAttachment(id);
      setValue((current) =>
        mergeAdjacentTextSegments(
          isSegmentsEmpty(current)
            ? [text(words)]
            : [...current, text("\n"), text(words)],
        ),
      );
      setPasteNotice(PASTE_IN_BOX_NOTICE);
      pasteCaretOwed.current = true;
    },
    [attachments, discardAttachment],
  );

  /*
   * The caret goes after a paste put back in the box, once the box shows it. An effect on `value`,
   * which runs after PromptArea's own redraw of the box from it (a child's effects run first).
   */
  // biome-ignore lint/correctness/useExhaustiveDependencies: `value` is the trigger: the box now shows the paste.
  useEffect(() => {
    if (!pasteCaretOwed.current) return;
    pasteCaretOwed.current = false;
    const editor = promptAreaRef.current;
    if (!editor) return;
    editor.focus();
    editor.setCursorToEnd();
  }, [value]);

  /**
   * What a drop hands over, attached or refused (`takeFiles`): the box's own drop and a drop
   * anywhere on the page it belongs to (`dropArea`) both come here.
   */
  const takeDrop = useCallback(
    (data: DataTransfer | null) => {
      const files = data ? filesOf(data) : [];
      if (files.length === 0) {
        /*
         * A DROP THAT SAID IT CARRIED FILES AND HANDED OVER NONE IS ANSWERED, NOT SWALLOWED.
         *
         * `types` carrying "Files" is the drag announcing files; an empty `files` is the webview
         * failing to produce them (a file from another app it could not read, say). Staging an
         * empty list does nothing, so the person let go of a screenshot over the box that takes
         * screenshots and saw nothing at all, which is the report this exists for. A drag carrying
         * no file (a link, a selection of text) is still nobody's business here, and neither is a
         * box that takes no files, whose `+` the reason would send them to.
         */
        if (canAttach && data?.types.includes("Files")) {
          setRejected((current) => [
            ...current,
            {
              id: newId(),
              name: "Dropped file",
              reason: UNREADABLE_DROP_REASON,
            },
          ]);
        }
        return;
      }
      takeFiles(files);
    },
    [canAttach, takeFiles],
  );
  // For the page's listeners, installed once and read when a file is dragged over or let go.
  const takeDropRef = useRef(takeDrop);
  takeDropRef.current = takeDrop;
  const canAttachRef = useRef(canAttach);
  canAttachRef.current = canAttach;

  const handleDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      /*
       * The hook's `dragOver` flag, put back down.
       *
       * NOTHING DRAWS IT TODAY, AND THIS IS STILL NOT DEAD CODE. `useAttachments` keeps a
       * `dragOver` boolean that its own chat components render a highlight from; this composer
       * does not destructure it and no border or overlay anywhere in `app/src` changes while a
       * file hovers. The comment that used to sit here said a missed drag-leave "would leave the
       * composer looking like a file is still hovering over it", which was describing a highlight
       * that does not exist — a reader chasing that sentence finds nothing.
       *
       * The call stays because the flag is the hook's, not ours: leaving it stuck at `true` after
       * a drop would hand a trap to whoever wires the highlight up, and they would have no reason
       * to suspect the drop path. It costs one function call per drop.
       */
      handleDragLeave(event);
      takeDrop(event.dataTransfer);
    },
    [handleDragLeave, takeDrop],
  );

  /**
   * A FILE LET GO ANYWHERE ON THE PAGE THIS BOX BELONGS TO IS ATTACHED, as Claude's is: "drag and
   * drop the files directly into the chat window". Before, only the box itself took a drop, and the
   * same file let go over the conversation above it was refused without a word by the app-wide
   * guard (`useUnclaimedDropGuard`), which stands down for a drop claimed here.
   *
   * Native listeners on the area, because the area is the caller's element. A drop on the box
   * itself is left to the box's own handlers below, which this listener reaches first (React's
   * run when the event gets to the app's root), so a file is never taken twice. A dialog is drawn
   * outside the area, so a file let go over one is not taken for the conversation behind it.
   */
  useEffect(() => {
    const area = dropArea?.current;
    if (!area) return;
    const ours = (event: globalThis.DragEvent) => {
      if (!event.dataTransfer?.types.includes("Files")) return false;
      const target = event.target as Node | null;
      return !(target && containerRef.current?.contains(target));
    };
    const over = (event: globalThis.DragEvent) => {
      if (!ours(event) || !event.dataTransfer) return;
      event.preventDefault();
      // The cursor says before the person lets go, as the box's own `refuseDragOver` does.
      event.dataTransfer.dropEffect = canAttachRef.current ? "copy" : "none";
    };
    const drop = (event: globalThis.DragEvent) => {
      if (!ours(event)) return;
      event.preventDefault();
      takeDropRef.current(event.dataTransfer);
    };
    area.addEventListener("dragover", over);
    area.addEventListener("drop", drop);
    return () => {
      area.removeEventListener("dragover", over);
      area.removeEventListener("drop", drop);
    };
  }, [dropArea]);

  /**
   * THE DROP THIS COMPOSER CANNOT ACCEPT, CAUGHT ANYWAY — BECAUSE "NOT A DROP TARGET" IS NOT THE
   * SAME THING AS "IGNORES DROPS", AND THE DIFFERENCE IS THE WHOLE APP.
   *
   * An element becomes a drop target only when something calls `preventDefault` on its `dragover`.
   * With no handler at all — which is what `dropZone` used to spread whenever `canAttach` was
   * false — the composer is not a target, `drop` never fires on it, and the browser performs ITS
   * default for a file dropped on a document: it NAVIGATES THE TOP-LEVEL DOCUMENT TO THAT FILE.
   *
   * The comment this replaces called those "drag handlers it would only ignore". Ignoring is the
   * one thing that does not happen. The single-page app unloads and everything held in memory goes
   * with it: the sentence being typed on `/channel/new`, and on a `disabled` channel the entire
   * parked queue — whose own teardown effect in `conversation-view.tsx` never gets to run, because
   * the document is being REPLACED rather than unmounted, so the rows behind those parked messages
   * stay orphaned until the 24-hour sweep. The person sees their raw PNG on a blank page and
   * presses Back.
   *
   * ALWAYS INSTALLED; ONLY THE ACCEPTANCE IS CONDITIONAL. The states that reach here are the ones
   * the `channelId` docblock names (the onboarding poster, the start placeholder, a group), plus
   * every composer that is `disabled`.
   *
   * THE APP-WIDE GUARD NOW EXISTS, AND THIS IS STILL NOT REDUNDANT. `useUnclaimedDropGuard` in
   * `routes/__root.tsx` refuses any drop nobody claimed, which covers the transcript, the sidebar,
   * the page margin and the onboarding poster's `pointer-events-none` composer — every surface a
   * leaf could never reach. It deliberately stands down the moment an event is already
   * `defaultPrevented`, because that is the browser's own signal that something in the tree owns
   * the drop. So the two do not fight, and they do different jobs: the root one can only refuse
   * silently, since it has no idea what the person was aiming at. This one KNOWS, and names the
   * file and the reason in `RejectedFiles`. Deleting it would turn a sentence into silence on the
   * one surface people actually aim files at.
   */
  const refuseDragOver = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    /*
     * `dropEffect = "none"` SO THE CURSOR TELLS THE TRUTH BEFORE THE PERSON LETS GO.
     *
     * `preventDefault` alone leaves the effect at its default, which draws the same copy-badge
     * cursor the working composer draws — so the guard would advertise an acceptance it is about
     * to refuse, and the refusal would then read as a bug rather than as an answer. "none" draws
     * the no-entry cursor and changes nothing else: the element is still a drop target, `drop`
     * still fires on it, and the browser still never gets the file.
     */
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = "none";
    }
  }, []);

  const refuseDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      // FIRST, AND UNCONDITIONALLY. Everything below this line is the explanation; this line is
      // the fix, and no branch of the explanation may be able to skip it.
      event.preventDefault();
      // A dragged link, a selection of text, a drag carrying no file: refused above (a dropped
      // URL navigates just as a dropped file does) and named nowhere, since there is no file to
      // name. `takeDrop` says nothing for those in a box that takes no files.
      takeDrop(event.dataTransfer ?? null);
    },
    [takeDrop],
  );

  const handlePickedFiles = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const picked = Array.from(event.target.files ?? []);
      // Emptied so that picking the same file again still fires a change event: a file refused by
      // the screen above is a file somebody may well pick a second time by mistake, and an input
      // still holding it would silently do nothing.
      event.target.value = "";
      void stageFiles(picked);
    },
    [stageFiles],
  );

  /*
   * The `File` behind each uploading tile, read for every attachment in the order the SDK added
   * them (which is what `fileOf` matches on), so a tile sent in parts shows how far it has got.
   */
  const uploadingFiles = useMemo(
    () =>
      new Map(
        attachments.map((attachment) => [attachment.id, fileOf(attachment)]),
      ),
    [attachments, fileOf],
  );

  /**
   * PromptArea already draws an attachment strip, so these map onto its props rather than adding a
   * second one. An upload in flight has no preview to show — its placeholder source is an empty
   * string until `onUpload` answers — which is what `loading` covers.
   *
   * SPLIT ON WHAT THE FILE IS, NOT ON WHAT THE BROWSER CALLED IT — the same correction the send
   * path (`toAttachmentPart` in `channel-chat.tsx`) and the parked tiles (`parkedTiles` in
   * `chat-transcript.tsx`) already made, through the same shared `attachmentModality`.
   *
   * `attachment.type` is the SDK's modality, and the SDK derives it from `file.type`: the
   * browser's guess from a file extension, made before anything read a byte. A screenshot dragged
   * out of an app that names it `application/octet-stream` was drawn here as a grey file card and
   * then turned into a thumbnail the instant it was parked or sent — the same file, three
   * surfaces, two answers, and the tile visibly changing shape at the moment of sending. The other
   * direction is worse: a text file the browser calls `image/png` was handed to an `<img>` that
   * can never render it, which is a broken-image icon where a filename should be.
   *
   * ONLY A `url` SOURCE'S `mimeType` IS EVIDENCE, which is why the narrowing below is not
   * defensive noise. A `data` source's `mimeType` is `file.type` — the very claim being refused,
   * wearing the name of an answer — and only a `url` source has been past the server, which sniffs
   * the bytes. `attachmentModality` falls back to the declared type when there is nothing
   * corroborated, so an attachment still uploading is drawn exactly as it used to be and settles
   * onto the truth when the server answers. That settle is the one visible cost: a mislabelled
   * screenshot spends its upload as a file card. The alternative is holding every tile back until
   * the answer, which would make every ordinary attachment feel slower to spare a rare one a
   * flicker.
   */
  const images = useMemo(
    () =>
      staged.filter(drawnAsPicture).map((attachment) => ({
        id: attachment.id,
        uploadingFile: uploadingFiles.get(attachment.id),
        // Where the tile loads the picture from. While it uploads that is the browser's own
        // preview; once the server has it, the upload answers with the form a sent message
        // stores, and the file is read from the API's address for it.
        // A picture uploaded from this tab is drawn from the file here, not fetched back.
        url:
          previewUrlOf(attachment) ??
          attachmentAddress(attachment.source.value),
        alt: attachment.filename,
        loading: attachment.status === "uploading",
        // What the tile says the file is, if the browser cannot draw the picture.
        name: attachment.filename,
        size: attachment.size,
        ...(attachment.source.type === "url" && attachment.source.mimeType
          ? { mimeType: attachment.source.mimeType }
          : {}),
      })),
    [staged, uploadingFiles],
  );

  /**
   * `mimeType` is what the tile's icon is drawn from: the type the server found once it has the
   * bytes, the browser's claim until then (the same order `mayBeReadAsText` reads them in), so an
   * Excel workbook shows a spreadsheet icon from the moment it is picked.
   *
   * The complement of `images` above, and it has to be read as one: whatever is not an image is a
   * card, so both halves must ask the same question of the same field or an attachment lands in
   * both strips or in neither.
   */
  const files = useMemo(
    () =>
      staged
        .filter((attachment) => !drawnAsPicture(attachment))
        .map((attachment) => ({
          id: attachment.id,
          name: attachment.filename ?? "Attachment",
          size: attachment.size,
          mimeType: stagedMimeType(attachment),
          loading: attachment.status === "uploading",
          uploadingFile: uploadingFiles.get(attachment.id),
          // A long paste: pressing its tile puts it back in the box to edit (`editPastedText`).
          pasted: isPastedText(attachment),
          /*
           * Warned, never refused. The server accepts the whole file and the
           * model reads its first MAX_EXTRACTED_CHARACTERS; mayBeTruncatedForModel
           * is exact in the safe direction (N bytes decode to at most N chars),
           * so a file at or under the ceiling cannot be cut. ONLY WHAT MAY BE
           * TEXT: a file OpenBot keeps as a download (a zip) is never read at all,
           * so "may be cut" would be false about it. Before the server has sniffed
           * a file, the browser's type decides (`mayBeReadAsText`); after, the
           * server's type does (the strip re-renders off the url source).
           *
           * THE FILTER IS THE ONLY IMAGE TEST, DELIBERATELY. `attachment.type` is
           * the browser's claim, fixed at pick time and never revised; the filter
           * runs `stagedModality`, which prefers what the server sniffed. Testing
           * both would not narrow this to text, it would only subtract: a file the
           * browser called a PNG and the server read as text lands in this strip,
           * goes down the extraction path, and is exactly the one that gets cut.
           */
          /*
           * NOT FOR A DOCUMENT. A PDF's bytes are mostly fonts and layout, and an Office file's are
           * compressed, so its size says nothing about how many characters of text it holds, and a
           * one-page invoice would be warned about.
           *
           * AND NOT ON A SERVER WHOSE BOTS READ THE WHOLE FILE (`attachmentsReadWhole`). The Bot is
           * shown the first part with the message and reads the rest page by page when it needs it,
           * so the file is not cut and a warning saying it may be would be wrong.
           */
          mayTruncate:
            !readsWhole &&
            attachment.status !== "uploading" &&
            attachment.size !== undefined &&
            mayBeReadAsText(attachment) &&
            mayBeTruncatedForModel(attachment.size),
        })),
    [staged, readsWhole, uploadingFiles],
  );

  const isBusy = pending || isSubmitting;
  /*
   * What this conversation's box is still sending, for the rest of the screen (`outgoing.ts`): a Send
   * not yet a message, and files still uploading. Hand back waits on both.
   */
  const uploadingCount = staged.filter(
    (attachment) => attachment.status === "uploading",
  ).length;
  useEffect(() => {
    if (channelId === undefined) return;
    setOutgoingIn(channelId, {
      sending: isSubmitting,
      uploading: uploadingCount,
    });
  }, [channelId, isSubmitting, uploadingCount]);
  useEffect(() => {
    if (channelId === undefined) return;
    return () => setOutgoingIn(channelId, { sending: false, uploading: 0 });
  }, [channelId]);
  /*
   * THE TRIGGERS ARE BUILT ONCE, AND READ THE ROSTER AND THE SKILLS AS THEY ARE WHEN SOMEBODY
   * SEARCHES.
   *
   * PromptArea writes `value` back into the box from an effect whose dependencies include the
   * triggers and `onChange`, and it compares `value` with the last words it saw typed, not with the
   * last `value`. So a new triggers array re-runs that effect with the `value` of the render that
   * made it. Callers pass `agents` as a new array on every render (`toAgentOptions(...)` inline),
   * and a group's box and a routine's pass `commands={[]}`, and a conversation renders again for
   * every word of a Bot's answer as it streams in. A render that is not urgent runs its effects
   * later. A key pressed in that gap is not in that render's `value`: the effect draws the box
   * again with the words from before the key, and the key's own render draws the letter back with
   * the caret in front of it. So the next letters went in front of it ("sectin … directo"), and in
   * an empty box the whole message went before its first letter ("o with the ledger direction, but
   * warmerG"). Triggers that do not change never re-run that effect, so only a new `value` writes
   * the box.
   */
  const agentsRef = useRef(agents);
  agentsRef.current = agents;
  const commandsRef = useRef(commands);
  commandsRef.current = commands;
  const severalAgentsRef = useRef(severalAgents);
  severalAgentsRef.current = severalAgents;
  // The `@` list is headed with the @'s own words where the new design draws the @ (`.pickHead`).
  const mentionHeadingRef = useRef<string | undefined>(undefined);
  mentionHeadingRef.current = mentionButton ? mentionLabel : undefined;
  const [triggers] = useState(() =>
    buildTriggers({
      agents: () => agentsRef.current,
      commands: () => commandsRef.current,
      mentionHeading: () => mentionHeadingRef.current,
      // The new design's @ offers every usable Bot: an empty list means none matched.
      ...(mentionButton ? { mentionEmpty: "No Bots match" } : {}),
    }),
  );
  const draft = useMemo(
    () =>
      lockedTo(toDraft(withoutLocked(value, lockedAgent), staged), lockedAgent),
    [lockedAgent, staged, value],
  );
  // A Bot named with `@` (or the locked one), else the one the words speak to by name, if asked.
  const addressed = draft.agentId ?? addressedByWords?.(draft.text) ?? null;
  const onAddressedChangeRef = useRef(onAddressedChange);
  onAddressedChangeRef.current = onAddressedChange;
  useEffect(() => {
    onAddressedChangeRef.current?.(addressed);
  }, [addressed]);
  // Every Bot tagged with `@`, picked or typed, in the order tagged: what a main chat's line above the
  // box reads (`taggedBotIds`, the rule the server reads a sent message by).
  const tagged = taggedBotIds(draft, agents ?? []).join(" ");
  const onTaggedChangeRef = useRef(onTaggedChange);
  onTaggedChangeRef.current = onTaggedChange;
  useEffect(() => {
    onTaggedChangeRef.current?.(tagged === "" ? [] : tagged.split(" "));
  }, [tagged]);
  /** What the editor shows: the words, started by the locked Bot's chip wherever it went. */
  const shownValue = useMemo(
    () => withLocked(value, lockedAgent),
    [lockedAgent, value],
  );

  /**
   * MORE FILES ON THIS STRIP THAN ONE MESSAGE MAY CARRY — a state the screening is supposed to make
   * unreachable, and does not.
   *
   * HOW THE STRIP GETS HERE. `sending` hides an outgoing message's attachments from `staged`, and
   * `stagedCount` resyncs off `staged`, so while a send is out the client-side count reads zero and
   * a second full batch is accepted behind the first. That is deliberate and right for a send that
   * lands: those files belong to the message that went, not to the one being built now. It is only
   * wrong when the send FAILS, because the `finally` then hands the first batch back — onto a strip
   * that has since filled up — and one draft is holding two messages' worth of files.
   *
   * WHY THE CAP AND NOT `canSendDraft`. That function asks about upload status and emptiness, which
   * are facts about each attachment; this is a fact about the draft as a whole, and it belongs
   * beside the other thing the composer knows and the draft model does not — see `stageFiles`,
   * which screens against the same number.
   *
   * NOTHING IS DROPPED TO RESOLVE IT, and that is the whole reason this is a gate rather than a
   * slice. Trimming the strip back to the cap would delete files somebody picked, on a path they
   * did not ask for, with the rows behind them released behind their back — which is verbatim the
   * failure every other release in this file exists to avoid. So every chip stays, every one is
   * removable by hand, and Send says no with a sentence naming the limit until it is.
   */
  const tooManyStaged = overCap(draft);

  // The words last seen, so a change that only moves the caret or a chip is not typing.
  const typedText = useRef(toDraft(value).text);
  const typingRef = useRef(onTyping);
  typingRef.current = onTyping;
  const hintEditRef = useRef(hint?.onEdit);
  hintEditRef.current = hint?.onEdit;
  const handleChange = useCallback(
    (next: Segment[]) => {
      // Typing while live dictation listens stops it at once and keeps the box as it is: the
      // recognizer's later words would otherwise write over what was just typed.
      dictation.live.session.release();
      const { segments, actions } = applyCommandChips(
        enforceSingleAgent(next, { several: severalAgentsRef.current }),
        commandsRef.current,
      );
      setValue(segments);
      const typed = toDraft(segments).text;
      if (typed !== typedText.current) {
        typedText.current = typed;
        if (typed.trim() !== "") typingRef.current?.();
        // The person changed the words: a hint about the words that were held no longer applies.
        hintEditRef.current?.();
      }
      // Run after the commit so an action that navigates or opens a panel is not fighting the
      // editor's own state update for the same tick.
      for (const action of actions) {
        action();
      }
    },
    // Not `commands`: this is PromptArea's `onChange`, and a new one re-runs the same effect the
    // triggers above are kept still for.
    [dictation.live.session],
  );

  /**
   * RETURN ON A TOUCH KEYBOARD STARTS A NEW LINE, AND ONLY THE SEND BUTTON SENDS.
   *
   * On a phone, Return sits under Backspace and is pressed for a new line as often as for anything
   * else, so a message went half-written. On a touch keyboard `submitOnEnter` is off, so Return
   * types a line break and Send is the one way to send. A computer keeps Enter to send and
   * Shift+Enter for a new line.
   *
   * AND A SENT MESSAGE DROPS THE KEYBOARD. On a phone the keyboard covers half the screen, and the
   * answer is what the person wants to see next, so once a message goes the box lets go of the
   * caret, the one thing a page can do to put a phone's keyboard away. A computer keeps the caret
   * in the box, to type the next message straight away. Asked of the same pointer as Return.
   */
  const touchTyping = useTouchTyping();

  /**
   * The single submit path for Enter, the send button, and the form.
   *
   * `submitInFlight` is a ref rather than `isSubmitting` because a second Enter can land before
   * React has re-rendered with the new state, which would send the message twice.
   */
  const submitDraft = useCallback(
    async (segments: Segment[]) => {
      // Enter while live dictation listens stops it and keeps the words in the box. It never
      // sends: the person reads what was heard first, and the next Enter sends it. Asked before
      // anything else, so an empty box still stops listening.
      if (dictation.live.session.active) {
        void dictation.live.session.stop();
        return;
      }
      // `canSendDraft` rather than `isEmpty`: a screenshot with no words is a message, and an
      // upload still in flight is not one yet, whatever is typed alongside it.
      //
      // `overCap` is asked here as well as at the button, and not only there: Enter reaches this
      // function through prompt-area's own `onSubmit`, which has never looked at `canSend`. A gate
      // drawn on the button alone would refuse the press and accept the keystroke.
      // In the new design a Bot picked from the @ list is sent by its id (`botTags`).
      const submitted = lockedTo(
        toDraft(withoutLocked(segments, lockedAgent), staged, {
          botTags: redesign,
        }),
        lockedAgent,
      );
      if (
        !canSendDraft(submitted) ||
        overCap(submitted) ||
        disabled ||
        dictation.session.getSnapshot().phase !== "idle"
      ) {
        return;
      }

      // Bots can't run until a card is added: the dialog says why, and every word stays where it
      // was typed, so the message goes with one press once the card is there.
      if (stopIfNeedsCard()) return;

      // Before anything is cleared or parked: a held send keeps every word where it was typed.
      if (onSendHeld) {
        onSendHeld();
        return;
      }

      /*
       * HELD FOR A REQUEST WAITING HERE, BUSY OR NOT (the design's R50): a message that only agrees
       * is never sent and never queued. Queued while the Bot's run waited on an approval, a "yes"
       * went out as a message once the approval was decided (staging, 1 Jan 2027). The words stay,
       * the keyboard stays, and the request comes forward.
       */
      if (holdsForRequest?.(submitted)) return;

      // The message is going, sent or parked: on a touch keyboard the box lets go of the caret, so
      // the keyboard drops and the answer has the screen. See `touchTyping` above.
      if (touchTyping) {
        promptAreaRef.current?.blur();
        /*
         * The selection goes too, or the box takes the caret straight back. Tapping Send moves
         * focus but leaves the selection in the box, and when the box empties, prompt-area puts the
         * caret back where that selection was. In Chromium a selection placed inside an editable
         * element focuses it, and the keyboard comes back up.
         */
        const selection = window.getSelection();
        if (
          selection?.anchorNode &&
          containerRef.current?.contains(selection.anchorNode)
        ) {
          selection.removeAllRanges();
        }
        // A caret owed from dictation, whose words this is sending, is owed no longer.
        wantsFocus.current = false;
      }

      /*
       * A TURN IS IN FLIGHT, AND THIS IS THE FORK THE WHOLE AFFORDANCE HANGS ON.
       *
       * With somewhere to park it the message goes there and the box empties, so the person sees
       * their words land. Without, we are back to refusing, which is what every caller that does
       * not queue still gets.
       *
       * It returns before `submitInFlight` and `isSubmitting` are touched on purpose. Those guard
       * one send from starting twice; a send here is held open for the length of the whole run, so
       * borrowing them for a parked message would let the first turn lock out every correction
       * typed while it worked — the exact thing this exists to allow.
       */
      if (isBusy) {
        if (!onQueue) {
          return;
        }
        setValue([]);
        dismissRejections();
        // Taken off the composer as the message is parked, so the strip empties with the words
        // rather than leaving the files looking like they are still to be sent. Only these —
        // `consumeAttachments()` takes every `ready` attachment, including ones a send already
        // in flight is riding, and that send's own `finally` still needs them to hand back if it
        // fails. `submitted.attachments` is `staged`, which already excludes those.
        //
        // Released BEFORE the chips go, and this order is not cosmetic: the parked message owns
        // these rows now and will send them later, so the reconciler must be told before it sees
        // the chips disappear — otherwise it reads a queued message's attachments as abandoned and
        // deletes the rows out from under it.
        releaseStagedRows(submitted.attachments);
        for (const attachment of submitted.attachments) {
          removeAttachment(attachment.id);
        }
        onQueue(submitted);
        return;
      }

      if (submitInFlight.current || !onSubmit) {
        return;
      }

      // What the last failed Send put back and could not save goes in this message, as the person left it.
      if (putBackPending.current && channelId)
        sendsInstead(channelId, putBackPending.current.id);
      putBackPending.current = null;
      submitInFlight.current = true;
      setIsSubmitting(true);
      // Clear optimistically; restore if the send fails before becoming a message.
      setValue([]);
      /*
       * The refusals go with them, and do NOT come back if the send fails. They are about files
       * that never made it onto this message, so the words being restored has nothing to do with
       * them; putting them back would be an old complaint reappearing next to a new attempt.
       */
      dismissRejections();
      // The strip is cleared optimistically too, but by hiding rather than by consuming: these
      // ids leave the composer now, so nothing on screen can send them a second time, and the
      // `finally` below is what decides whether they come back.
      const riding = submitted.attachments.map((attachment) => attachment.id);
      setSending(riding);
      try {
        await onSubmit(submitted);
        // Only once the send has become a message, and only the ones that rode on it —
        // `consumeAttachments()` would also swallow anything attached while the run was in
        // flight, which belongs to the next message and has never been sent.
        //
        // Released first, for the reason the queue branch above gives: the message carries these
        // rows now, and a reconciler that saw the chips go without being told would delete
        // attachments that have just been sent.
        releaseStagedRows(submitted.attachments);
        for (const id of riding) {
          removeAttachment(id);
        }
      } catch (error) {
        /*
         * A FILE THE SERVER REFUSED DOES NOT COME BACK WITH THE DRAFT. Only a held composer's Send
         * uploads (`uploadHeldFiles`); the server's sentence naming the file is the failure the
         * screen shows, and on the strip it would only be refused again by the next Send.
         */
        for (const id of refusedHeldAttachments(error)) removeAttachment(id);
        /*
         * RECORDED UNDER THE MESSAGE'S ID, WHEN IT GOT ONE (`sentUnderOf`). A page going away sees its
         * Send fail though the server may have the message; the next page takes these words out of
         * the box again if the thread has it, and the box is as this left it (`takeBackDelivered`).
         */
        const sentAs = sentUnderOf(error);
        const refused = new Set(refusedHeldAttachments(error));
        const sent: Omit<PutBack, "whole" | "between"> | null = sentAs
          ? {
              id: sentAs,
              words: segmentsToPlainText(segments),
              files: submitted.attachments.flatMap((attachment) => {
                const rowId = stagedRowId(attachment);
                return rowId === undefined || refused.has(attachment.id)
                  ? []
                  : [rowId];
              }),
            }
          : null;
        /*
         * THE WORDS COME BACK IN FRONT OF WHATEVER ARRIVED WHILE THE SEND WAS OUT, NOT OVER IT.
         *
         * The editor is never disabled mid-turn, and that is deliberate — it is how a correction
         * gets typed at a Bot that is already working. So by the time a send fails the box may well
         * hold something newer than the message that failed. `setValue(segments)` wrote straight
         * over it: the failed message came back and the sentence typed after it was gone, with
         * nothing said about either. Both are somebody's words, so neither may be dropped; the
         * restored ones go ahead of the newer ones and the person edits the join.
         */
        /*
         * To the box open under this one's saved draft, which may not be this one any more: the box
         * can be drawn again while the send is out, and the words went with the box that pressed
         * Send (`putBackFailedSend`). An attachment-only message has no words to restore, and putting
         * an empty segment list back would clear a box somebody has since typed into.
         */
        const takenElsewhere = putBackFailedSend(
          savedKey,
          segments,
          sent,
          (failed, sending) => {
            putBackPending.current = sending;
            setValue((current) => wordsAhead(failed, current));
          },
        );
        // No box on screen took them: nothing here saves them, so the copy is the next opening's.
        if (!takenElsewhere && !open.current && sentAs && channelId)
          leaveUnsent(channelId, sentAs);
        /*
         * NOT RETHROWN, AND THE RETHROW THIS REPLACES REACHED NOTHING.
         *
         * `submitDraft` has exactly two callers: `handleFormSubmit`, which does
         * `void submitDraft(value)`, and PromptArea's `onSubmit`, which calls it and ignores the
         * promise. Neither awaits and neither catches, so every failed send became an unhandled
         * rejection — and in this repository's test runner, a failure attributed to whichever test
         * happened to be running when it surfaced, which is why two composer suites carry notes
         * saying a failed send could not be driven from them at all.
         *
         * Nothing is hidden by stopping. The caller is the half that knows what went wrong and it
         * already reports it: `conversation-view.tsx` shows a failed turn through its own notice,
         * and its drain path catches this same rejection under a comment saying the composer's
         * throw exists only so the composer can put the words back. Putting the words back is what
         * this catch does, so there is nothing left for the throw to carry.
         */
      } finally {
        // Handed back to the composer either way: on success they are already gone from the
        // hook's own state, and on failure this is what puts the chips back beside the restored
        // words rather than leaving somebody to re-pick files that are still staged server-side.
        setSending([]);
        submitInFlight.current = false;
        setIsSubmitting(false);
        // Asked for here, performed in the effect below, which runs after the commit that clears
        // `isSubmitting` and so after the render the caret would otherwise be placed against.
        // Not on a touch keyboard: the caret back would bring the keyboard back over the answer.
        if (!touchTyping) wantsFocus.current = true;
      }
    },
    [
      channelId,
      disabled,
      dictation.session,
      dictation.live.session,
      dismissRejections,
      holdsForRequest,
      isBusy,
      lockedAgent,
      onQueue,
      onSendHeld,
      onSubmit,
      redesign,
      releaseStagedRows,
      removeAttachment,
      savedKey,
      staged,
      touchTyping,
    ],
  );

  /*
   * WORDS HELD FOR A REQUEST COME BACK HERE (`putHeldWordsInBox`, put-back.ts): a queued "yes" the
   * page held as the Bot's turn ended, when a request waited. Ahead of anything typed since, as a
   * failed send's words come back; once, if the box already begins with them.
   */
  useEffect(() => {
    if (channelId === undefined) return;
    return listenForHeldWords(channelId, (words, sentAs) => {
      const held = words.trim();
      if (!held) return;
      // Saved with the draft below, which settles the kept copy of the send they were held from.
      if (sentAs)
        putBackPending.current = { id: sentAs, words: held, files: [] };
      setValue((current) => {
        if (isSegmentsEmpty(current)) return [text(held)];
        if (segmentsToPlainText(current).trimStart().startsWith(held))
          return current;
        return mergeAdjacentTextSegments([text(held), text(" "), ...current]);
      });
      if (!touchTyping) wantsFocus.current = true;
    });
  }, [channelId, touchTyping]);

  /*
   * A FAILED SEND'S WORDS COME BACK TO THE BOX OPEN NOW (`putBackFailedSend`, put-back.ts): this box,
   * or one drawn again under the same saved draft while the send was out.
   */
  useEffect(() => {
    if (!savedKey) return;
    return listenForFailedSend<Omit<PutBack, "whole" | "between">>(
      savedKey,
      (failed, sent) => {
        // Saved with the draft (the effect above), which settles the send's kept copy then.
        putBackPending.current = sent;
        setValue((current) => wordsAhead(failed, current));
        if (!touchTyping) wantsFocus.current = true;
      },
    );
  }, [savedKey, touchTyping]);

  // Submit after the transcript has been committed to the latest draft. The ref is consumed
  // before invoking the normal send path, so rerenders and StrictMode cannot submit twice.
  useEffect(() => {
    if (!sendDictatedDraft.current) return;
    sendDictatedDraft.current = false;
    void submitDraft(value);
  }, [value, submitDraft]);

  /*
   * WORDS A PRESS ASKED TO SEND AS THIS CONVERSATION OPENS ("Start task", `send-on-open.ts`). Taken
   * once the box knows what it holds (its saved draft's files back), and taken as read, so a remount
   * finds nothing. The words go in the box first, so a Send that doesn't go (a card needed, a send
   * refused) leaves them there to send again. A box holding a draft keeps it: the words go ahead of
   * it, unsent.
   */
  const boxReady = draftRestored || !savedKey || !canAttach;
  /**
   * How many files the message asked to send on open put on the strip, while it waits for them to
   * upload; null when none is waiting. Its effect below sends it once they are all up.
   */
  const sendOnceStaged = useRef<number | null>(null);
  const [stagedForSend, setStagedForSend] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: taken once the box is ready; what it holds is read then, not watched.
  useEffect(() => {
    if (channelId === undefined || !boxReady || disabled) return;
    const asked = takeSendOnOpen(channelId);
    if (asked === undefined) return;
    const words = asked.words ? [text(asked.words)] : [];
    const files = asked.files.length > 0 && canAttach ? asked.files : [];
    if (!isSegmentsEmpty(value) || staged.length > 0) {
      if (words.length > 0)
        setValue((current) =>
          mergeAdjacentTextSegments([...words, text(" "), ...current]),
        );
      if (files.length > 0) void stageFiles(files);
      return;
    }
    setValue(words);
    if (files.length === 0) {
      void submitDraft(words);
      return;
    }
    void stageFiles(files).then(() => {
      sendOnceStaged.current = files.length;
      setStagedForSend((count) => count + 1);
    });
  }, [channelId, boxReady, disabled]);
  /*
   * THE FILES ARE UP: THE MESSAGE GOES. Sent as the box's own Send, once nothing is being screened or
   * uploaded. A file the box refused, or one that failed to upload, leaves the message in the box
   * with the reason beside it, unsent, as a pick by hand would.
   */
  // biome-ignore lint/correctness/useExhaustiveDependencies: `stagedForSend` is the tick that asks again once staging (a ref) is done.
  useEffect(() => {
    const expected = sendOnceStaged.current;
    if (expected === null || staging.current > 0) return;
    if (staged.some((attachment) => attachment.status === "uploading")) return;
    sendOnceStaged.current = null;
    if (staged.length < expected) return;
    void submitDraft(value);
  }, [staged, value, stagedForSend, submitDraft]);
  /*
   * TRY AGAIN ON A MESSAGE THAT WASN'T SENT presses this box's Send (`sendBoxAgain`): its words are
   * back in the box, and they go from here once, as a Send pressed by hand would send them.
   */
  const sendAgainRef = useRef<() => boolean>(() => false);
  sendAgainRef.current = () => {
    if (disabled || (isSegmentsEmpty(value) && staged.length === 0))
      return false;
    void submitDraft(value);
    return true;
  };
  useEffect(() => {
    if (sendAgainKey === undefined) return;
    return listenForSendAgain(sendAgainKey, () => sendAgainRef.current());
  }, [sendAgainKey]);

  /**
   * SEND WHILE LIVE DICTATION LISTENS STOPS IT AND SENDS, IN ONE PRESS.
   *
   * Enter only stops (see `submitDraft`), so the person can read what was heard first. The Send
   * button is the other choice: it stops listening, waits for the recognizer's last words, then sends
   * through `submitDraft` like any other send, with every one of its checks. "waiting" while the last
   * words are on their way, "heard" once they are in. A failure sends nothing, and the notice above
   * the box says why; so does a stop that heard nothing, with nothing else to send.
   */
  const [dictatedSend, setDictatedSend] = useState<"waiting" | "heard" | null>(
    null,
  );
  const sendWhileDictating = () => {
    if (dictatedSend) return;
    // Still asking the system for permission: nothing has been heard, and the box is what goes.
    if (dictation.live.state.phase === "preparing")
      liveLatest.current = valueRef.current;
    setDictatedSend("waiting");
    void dictation.live.session
      .stop()
      .then((heard) => setDictatedSend(heard ? "heard" : null));
  };
  useEffect(() => {
    if (dictatedSend !== "heard") return;
    setDictatedSend(null);
    const segments = liveLatest.current;
    if (!canSendDraft(toDraft(segments, staged))) {
      dictation.live.session.report(NOTHING_HEARD);
      return;
    }
    void submitDraft(segments);
  }, [dictatedSend, dictation.live.session, staged, submitDraft]);

  const wasDictating = useRef(false);
  /**
   * Put the caret back the moment the composer can accept it again.
   *
   * Keyed off the editor becoming interactive rather than off the send resolving, so it survives
   * whatever the parent does with `pending` in between — and it runs after the commit, which is the
   * only point at which the element is enabled and focusable.
   *
   * Two different debts, and only one of them recurs. A finished send owes the caret back every
   * time. `autoFocus` owes it exactly once, at the start: it used to be re-owed on every
   * disabled/busy transition, so every completed turn stole the caret back from wherever the person
   * had moved it, and a composer that had never been sent from would grab focus mid-conversation.
   */
  // The head's Call waits while dictation is on ("Finish dictation to call"), and is free once it ends.
  const reportDictating = voiceCall?.onDictating;
  useEffect(() => {
    reportDictating?.(dictation.busy);
  }, [reportDictating, dictation.busy]);
  useEffect(() => () => reportDictating?.(false), [reportDictating]);
  useEffect(() => {
    if (wasDictating.current && !dictation.busy) wantsFocus.current = true;
    wasDictating.current = dictation.busy;
    // Dictation that ended by sending its words, on a touch keyboard: the send let go of the caret
    // to drop the keyboard, and taking it back here would raise it again over the answer.
    if (touchTyping && submitInFlight.current) {
      wantsFocus.current = false;
      return;
    }
    if (disabled || isBusy || dictation.busy) {
      return;
    }
    const owed = wantsFocus.current || (autoFocus && !claimedAutoFocus.current);
    if (!owed) {
      return;
    }
    wantsFocus.current = false;
    claimedAutoFocus.current = true;
    const editor = promptAreaRef.current;
    if (!editor) return;
    /*
     * Focus alone puts the caret at the START of an editable element that has no selection in it, and
     * a recording's words, or a draft kept from before, then had the caret in front of them. The
     * caret goes after the words dictation just wrote, or else stays where the person left it in the
     * box, or else goes to the end.
     */
    const placed = editor.getSelection() !== null;
    editor.focus();
    if (!payDictationCaret(valueRef.current) && !placed)
      editor.setCursorToEnd();
  }, [
    autoFocus,
    disabled,
    isBusy,
    dictation.busy,
    touchTyping,
    payDictationCaret,
  ]);

  /*
   * THE CARET GOES ON TO THE BOX THAT TAKES THIS ONE'S PLACE. A message sent from home opens the
   * placeholder (`/start`) and then the conversation, each with a box of its own, and the
   * caret was left behind with the box it was in: somebody who kept typing typed into nothing until
   * they clicked the new box. ChatGPT keeps the caret in its box from the first message on, and
   * moves typing done outside it into it. So a box that goes while it has the caret hands it on, and
   * the next box to open takes it, busy or not, unless the person has put it somewhere else since.
   */
  useLayoutEffect(
    () => () => {
      const active = document.activeElement;
      if (active && containerRef.current?.contains(active)) handCaretOn();
    },
    [],
  );
  /*
   * Asked once the commit is done, not as the box is drawn: the box it replaces is drawn away in
   * that same commit, after this one was drawn, and only then says it had the caret.
   */
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as the box opens.
  useEffect(() => {
    if (!takeHandedCaret() || disabled) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const editor = promptAreaRef.current;
    if (!editor) return;
    claimedAutoFocus.current = true;
    editor.focus();
    editor.setCursorToEnd();
  }, []);

  /**
   * Live dictation's words land while the box has the caret: each one leaves it after the last word.
   * A box the person has left keeps its words and does not take the caret back.
   */
  useEffect(() => {
    const active = document.activeElement;
    const focused =
      active instanceof HTMLElement &&
      active.isContentEditable &&
      containerRef.current?.contains(active) === true;
    if (focused && !dictation.busy) payDictationCaret(value);
  }, [value, dictation.busy, payDictationCaret]);

  /** The Send button: the one way into the form's submit. Enter goes to `submitDraft` directly. */
  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (dictation.live.session.active) {
      sendWhileDictating();
      return;
    }
    void submitDraft(value);
  };

  /**
   * Runs before prompt-area's own keys, which skip any key this prevents.
   *
   * On a touch keyboard: Cmd or Ctrl+Enter still sends, for an iPad with a keyboard attached, and
   * Return while live dictation listens still stops it, as Enter does on a computer.
   *
   * On a computer: the Enter that confirms a character an input method is composing never sends.
   * prompt-area skips an Enter marked `isComposing`, which is how Chromium sends it. WebKit sends
   * it after `compositionend`, unmarked and with the key code 229, and that one sent the message.
   */
  const handleEditorKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    if (touchTyping) {
      if (event.metaKey || event.ctrlKey || dictation.live.session.active) {
        event.preventDefault();
        void submitDraft(value);
      }
      return;
    }
    if (event.keyCode === 229) event.preventDefault();
  };

  /**
   * There is a turn in flight and somewhere to park what is being typed.
   *
   * Not the same question as "is anything typed" — an empty composer mid-turn can queue nothing,
   * and the button it wants is Stop.
   */
  const canQueue = Boolean(onQueue) && isBusy && !disabled;
  /**
   * There is a message here to send or to park.
   *
   * `canSendDraft` rather than a local "is anything typed": it is the half of this answer that
   * knows about attachments — an image on its own is a message, and one still uploading is not
   * one yet. Both buttons read it, so Send and Queue can never disagree about whether there is
   * anything to do.
   */
  const sendable = canSendDraft(draft) && !tooManyStaged;
  /** Something to send, mid-turn, with a queue to put it in. */
  const parking = canQueue && sendable;
  /*
   * Live dictation does not turn Send off: the words are in the box as they are heard, and Send stops
   * listening and sends them (`sendWhileDictating`). A recording does, because the box is hidden and
   * its own controls have their own send.
   */
  const canSend =
    !disabled && !dictation.busy && sendable && (!isBusy || canQueue);
  /**
   * Live dictation began from the microphone: the caret goes to the box, where Enter stops it, at the
   * point the words will be written (where the person left it, or the end).
   */
  const focusForDictation = useCallback(() => {
    const editor = promptAreaRef.current;
    if (!editor) return;
    editor.focus();
    const at = dictationPointIn(dictationPoint.current, valueRef.current);
    if (at === null) editor.setCursorToEnd();
    else editor.setCursorPosition(at);
  }, []);
  /** The caret, where the person left it in the box, or after the words when it was never there. */
  const takeCaret = () => {
    const editor = promptAreaRef.current;
    if (!editor) return null;
    const placed = editor.getSelection() !== null;
    editor.focus();
    if (!placed) editor.setCursorToEnd();
    return editor;
  };
  /*
   * THE WHOLE BOX TAKES THE CARET, not only its lines of text. The frame a person sees is more than
   * twice as tall as the editor in it, and a press on the rest of it (the padding, the row of
   * controls) took the caret out of the box: no cursor, though typing still wrote there
   * (`type-to-focus.ts`). shadcn's InputGroup does the same for an input and what is around it. On
   * the press, and prevented, so a caret already in the box never leaves it. A control keeps its own
   * press, and so does a menu drawn elsewhere on the page, whose events React sends here too.
   */
  const handleSurfaceMouseDown = (event: MouseEvent<HTMLDivElement>) => {
    if (event.button !== 0 || event.defaultPrevented) return;
    if (disabled || dictation.busy) return;
    const surface = event.currentTarget;
    const pressed = event.target;
    if (!(pressed instanceof Element) || !surface.contains(pressed)) return;
    const control = pressed.closest(PRESSED_FOR_ITSELF);
    if (control && surface.contains(control)) return;
    event.preventDefault();
    takeCaret();
  };
  /*
   * The box of a conversation or of Home is where the new design's "Skip to composer" goes
   * (redesign-shell/skip-links.tsx), while it takes words, as the design offers it (`#message:enabled`).
   */
  useSkipTarget(
    "composer",
    takesPageTyping === true && !disabled && !dictation.busy,
    () => takeCaret(),
  );
  /*
   * A BOT MENTIONED FROM A SUBTHREAD'S PARTICIPANTS ("Mention in this subthread"): its chip goes at the
   * end of what is written, with a space after it and the caret there, as picking it from the @ list
   * does (the design's `putDraft('@'+name+' ')`). A chip, not typed words, so the message names that
   * Bot by its id whatever it is called. It goes through the box's own change, so every rule a pick
   * meets (one Bot where only one may be named) is met here too. Only a box with an @ takes one.
   */
  const mentionBot = (bot: MentionedBot) => {
    if (disabled || dictation.busy) return false;
    const last = value.at(-1);
    const spaced =
      isSegmentsEmpty(value) ||
      (last?.type === "text" && /\s$/.test(last.text));
    handleChange(
      mergeAdjacentTextSegments([
        ...value,
        ...(spaced ? [] : [text(" ")]),
        chip({ trigger: AGENT_TRIGGER, value: bot.id, displayText: bot.name }),
        text(" "),
      ]),
    );
    // The caret goes after it once the box shows it (the effect on `value` that places a paste's).
    pasteCaretOwed.current = true;
    return true;
  };
  /*
   * A KEY TYPED ANYWHERE ON THE PAGE, WITH THE CARET IN NOTHING, IS WRITTEN HERE (`type-to-focus.ts`).
   * The caret goes where the person left it in the box, or after the words when it was never there,
   * as `wantsFocus` puts it back; then the character is written at it. Not while the box can't be
   * written in: turned off, or hidden behind a recording.
   */
  useTypeToFocus(
    takesPageTyping && !disabled && !dictation.busy,
    (character) => {
      const editor = takeCaret();
      if (!editor) return false;
      if (!writeAtCaret(character)) editor.appendText(character);
      return true;
    },
    /*
     * QUOTE REPLY puts the quote at the end of the draft, on a line of its own when there is already
     * something written, and leaves the caret after it for the answer: what the design's `putDraft`
     * does, and where Slack and Teams put a quoted message.
     */
    (quote) => {
      const editor = promptAreaRef.current;
      if (!editor) return false;
      editor.focus();
      const written = editor.getPlainText();
      editor.appendText(
        written === "" || written.endsWith("\n") ? quote : `\n${quote}`,
      );
      editor.setCursorToEnd();
      return true;
    },
    /*
     * ATTACH A FILE from the Files panel or a file's preview opens this box's own file picker, as its
     * + does: where the box takes files now.
     */
    canAttach
      ? () => {
          const input = fileInputRef.current;
          if (!input) return false;
          input.click();
          return true;
        }
      : undefined,
    // MENTION IN THIS SUBTHREAD, from its Participants: a box with an @ takes a Bot's chip.
    mentionButton ? mentionBot : undefined,
  );
  /*
   * MENTION SOMEONE writes `@` at the caret, as typing it does, so the mention menu opens on the
   * people and Bots in the conversation: one mention list, however it is reached.
   */
  const writeMention = () => {
    const editor = takeCaret();
    if (!editor) return;
    if (!writeAtCaret("@")) editor.appendText("@");
  };
  const optionRows = mentionButton
    ? [
        ...menuRows,
        {
          id: "mention",
          label: mentionLabel,
          icon: <IconAt />,
          onSelect: writeMention,
        },
      ]
    : menuRows;
  // Not while a recording is drawn in the box's place.
  useUnansweredPress(containerRef, !dictation.busy);
  const placeholder =
    dictation.live.state.phase === "listening"
      ? "Listening…"
      : emptyPlaceholder;
  const canSendRecording =
    !disabled &&
    !tooManyStaged &&
    !draft.attachments.some(
      (attachment) => attachment.status === "uploading",
    ) &&
    (!isBusy || canQueue) &&
    Boolean(onSubmit || onQueue);
  /**
   * Stop is available only once there is a run for it to reach, and it gives way to Send the moment
   * there is something typed to park.
   *
   * `stoppable` rather than `pending`, because a turn is in flight before its run is, and a button
   * that cannot do the thing it names is worse than no button at all.
   *
   * One button, so one of the two has to yield. Send wins because the correction is the thing that
   * cannot wait: park it and the box empties, which brings Stop straight back — so stopping is
   * never more than one press away, and the press before it is the one that saves the sentence.
   * Showing both would be honest and would also put two round buttons in a row on a compact
   * composer that has room for one.
   */
  const canStop =
    Boolean(onStop) &&
    (stoppable ?? pending) &&
    !parking &&
    /*
     * A turn waiting on the person, with none in flight: something typed is a message to send, so
     * Send wins the place. Empty, the place is Stop, as Claude Code's Esc interrupts at any prompt.
     */
    !(waitsOnPerson && !isBusy && sendable);
  const glassFormRef = useRef<HTMLFormElement>(null);
  const fullDraft = useFullDraft(
    glassFormRef,
    onGlass,
    glass === "home",
    draft.isEmpty && draft.attachments.length === 0,
  );
  // One line, never cut: the short "Message…" where the box's own words would wrap.
  const glassPlaceholder = useFittingPlaceholder(
    glassFormRef,
    onGlass,
    placeholder,
  );
  /**
   * The same arrow either way, because it is the same gesture, but a screen reader is told which of
   * the two it is about to do. "Send" on a button that will not send for another minute is a small
   * lie told to exactly the people who cannot see the queue it lands in.
   */
  const sendingAnswer = !parking && answerPrompt?.acceptsDraft(draft);
  const sendLabel = parking
    ? "Queue message"
    : sendingAnswer
      ? "Send answer"
      : "Send message";
  // Where the conversation's head carries Call, Send stays Send ("Call never replaces Send").
  const callAction =
    !voiceCall?.inHeader &&
    (!answerPrompt || voiceCall?.active) &&
    draft.isEmpty &&
    draft.attachments.length === 0
      ? voiceCall
      : undefined;
  const dictationOffBecause =
    voiceCall?.active === true
      ? "End the call to dictate a message"
      : undefined;
  const actionClassName = cn(
    "rounded-full p-0",
    compact ? "size-8 self-end" : "size-7",
  );
  /*
   * SEND TURNS INTO STOP IN THE SAME PLACE once the Bot starts on what was sent, and back once it ends: the second click
   * of a double click on Send stopped the Bot it had just started. One gate for the place (lib/swap-press.ts): a press
   * in the second after it turned is ignored, and Stop says it is not ready yet.
   */
  const primaryGate = useSwapPress(
    canStop ? "stop" : callAction ? "call" : "send",
    // The send spot: a Stop drawn there in a box drawn afresh after Send (a new subthread's screen) settles too.
    { place: SEND_SPOT },
  );
  const primaryAction = canStop ? (
    <Button
      aria-label="Stop the Bot"
      className={actionClassName}
      data-slot="composer-stop"
      data-testid="composer-stop"
      {...primaryGate.button}
      onClick={() => onStop && primaryGate.press(onStop)}
      size="icon"
      type="button"
    >
      <IconPlayerStopFilled className="size-3" />
    </Button>
  ) : callAction ? (
    <Button
      aria-label={callAction.active ? "Show voice call" : "Start voice call"}
      title={
        callAction.supported
          ? callAction.active
            ? "Show voice call"
            : "Call this Bot"
          : "Voice calls need a microphone and a secure (HTTPS) connection"
      }
      className={actionClassName}
      disabled={disabled || dictation.busy || !callAction.supported}
      onClick={callAction.onStart}
      size="icon"
      type="button"
    >
      <IconWaveform className="size-4" />
    </Button>
  ) : (
    <Button
      aria-label={sendLabel}
      className={
        sendingAnswer && !onGlass
          ? // In a phone's row the words don't fit beside the rest: the arrow, still named so.
            "h-8 shrink-0 px-2.5 text-xs @max-sm/composer-row:w-8 @max-sm/composer-row:rounded-full @max-sm/composer-row:p-0"
          : actionClassName
      }
      data-slot="composer-send"
      disabled={!canSend}
      // A click of Send is a press of this place: the Stop it turns into waits out the rest of a double click.
      onClick={primaryGate.pressed}
      size={sendingAnswer && !onGlass ? "sm" : "icon"}
      type="submit"
    >
      {spinsWhileSending && isSubmitting ? (
        <IconLoader2
          className="size-3.5 animate-spin motion-reduce:animate-none"
          data-testid="composer-sending"
        />
      ) : sendingAnswer && !onGlass ? (
        <>
          <span className="@max-sm/composer-row:hidden">Send answer</span>
          <IconArrowUp className="size-3.5 @sm/composer-row:hidden" />
        </>
      ) : (
        <IconArrowUp className="size-3.5" />
      )}
    </Button>
  );

  /**
   * EVERY COMPOSER IS A DROP TARGET. What changes with `canAttach` is what happens to the file,
   * never whether the browser gets to keep it — see `refuseDragOver` above for what an
   * uninstalled `dragover` handler actually does to this app.
   *
   * SPREAD ON THE CONTAINER, NOT ON THE FORM, AND THE DIFFERENCE IS A REAL GAP THAT WAS OPEN. The
   * refusal strip renders ABOVE the form — `RejectedFiles` is a sibling, moved there so the reasons
   * sit next to the drop that caused them rather than below the box — so with the handlers on the
   * form, a file let go over a refusal was let go over nothing. The most likely second drop in the
   * whole app lands exactly there: somebody drops two files, reads why the first was refused, and
   * aims the retry at the sentence they are reading.
   *
   * The container is also the element `containerRef` is on, which is the boundary our own paste
   * listener already uses to decide whether a paste is ours. One element now answers both
   * questions, so "inside this composer" means the same thing for a file that arrives by clipboard
   * and for one that arrives by hand.
   *
   * No `onDragLeave` on the refusing branch, and that is not an omission: `handleDragLeave` only
   * puts the hook's `dragOver` flag back down, and the branch that never raises it has nothing to
   * put down. (Nothing renders that flag today — see `handleDrop` above, which says why the call
   * is kept anyway.)
   */
  const dropZone = canAttach
    ? {
        onDragLeave: handleDragLeave,
        onDragOver: handleDragOver,
        onDrop: handleDrop,
      }
    : {
        onDragOver: refuseDragOver,
        onDrop: refuseDrop,
      };

  /**
   * Rendered only with a channel behind it: without one there is nothing to upload to, and a file
   * dialog that leads nowhere is worse than no button.
   *
   * NO `accept`: THE DIALOG OFFERS EVERY FILE. Any file but a picture OpenBot can't show can be
   * attached (a zip of results, a binary molecule file), and on some platforms a filtered dialog
   * offers no way past its filter at all. `screenPickedFiles` refuses the one kind that is refused,
   * a picture such as an SVG or a HEIC photo, with a sentence saying why. On an iPhone or an iPad
   * `accept` names the pictures OpenBot shows and every file, which is what makes Safari convert a
   * HEIC photo to a JPEG (`filePickerAccept`).
   */
  const pickerAccept = filePickerAccept(onAppleMobile());
  const filePicker = attachmentsEnabled ? (
    <input
      accept={pickerAccept}
      className="sr-only"
      // The input the `+` button clicks, shut along with it: a `click()` on a disabled input opens
      // no dialog, so the door is closed even to a caller that reaches past the button for the ref.
      disabled={disabled}
      // The new design's named + button or menu item is the one stop for Attach a file.
      hidden={onGlass}
      multiple
      onChange={handlePickedFiles}
      ref={fileInputRef}
      type="file"
    />
  ) : null;

  /**
   * WHY SEND IS SHUT WITH A FULL STRIP IN FRONT OF IT — drawn wherever the refusals are, because it
   * is the same kind of sentence and answers the same question.
   *
   * NOT DISMISSABLE, unlike `RejectedFiles`. A refusal is news about a file that is already gone,
   * so it is read once and cleared; this is a live description of the strip, and it goes away by
   * removing a chip rather than by being acknowledged. A dismiss would leave a dead Send button
   * with nothing on screen explaining it.
   *
   * `role="status"` and not `alert`: nothing happened at this instant — the person did not just do
   * something refusable — and interrupting a screen reader mid-sentence to describe a button's
   * state is not what an alert is for.
   */
  /**
   * Where a screen reader hears what happened to a long paste: in a box that takes files, the only
   * kind a paste becomes an attachment in. There before anything is said in it, so it is heard.
   */
  const pasteStatus = canAttach ? (
    <p className="sr-only" role="status">
      {pasteNotice}
    </p>
  ) : null;

  const tooManyStagedNotice = tooManyStaged ? (
    <p className="pb-2 text-sm text-muted-foreground" role="status">
      {tooManyStagedReason(draft.attachments.length)}
    </p>
  ) : null;

  // The transcript's 15px at a computer. On a touch screen 16px: iPhone Safari zooms the page into
  // a field set any smaller. At fractional zoom, WebKit can report a pixel of horizontal overflow
  // even when the text wraps. Keep PromptArea's vertical scrolling for long drafts.
  const inputClassName = cn(
    "w-full border-0 bg-transparent p-0 shadow-none [&_.prompt-area-editor]:overflow-x-hidden",
    touchTyping
      ? "text-(length:--text-composer-touch)/(--text-composer-touch--line-height)"
      : "text-(length:--text-conversation)/(--text-conversation--line-height)",
    editorClassName,
  );

  // Why nothing happened, where a sighted person looks: see `ComposerHintLine`.
  const hintLine = hint ? <ComposerHintLine hint={hint} /> : null;
  const describedBy = hint ? { "aria-describedby": hint.id } : {};

  const composerHeader = answerPrompt ? (
    <div className="rounded-t-xl border-border border-b bg-muted/35">
      {answerPrompt.content}
    </div>
  ) : (
    header
  );

  /*
   * EVERY POPUP THE BOX OPENS STAYS ACROSS THE BOX: the model picker, the approvals, the + menu, the
   * Bot picker and Home's Send to flip and shift to keep inside its sides (ui/popup-boundary.tsx), as
   * they keep inside the window. Placed against the window alone, the model picker hung past the
   * box's right side on a laptop.
   */
  const within = (drawn: ReactNode) => (
    <PopupBoundary holder={containerRef} select='[data-slot="composer"]'>
      {drawn}
    </PopupBoundary>
  );

  /*
   * THE NEW DESIGN'S BOX, on its glass (components/message-box): under the `redesign` switch, where a
   * screen names its place. One row (+, the words, then the model, the microphone and Send) until
   * the words wrap; the words across a row of their own at Home and on a phone. A question sits on
   * the same glass, above the box. Today's box, below, is untouched.
   */
  if (onGlass && glass) {
    return within(
      // The same `containerRef` and drop zone as today's box: see the compact branch below.
      <div
        className={cn("flex flex-col", !compact && "w-xl", className)}
        hidden={outOfSight}
        ref={containerRef}
        {...dropZone}
      >
        <RejectedFiles onDismiss={dismissRejections} rejected={rejected} />
        {tooManyStagedNotice}
        <MessageBoxStack
          place={glass}
          question={
            answerPrompt ? (
              <div data-slot="message-box-question">{answerPrompt.content}</div>
            ) : undefined
          }
        >
          <form
            aria-busy={isBusy}
            data-full={fullDraft ? "" : undefined}
            data-glass=""
            data-recipient={recipient ? "" : undefined}
            data-slot="composer"
            data-typing={draft.isEmpty ? undefined : ""}
            onSubmit={handleFormSubmit}
            ref={glassFormRef}
          >
            {header}
            {hintLine}
            {filePicker}
            {pasteStatus}
            {/* The files stay in sight while dictating, as the design's `#fileStrip` does. */}
            <AttachmentStrip
              files={files}
              images={images}
              onEdit={editPastedText}
              onRemove={discardAttachment}
            />
            <DictationPanel
              dictation={dictation}
              canSend={canSendRecording}
              live={{
                heard: liveHeard,
                sending: dictatedSend === "waiting",
                onCancel: cancelLiveDictation,
                onSend: sendWhileDictating,
              }}
              onMouseDown={handleSurfaceMouseDown}
            >
              <div data-slot="composer-bar">
                <div data-slot="composer-bar-start">
                  <MessageBoxPlus
                    attachments={attachmentsEnabled}
                    disabled={disabled}
                    menuRows={menuRows}
                    {...(noFilesReason ? { noFilesReason } : {})}
                    onAttach={() => fileInputRef.current?.click()}
                  />
                  {/*
                   * @ BESIDE +, as the design's box draws it (`#tagBot`), named for where it is
                   * (`mentionLabel`): it writes `@` at the caret so the one mention list opens. Not
                   * while a recording is drawn in the box's place (`#tagBot` is off in dictation).
                   */}
                  {mentionButton ? (
                    <Button
                      aria-label={mentionLabel}
                      data-slot="composer-mention"
                      disabled={disabled || dictation.busy}
                      onClick={writeMention}
                      size="icon"
                      title={mentionLabel}
                      type="button"
                      variant="ghost"
                    >
                      <IconAt />
                    </Button>
                  ) : null}
                </div>
                <div data-slot="composer-input">
                  <PromptArea
                    aria-label={label}
                    {...describedBy}
                    className={inputClassName}
                    disabled={disabled}
                    maxHeight={COMPACT_MAX_HEIGHT_PX}
                    minHeight={ONE_LINE_HEIGHT_PX}
                    onChange={handleChange}
                    onImagePaste={stagePastedImage}
                    onKeyDown={handleEditorKeyDown}
                    onSubmit={submitDraft}
                    placeholder={glassPlaceholder}
                    ref={promptAreaRef}
                    submitOnEnter={!touchTyping}
                    triggers={triggers}
                    value={shownValue}
                  />
                  {shownValue.some(
                    (part) =>
                      part.type === "chip" && part.trigger === AGENT_TRIGGER,
                  ) ? (
                    <DraftMentions agents={agents} box={glassFormRef} />
                  ) : null}
                </div>
                {/* After the words, as the design reads them: the message, then who it goes to. */}
                {recipient ? (
                  <div data-slot="composer-recipient">{recipient}</div>
                ) : null}
                <div data-slot="composer-bar-end">
                  {modelPicker}
                  {/*
                   * No `onStarted` here: the line takes the box's place as listening begins, and
                   * its Cancel takes the caret (`DictationPanel`).
                   */}
                  {dictates ? (
                    <DictationButton
                      dictation={dictation}
                      disabled={disabled || voiceCall?.active === true}
                      offBecause={dictationOffBecause}
                      onPress={markDictationPoint}
                    />
                  ) : null}
                  {primaryAction}
                </div>
              </div>
            </DictationPanel>
          </form>
        </MessageBoxStack>
        <TrialNote />
      </div>,
    );
  }

  if (compact) {
    return within(
      /*
       * THE WRAPPER EXISTS TO HOLD `containerRef`, AND HOLDING IT IS NOT OPTIONAL. The ref is the
       * boundary our own `document` paste listener asks about — it claims a paste only when the
       * event's target is inside this element — so a branch that never lands the ref has paste
       * dead entirely rather than merely unstyled: every paste into it reads as somebody else's.
       * The ref is typed for a `div`, which is why it cannot simply go on the form.
       *
       * IT IS ALSO A COLUMN NOW, so the refusals can sit ABOVE the composer. Below, they pushed the
       * box the person is reading down the screen as each one arrived, and on the compact composer
       * that box is already pinned to the bottom of the pane — so the reasons appeared in the gap
       * under it, furthest from the drop that caused them.
       */
      <div
        className="flex flex-col"
        hidden={outOfSight}
        ref={containerRef}
        {...dropZone}
      >
        <RejectedFiles onDismiss={dismissRejections} rejected={rejected} />
        {tooManyStagedNotice}
        <LiveDictationNotice dictation={dictation} />
        <form
          aria-busy={isBusy}
          data-slot="composer"
          data-typing={draft.isEmpty ? undefined : ""}
          className={cn(
            /*
             * A column: the attachment strip across the top, the message box under it, and the
             * controls row at the bottom.
             */
            "flex flex-col",
            MESSAGE_BOX_FRAME,
            className,
          )}
          onSubmit={handleFormSubmit}
        >
          {composerHeader}
          {hintLine}
          <DictationSurface
            dictation={dictation}
            canSend={canSendRecording}
            // Keep padding outside the editor so it stays in place while the words scroll.
            className={answerPrompt ? "px-3 pt-2 pb-3" : "p-3"}
            onMouseDown={handleSurfaceMouseDown}
          >
            {filePicker}
            {pasteStatus}
            <AttachmentStrip
              files={files}
              images={images}
              onEdit={editPastedText}
              onRemove={discardAttachment}
            />
            {/*
             * TWO ROWS: the message box across the full width, then the controls under it. Attach
             * and the model on the left, the microphone and send on the right, so the controls
             * keep their place however long the message grows.
             */}
            <div className="min-w-0" data-slot="composer-input">
              <PromptArea
                aria-label={label}
                {...describedBy}
                className={inputClassName}
                disabled={disabled}
                maxHeight={COMPACT_MAX_HEIGHT_PX}
                minHeight={
                  touchTyping
                    ? COMPACT_TOUCH_MIN_HEIGHT_PX
                    : COMPACT_MIN_HEIGHT_PX
                }
                onChange={handleChange}
                onImagePaste={stagePastedImage}
                onKeyDown={handleEditorKeyDown}
                onSubmit={submitDraft}
                placeholder={placeholder}
                ref={promptAreaRef}
                submitOnEnter={!touchTyping}
                triggers={triggers}
                value={shownValue}
              />
            </div>
            <div className={cn("mt-2", CONTROLS_ROW)}>
              <div className="flex min-w-0 items-center gap-1">
                <MessageOptions
                  attachments={attachmentsEnabled}
                  disabled={disabled}
                  iconClassName="size-5"
                  noFilesReason={noFilesReason}
                  onAttach={() => fileInputRef.current?.click()}
                  rows={optionRows}
                  size="icon"
                />
                {/* No attachments and nothing else behind a plus, so no plus: a disabled one that
                    explained nothing read as broken. */}
                {mentionButton ? (
                  <Button
                    aria-label={mentionLabel}
                    data-slot="composer-mention"
                    disabled={disabled}
                    onClick={writeMention}
                    size="icon"
                    title={mentionLabel}
                    type="button"
                    variant="ghost"
                  >
                    <IconAt className="size-5" />
                  </Button>
                ) : null}
                {modelPicker}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {dictates ? (
                  <DictationButton
                    dictation={dictation}
                    disabled={disabled || voiceCall?.active === true}
                    offBecause={dictationOffBecause}
                    onPress={markDictationPoint}
                    onStarted={focusForDictation}
                  />
                ) : null}
                {primaryAction}
              </div>
            </div>
          </DictationSurface>
        </form>
        {/* Under the box once most of the free trial is used: components/plan/trial-note.tsx. */}
        <TrialNote />
      </div>,
    );
  }

  return within(
    // The same `containerRef`, on the wrapper this branch already had: the paste listener is scoped
    // to whatever holds the ref, so a branch without it can be pasted into and nothing happens.
    <div
      className={cn("flex w-xl flex-col", className)}
      hidden={outOfSight}
      ref={containerRef}
      {...dropZone}
    >
      <RejectedFiles onDismiss={dismissRejections} rejected={rejected} />
      {tooManyStagedNotice}
      {/*
       * THE NOTICE TAKES ITS OWN ROOM, AND THE BOX STAYS WHERE IT IS. This composer is the one Home
       * centres in the page. Above the box in the flow alone, the notice pushed the box down by half
       * its height (16px for one line); drawn over the space above it instead, it sat on the starter
       * tasks. So it is in the flow above the box, and an invisible copy of it, the same height, is
       * in the flow below: the centred block grows by the same amount on both sides of the box, the
       * greeting and the tasks move up to make room, and the box holds still.
       */}
      <LiveDictationNotice dictation={dictation} />
      <form
        aria-busy={isBusy}
        className={cn("overflow-hidden", MESSAGE_BOX_FRAME)}
        data-one-line={oneLine ? "" : undefined}
        data-slot="composer"
        data-typing={draft.isEmpty ? undefined : ""}
        onSubmit={handleFormSubmit}
      >
        {composerHeader}
        {hintLine}
        <DictationSurface
          dictation={dictation}
          canSend={canSendRecording}
          className="p-3"
          onMouseDown={handleSurfaceMouseDown}
        >
          {filePicker}
          {pasteStatus}

          {/* One row for a one-line box: the words grow to the left of the controls. Otherwise
              this wrapper draws nothing, and the controls sit in their own row under the words. */}
          <div className={oneLine ? "flex items-end gap-2" : "contents"}>
            <div className={oneLine ? "min-w-0 grow py-0.5" : "grow pb-2"}>
              <AttachmentStrip
                files={files}
                images={images}
                onEdit={editPastedText}
                onRemove={discardAttachment}
              />
              <div data-slot="composer-input">
                <PromptArea
                  aria-label={label}
                  {...describedBy}
                  autoGrow
                  className={inputClassName}
                  disabled={disabled}
                  maxHeight={MAX_HEIGHT_PX}
                  minHeight={oneLine ? ONE_LINE_HEIGHT_PX : undefined}
                  onChange={handleChange}
                  onImagePaste={stagePastedImage}
                  onKeyDown={handleEditorKeyDown}
                  onSubmit={submitDraft}
                  placeholder={placeholder}
                  ref={promptAreaRef}
                  submitOnEnter={!touchTyping}
                  triggers={triggers}
                  value={shownValue}
                />
              </div>
            </div>

            {/* Beside the words the row is as wide as its controls, so it can't be the container. */}
            <div
              className={
                oneLine ? "flex items-center justify-between" : CONTROLS_ROW
              }
            >
              {attachmentsEnabled || menuRows.length > 0 ? (
                <MessageOptions
                  attachments={attachmentsEnabled}
                  className="size-7 rounded-full p-0"
                  disabled={disabled}
                  iconClassName="size-4"
                  onAttach={() => fileInputRef.current?.click()}
                  rows={menuRows}
                />
              ) : (
                <div />
              )}

              <div className="flex min-w-0 items-center gap-1">
                {modelPicker}
                {dictates ? (
                  <DictationButton
                    dictation={dictation}
                    disabled={disabled || voiceCall?.active === true}
                    offBecause={dictationOffBecause}
                    onPress={markDictationPoint}
                    onStarted={focusForDictation}
                  />
                ) : null}
                {primaryAction}
              </div>
            </div>
          </div>
        </DictationSurface>
      </form>
      <TrialNote />
      {/* The notice's invisible copy, below the box: see above. Hidden from everyone and inert. */}
      <div
        aria-hidden="true"
        className="invisible"
        data-slot="composer-dictate-notice-balance"
        inert
      >
        <LiveDictationNotice dictation={dictation} />
      </div>
    </div>,
  );
}

/** The locked Bot's chip, as `@` would have made it. */
function lockedChip(agent: AgentOption): Segment {
  return {
    type: "chip",
    trigger: AGENT_TRIGGER,
    value: agent.id,
    displayText: agent.name,
  };
}

/** Whether `segment` is the chip of the Bot the box is locked to. */
function isLockedChip(segment: Segment | undefined, agent: AgentOption) {
  return (
    segment?.type === "chip" &&
    segment.trigger === AGENT_TRIGGER &&
    segment.value === agent.id
  );
}

/** What a Bot shows in the box: its chip and its line in the `@` menu. */
function agentKey(agent: AgentOption) {
  return [
    agent.id,
    agent.name,
    agent.description ?? null,
    agent.avatarSeed,
    agent.finish ?? null,
  ];
}

/** `value`, or the one kept before it while `key` is the same: a new object only once it says something new. */
function useKeptWhileSame<T>(value: T, key: string): T {
  const kept = useRef({ key, value });
  if (kept.current.key !== key) kept.current = { key, value };
  return kept.current.value;
}

/**
 * The words started by the locked Bot's chip: put back first wherever it went, a Backspace past the
 * start included, with a space after it for the words to follow.
 */
function withLocked(segments: Segment[], agent: AgentOption | undefined) {
  if (!agent) return segments;
  if (isLockedChip(segments[0], agent)) return segments;
  const rest = segments.filter((segment) => !isLockedChip(segment, agent));
  const first = rest[0];
  const spaced = first?.type === "text" && /^\s/.test(first.text);
  return [lockedChip(agent), ...(spaced ? [] : [text(" ")]), ...rest];
}

/** The words without the locked Bot's chip: the box's, not the message's. */
function withoutLocked(segments: Segment[], agent: AgentOption | undefined) {
  return agent
    ? segments.filter((segment) => !isLockedChip(segment, agent))
    : segments;
}

/** A draft sent to `agent` whatever its words address, where the box is locked to one Bot. */
function lockedTo(
  draft: ComposerDraft,
  agent: AgentOption | undefined,
): ComposerDraft {
  return agent ? { ...draft, agentId: agent.id } : draft;
}

/**
 * THE SECOND DOOR, SHUT.
 *
 * `processFiles` re-checks `accept` itself with an exact, CASE-SENSITIVE `file.type === filter`
 * comparison, while `classifyAttachment` — the rule the server also applies — normalises first.
 * Left alone, the two gates disagree, and a text file this composer accepted would be refused a
 * second time in the SDK's own machine wording.
 *
 * BOTH HALVES OF THE NORMALISATION, WHICH IS WHY THIS GOES THROUGH `mediaTypeOf` RATHER THAN DOING
 * ITS OWN SPLIT. It used to drop the parameter and leave the case, which closed the
 * `text/plain;charset=utf-8` half of the gap and left the other half open: a type differing from
 * the accept list only in case came back from the split unchanged, so this function decided nothing
 * needed doing and handed the SDK a file it was about to refuse. That case cannot be reproduced
 * with `new File(...)`, which lower-cases `type` per the Blob spec — but this function's whole
 * purpose is the files this app did not build.
 *
 * The new `File` is a handle onto the same bytes, not a copy of them.
 */
function withMediaTypeOnly(file: File): File {
  const mediaType = mediaTypeOf(file.type);
  if (mediaType === file.type) {
    return file;
  }
  return keepPastedText(
    file,
    new File([file], file.name, {
      lastModified: file.lastModified,
      type: mediaType,
    }),
  );
}

/**
 * The files a paste or a drop carries (MDN, DataTransfer): its file items, or its `files` list when
 * a browser offers a file there and not as an item. Every way of adding files reads them here.
 */
function filesOf(data: DataTransfer): File[] {
  const items = Array.from(data.items ?? [])
    .filter((item) => item.kind === "file")
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null);
  return items.length > 0 ? items : Array.from(data.files ?? []);
}
