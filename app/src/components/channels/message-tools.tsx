import type { ReactNode } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { MessageToolIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { finishAttributes } from "@/lib/finish";
import {
  quoteInMessageBox,
  useMessageBoxTakesQuotes,
} from "@/lib/hotkeys/type-to-focus";
import { recordResultAction } from "@/lib/product-telemetry";
import { cn } from "@/lib/utils";
import { ChatReportAction } from "./chat-report-action";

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
 * presses it. Its name is its tooltip and what a screen reader says.
 */
export const MESSAGE_TOOL =
  "size-[26px] min-w-[26px] rounded-md p-0 font-normal text-soft hover:bg-muted hover:text-foreground aria-expanded:text-foreground tap:size-11 tap:min-w-11 [&_svg]:size-[15px]!";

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
 * - Quote reply puts the reply in the message box as a quote (`quoteInMessageBox`), only while there
 *   is a box the person can write in: not in a subthread a Bot drives, nor one they can only read.
 * - More reply options holds Report a problem with this response, as today's Response options did.
 */
export function ReplyTools({
  copy: words,
  messageId,
  threadId,
}: {
  copy: string;
  messageId: string;
  threadId: string | undefined;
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
        />
      ) : null}
    </>
  );
}

/**
 * Beside the person's own message: Copy your message, what they typed as they typed it. Copying their
 * own words is not copying an answer, so nothing is recorded.
 */
export function OwnMessageTools({ text }: { text: string }) {
  return (
    <Tool label="Copy your message" onPress={() => void copy(text)}>
      <MessageToolIcon.copy />
    </Tool>
  );
}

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
        className="max-w-[80%] whitespace-pre-wrap rounded-bubble bg-bot-message px-[18px] py-[11px] text-bubble text-pretty shadow-[inset_0_0_0_1px_var(--bot-edge)] wrap-anywhere phone:max-w-[92%] phone:rounded-bubble-phone phone:px-[15px] phone:py-[10px] phone:text-16 phone:leading-[1.49]"
        data-slot="sent-text"
      >
        {children}
      </div>
      <div
        className="flex max-w-full items-center gap-1.5 px-2.5 font-[490] text-muted-foreground text-xs/[17px] tracking-[-0.01em]"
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
        "flex items-center justify-center gap-3.5 font-[480] text-[12px] text-soft leading-[18px] tracking-normal",
        first ? "mt-1.5 mb-7" : "mt-8 mb-7 phone:mt-6 phone:mb-[18px]",
      )}
      data-slot="day-label"
      role="separator"
    >
      <span>{label}</span>
    </div>
  );
}
