import {
  type ComponentProps,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
} from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { MessageToolIcon } from "@/components/icons";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { useRedesign } from "@/lib/deployment/queries";
import { finishAttributes } from "@/lib/finish";
import {
  quoteInMessageBox,
  useMessageBoxTakesQuotes,
} from "@/lib/hotkeys/type-to-focus";
import { type Arrivals, dayStarts, withArrivalTimes } from "@/lib/message-time";
import { recordResultAction } from "@/lib/product-telemetry";
import { plainWords } from "@/lib/shared-conversations/mention-parts";
import { cn } from "@/lib/utils";
import { ChatReportAction, type ReplyModelAsk } from "./chat-report-action";

/*
 * THE NEW DESIGN'S MESSAGE TOOLS (the design's `.replyTools` and `.ownTools`), drawn under a reply
 * and beside the person's own message when `data-redesign` is on. Today's toolbar stays as it was
 * with the switch off.
 *
 * Person-only: copying, quoting and opening the reply's menu are what a person does with what they
 * read. A Bot has the conversation itself, so none of them is a Bot tool.
 */

/**
 * One tool: a 26px icon button in the softest text colour with a 15px glyph, 44px where a finger
 * presses it. Its name is its tooltip and what a screen reader says. A row may set its glyph larger
 * (`--tool-glyph`: the reply's, 17px to a finger, reply-line.css).
 */
export const MESSAGE_TOOL =
  "size-[26px] min-w-[26px] rounded-md p-0 font-normal text-soft hover:bg-muted hover:text-foreground aria-expanded:text-foreground tap:size-11 tap:min-w-11 [&_svg]:size-[var(--tool-glyph,15px)]!";

/*
 * WHEN THE TOOLS SHOW, as the design shows them. Hidden, and out of a finger's reach, until one of:
 * - a mouse is over the message (`(hover: hover) and (pointer: fine)`: not a touch screen's
 *   emulated hover);
 * - the keyboard is on one of them (the reply's: `:focus-visible`, so a click doesn't pin them; the
 *   person's own: focus anywhere in them);
 * - its menu is open;
 * - on a touch screen, the message was tapped (`useTapShowsTools`, the row's `data-tools-open`).
 * The newest reply's are no different. The row keeps its room either way, so nothing moves.
 */
const SHOWN_WHEN =
  "group-data-[tools-open]/message:pointer-events-auto group-data-[tools-open]/message:opacity-100 has-aria-expanded:pointer-events-auto has-aria-expanded:opacity-100 [@media(hover:hover)_and_(pointer:fine)]:group-hover/message:pointer-events-auto [@media(hover:hover)_and_(pointer:fine)]:group-hover/message:opacity-100";
const HIDDEN =
  "pointer-events-none opacity-0 transition-opacity duration-120 ease-out motion-reduce:transition-none";
/** The row under a reply (the design's `.replyTools`). */
export const REPLY_TOOLS_SHOWN = `${HIDDEN} ${SHOWN_WHEN} has-focus-visible:pointer-events-auto has-focus-visible:opacity-100`;
/** The row under the person's own message (the design's `.ownTools`). */
export const OWN_TOOLS_SHOWN = `${HIDDEN} ${SHOWN_WHEN} focus-within:pointer-events-auto focus-within:opacity-100`;

/**
 * The person's own message in a Bot's chat, as the design's sent bubble (`.outgoing`): the Bot's
 * message colour from the conversation's finish (`data-finish`, from the Bot's saved finish), its
 * edge where the finish has one, 24px corners, 11px by 18px inside, at most 82% of the column; on a
 * phone 11px by 16px, 92%, in 16px type. Its wrapper's classes (`wrap`) and its words' (`content`).
 */
export const SENT_BUBBLE = {
  wrap: "max-w-[82%] phone:max-w-[92%]",
  content:
    "rounded-bubble border-0 bg-bot-message px-[18px] py-[11px] text-foreground text-pretty inset-ring inset-ring-bot-edge wrap-anywhere phone:px-4 phone:text-16 phone:leading-[1.55]",
};

/**
 * A Bot's reply, as the design's incoming bubble (`.replyBubble`): the neutral `reply-bubble` fill,
 * 24px corners, 11px by 17px inside, as wide as its words and at most 82% of the column, in the
 * bubble's type (15.5px on 1.58); on a phone 22px corners, 15px in, 16px type on 1.49; on a touch
 * screen at most 88%, 10px above and below. Its paragraphs 0.58em apart (bot-markdown.css).
 */
export const REPLY_BUBBLE = {
  wrap: "max-w-[82%] touch:max-w-[88%]",
  content:
    "w-fit max-w-full rounded-bubble border-0 bg-reply-bubble px-[17px] py-[11px] text-foreground text-bubble touch:py-[10px] phone:rounded-bubble-phone phone:px-[15px] phone:text-16 phone:leading-[1.49]",
};

/**
 * A BOT'S WORDS, IN EVERY TRANSCRIPT (a Bot's chat, a subthread, a group, a shared conversation): in
 * the new design, the incoming bubble on the left (`REPLY_BUBBLE`), with what belongs to the reply
 * and not to its words (its tools, steps, cards, files) drawn outside it by the caller, as the design
 * places them. Today's design draws the words bare across the column, as before. Words not yet
 * arrived draw no bubble, so a reply about to stream is never an empty pill. A job's report is a
 * reply like any other in the new design, in the bubble with its tools (job-report.tsx).
 *
 * THE REPLY'S TOOLS (`tools`, its `ReplyToolsRow`), where the design puts them in a conversation: on
 * the bubble's line (the design's `.replyLine`), beside it with a mouse, floating over it on a touch
 * screen (the design's `.replyContext`, reply-line.css). Under it, as before, where there is no
 * bubble to sit beside.
 */
export function ReplyBubble({
  children,
  bare = false,
  contentClassName,
  tools,
  ...props
}: Omit<ComponentProps<typeof Bubble>, "align" | "variant" | "className"> & {
  /** Draw the words without the bubble: nothing in them yet, or a frame of their own. */
  bare?: boolean;
  /** The words' own classes (size, leading), under the bubble's. */
  contentClassName?: string;
  /** The reply's tools: beside the bubble, or under the words where they have none. */
  tools?: ReactNode;
}) {
  const surface = useRedesign() && !bare;
  const bubble = (
    <Bubble
      align="start"
      // The bubble draws its own surface; today's ghost draws none, across the column.
      variant={surface ? null : "ghost"}
      className={surface ? cn(REPLY_BUBBLE.wrap, "shrink") : "w-full"}
      {...props}
    >
      <BubbleContent
        className={cn(
          contentClassName,
          surface ? REPLY_BUBBLE.content : "w-full",
        )}
        data-reply-bubble={surface ? "" : undefined}
      >
        {children}
      </BubbleContent>
    </Bubble>
  );
  if (!tools) return bubble;
  if (!surface)
    return (
      <>
        {bubble}
        {tools}
      </>
    );
  return (
    <div data-slot="reply-line">
      {bubble}
      {tools}
    </div>
  );
}

const OPEN = "data-tools-open";
const BELOW = "data-tools-below";
/** A message that has tools: the `group/message` the tools' visibility reads. */
const TOOLS = "[data-reply-actions], [data-slot=own-message-copy]";
const TOOLS_ROW = `.group\\/message:has(${TOOLS})`;

/**
 * WHERE A REPLY'S FLOATING TOOLS GO, as the design's `place` puts them: over the bubble, or under it
 * (`data-tools-below`, reply-line.css) when the bubble's top sits too near the top of what the
 * transcript shows for them to fit above, 8px to spare. That top is the transcript's own, below its
 * fade (`--fade-start`) and below a header drawn over it (a phone's, `data-phone-header`), so the
 * tools are never cut off by the transcript's edge nor hidden under the header.
 */
function placeTools(row: Element, transcript: HTMLElement) {
  const line = row.querySelector("[data-slot=reply-line]");
  const tray = line?.querySelector(":scope > [data-reply-actions]");
  if (!line || !(tray instanceof HTMLElement)) {
    row.removeAttribute(BELOW);
    return;
  }
  const shown = transcript.getBoundingClientRect();
  const fade =
    Number.parseFloat(
      getComputedStyle(transcript).getPropertyValue("--fade-start"),
    ) || 0;
  const header = transcript
    .closest("[data-phone-reading-layer]")
    ?.querySelector("[data-phone-header]")
    ?.getBoundingClientRect();
  const top = Math.max(
    shown.top + fade,
    header && header.bottom > shown.top ? header.bottom : shown.top,
  );
  row.toggleAttribute(
    BELOW,
    line.getBoundingClientRect().top < top + tray.offsetHeight + 8,
  );
}

/**
 * On a touch screen, a tap on a message stands in for the mouse over it, as the design's does: it
 * shows that message's tools and hides the ones shown before. A tap on a button or link in it, or
 * one that ends a selection, does only what it does; a tap anywhere else hides them again.
 *
 * Kept on the row as `data-tools-open`, which the tools' classes read, so a memoised message is not
 * drawn again for it. Only rows inside `root`: two transcripts on one screen each keep their own.
 */
export function useTapShowsTools(
  root: RefObject<HTMLElement | null>,
  enabled: boolean,
) {
  useEffect(() => {
    if (!enabled) return;
    const onClick = (event: MouseEvent) => {
      const within = root.current;
      const target = event.target instanceof Element ? event.target : null;
      if (!within || !target) return;
      // A press on the tools themselves keeps them up.
      if (target.closest(TOOLS)) return;
      const open = within.querySelector(`[${OPEN}]`);
      open?.removeAttribute(OPEN);
      const touch =
        matchMedia("(hover: none), (pointer: coarse)").matches ||
        ("pointerType" in event && event.pointerType === "touch");
      if (!touch) return;
      if (
        target.closest(
          "button, a, input, summary, select, textarea, [role=button], [contenteditable=true]",
        ) ||
        getSelection()?.isCollapsed === false
      )
        return;
      const row = target.closest(TOOLS_ROW);
      if (!row || row === open || !within.contains(row)) return;
      placeTools(row, within);
      row.setAttribute(OPEN, "");
      row.querySelector(TOOLS)?.scrollIntoView({ block: "nearest" });
    };
    /*
     * The keyboard reaching a reply's tools shows them too (`:focus-visible`), and so does a mouse
     * over a reply in a narrow column, where they float over the bubble's top as well: placed the
     * same way, as each message is reached.
     */
    const onReach = (event: Event) => {
      const within = root.current;
      const target = event.target instanceof Element ? event.target : null;
      const row = target?.closest(TOOLS_ROW);
      if (within && row && within.contains(row)) placeTools(row, within);
    };
    document.addEventListener("click", onClick);
    document.addEventListener("focusin", onReach);
    document.addEventListener("pointerover", onReach);
    return () => {
      document.removeEventListener("click", onClick);
      document.removeEventListener("focusin", onReach);
      document.removeEventListener("pointerover", onReach);
    };
  }, [root, enabled]);
}

function Tool({
  label,
  onPress,
  children,
}: {
  label: string;
  onPress: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      aria-label={label}
      className={MESSAGE_TOOL}
      onClick={onPress}
      size="icon-sm"
      title={label}
      type="button"
      variant="ghost"
    >
      {children}
    </Button>
  );
}

/** Puts `text` on the clipboard and says so, as the design's copy does ("Copied"). */
async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
  } catch (error) {
    console.error("Failed to copy to clipboard:", error);
    toast.add({
      title: "Couldn't copy. Select the words to copy them.",
      type: "error",
    });
    return false;
  }
  toast.add({ title: "Copied", type: "success" });
  return true;
}

/**
 * Under a finished reply: Copy reply, Quote reply, and More reply options, in the design's order.
 *
 * - Copy reply puts the reply's words on the clipboard and records the copy as `result_copied`, as
 *   today's Copy does.
 * - Quote reply puts the reply's first line in the message box as a quote (`quoteInMessageBox`,
 *   `quoted`), only while there
 *   is a box the person can write in: not in a subthread a Bot drives, nor one they can only read.
 * - More reply options holds Report a problem with this response, as today's Response options did,
 *   and, in a conversation, which model wrote the reply (`model`, `ReplyModelLine`).
 */
export function ReplyTools({
  copy: words,
  messageId,
  threadId,
  model,
}: {
  copy: string;
  messageId: string;
  threadId: string | undefined;
  model?: ReplyModelAsk | undefined;
}) {
  const canQuote = useMessageBoxTakesQuotes();
  return (
    <>
      <Tool
        label="Copy reply"
        onPress={async () => {
          if ((await copy(words)) && threadId)
            void recordResultAction("result_copied", { threadId, messageId });
        }}
      >
        <MessageToolIcon.copy />
      </Tool>
      {canQuote ? (
        <Tool label="Quote reply" onPress={() => quoteInMessageBox(words)}>
          <MessageToolIcon.quote />
        </Tool>
      ) : null}
      {threadId ? (
        <ChatReportAction
          icon={<MessageToolIcon.more />}
          kind="response"
          label="More reply options"
          messageId={messageId}
          threadId={threadId}
          triggerClassName={MESSAGE_TOOL}
          {...(model ? { model } : {})}
        />
      ) : null}
    </>
  );
}

/**
 * Beside the person's own message: Copy your message, what they typed as they typed it, a Bot they
 * picked as "@Name" (`plainWords`). Copying their own words is not copying an answer, so nothing is
 * recorded.
 */
export function OwnMessageTools({ text }: { text: string }) {
  return (
    <Tool label="Copy your message" onPress={() => void copy(plainWords(text))}>
      <MessageToolIcon.copy />
    </Tool>
  );
}

/*
 * THE ROWS EVERY TRANSCRIPT DRAWS: a Bot's chat and its subthreads (chat-transcript.tsx), a shared
 * conversation and a group (group-chat.tsx). One row under a reply and one beside the person's own
 * message, with the same tools and the same show and hide, so no kind of conversation drifts from
 * the rest. Each sits inside the message's `group/message`, whose hover and tap bring it out.
 */

/**
 * Under a finished reply: its tools (`ReplyTools`), then anything said beside them (its time).
 * Until `settled`, its room is kept, unseen and out of reach, so the reply doesn't move when it ends.
 */
export function ReplyToolsRow({
  copy: words,
  messageId,
  threadId,
  settled = true,
  lead,
  model,
  children,
}: {
  copy: string;
  messageId: string;
  /** The thread the reply is in, where there is one: its copy is counted and its menu reports it. */
  threadId: string | undefined;
  settled?: boolean;
  /**
   * Before the tools: a job's report's Inspect work, the design's finished source joining the
   * reply's actions ahead of them (`InspectWork`).
   */
  lead?: ReactNode;
  /** Which model wrote the reply, asked for when its menu opens. Absent, the menu doesn't say. */
  model?: ReplyModelAsk | undefined;
  children?: ReactNode;
}) {
  return (
    <div
      aria-hidden={settled ? undefined : true}
      className={cn(
        "mt-2 -ms-[5px] flex items-center gap-px",
        !settled && "invisible",
        REPLY_TOOLS_SHOWN,
      )}
      data-reply-actions=""
      inert={!settled}
    >
      {lead}
      <ReplyTools
        copy={words}
        messageId={messageId}
        model={model}
        threadId={threadId}
      />
      {children}
    </div>
  );
}

/** Beside the person's own message, at its right edge: anything said first (its time), then Copy. */
export function OwnToolsRow({
  text,
  children,
}: {
  text: string;
  children?: ReactNode;
}) {
  return (
    <div
      className={cn(
        "mt-1 ml-auto -me-px flex w-fit items-center gap-2",
        OWN_TOOLS_SHOWN,
      )}
      data-slot="own-message-copy"
    >
      {children}
      <OwnMessageTools text={text} />
    </div>
  );
}

/**
 * A group's or shared conversation's Bot line that is a finished answer the reader can read: words,
 * and no longer queued, running, waiting or failed. A status this app doesn't know is drawn as a
 * plain reply, so it counts as one. Not an answer held private to someone, nor an ask to connect.
 */
export function answered(line: {
  text: string;
  status: string;
  consent?: unknown;
  declined?: boolean;
  private?: { state: string };
}): boolean {
  return (
    line.text.trim() !== "" &&
    !["queued", "running", "waiting", "failed"].includes(line.status) &&
    !line.consent &&
    !line.declined &&
    (line.private === undefined || line.private.state === "shared")
  );
}

/**
 * The day labels of a transcript's rows (`dayStarts`): the label each row that starts a day draws
 * above itself (`DayLabel`), "Today", "Yesterday" or the date, as the design's `.dayLabel` and Slack
 * draw them. None while `on` is false, so the old design draws none.
 *
 * A row the store gave no time that arrived at the end while the transcript was open is timed when
 * it arrived (`withArrivalTimes`), so a new conversation's first message starts "Today". `open` is
 * false while the transcript is still reading its history: what it holds when it turns true is
 * history, never an arrival.
 */
export function useDayLabels(
  rows: readonly { id: string; createdAt?: string }[],
  on: boolean,
  open = true,
): ReadonlyMap<string, string> {
  const arrivals = useRef<Arrivals | null>(null);
  if (!open) {
    arrivals.current = null;
    return NO_DAYS;
  }
  const timed = withArrivalTimes(rows, arrivals.current);
  arrivals.current = timed.arrivals;
  return on ? dayStarts(timed.rows) : NO_DAYS;
}
const NO_DAYS: ReadonlyMap<string, string> = new Map();

/**
 * A message a Bot sent for the person, as the design draws the request that opens a subthread a Bot
 * started: on the person's side, in the sent tint with the Bot's edge, and under it the Bot's small
 * orb in its saved finish and "sent by {Bot}". Never on anything the person typed themselves.
 *
 * `by` is what names the Bot, a link back to where it was asked when there is one.
 */
export function SentByBot({
  bot,
  by,
  children,
}: {
  bot: { name: string; seed: string | null; finish: string | null };
  by?: ReactNode;
  children: ReactNode;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a message, not a form's fieldset; the design names it as a labelled group.
    <div
      aria-label={`Sent by ${bot.name}`}
      className="flex w-full flex-col items-end gap-1.5"
      data-slot="sent-by-bot"
      role="group"
      {...(bot.seed ? finishAttributes(bot.seed, bot.finish) : {})}
    >
      <div
        className="max-w-[80%] whitespace-pre-wrap rounded-bubble bg-bot-message px-[18px] py-[11px] text-bubble text-pretty inset-ring inset-ring-bot-edge wrap-anywhere phone:max-w-[92%] phone:rounded-bubble-phone phone:px-[15px] phone:py-[10px] phone:text-16 phone:leading-[1.49]"
        data-slot="sent-text"
      >
        {children}
      </div>
      <div
        // The design's `.sentBy`: 12px, as the prototype draws it (the app's text-xs is 11.25px).
        className="flex max-w-full items-center gap-1.5 px-2.5 font-[490] text-12 text-muted-foreground leading-[17px] tracking-[-0.01em]"
        data-slot="sent-by"
      >
        <span aria-hidden="true" className="flex shrink-0">
          <BotOrb
            finish={bot.finish}
            name={bot.name}
            seed={bot.seed}
            size={16}
          />
        </span>
        <span className="min-w-0 truncate">
          {by ?? (
            <>
              sent by <bdi>{bot.name}</bdi>
            </>
          )}
        </span>
      </div>
    </div>
  );
}

/**
 * The day over the messages written on it ("Today", "Yesterday", then the date), as the design's
 * `.dayLabel` draws it: 12px at weight 480 in the softest text colour, centred, 32px above and 28px
 * below (24px and 18px on a phone), 6px above when it opens the conversation.
 */
export function DayLabel({ label, first }: { label: string; first: boolean }) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: an <hr> can't hold the day it names; the design's label is a labelled separator.
    <div
      aria-label={label}
      className={cn(
        "flex items-center justify-center gap-3.5 font-[480] text-12 text-soft leading-[18px] tracking-normal",
        first ? "mt-1.5 mb-7" : "mt-8 mb-7 phone:mt-6 phone:mb-[18px]",
      )}
      data-slot="day-label"
      role="separator"
    >
      <span>{label}</span>
    </div>
  );
}
