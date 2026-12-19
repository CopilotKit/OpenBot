import { attachmentUrl as storedAttachmentUrl } from "@openbot/shared/attachments";
import { shareWords } from "@openbot/shared/tool-name";
import { useState } from "react";
import { SentFileCard } from "@/components/channels/sent-file-card";
import { useOverflows } from "@/hooks/use-overflows";
import type { SentFile } from "@/lib/computers/sent-file";
import {
  BotMarkdown,
  markdownComponents,
  markdownPlugins,
  replyRemarkPlugins,
} from "@/lib/markdown";
import { cn } from "@/lib/utils";

/** An approval as much as a share's details read: what it is, where it goes, what it sends. */
type ShareAction = {
  toolRef: string;
  scope?: string;
  target?: unknown;
  args?: unknown;
};

/**
 * What a request to share something private says to the person: what is shared, who reads it and
 * why, in a sentence or two, and the text itself. Null for any other request.
 *
 * Given to another person's Bot, the text is that Bot's instructions (`forBot`), shown when asked.
 * When the person also asks before changes, one card is both asks, so it says it hands the work over.
 */
export function shareOf(action: ShareAction): {
  caption: string | undefined;
  text: string | undefined;
  forBot: boolean;
  files: SentFile[];
} | null {
  // The sentence and the text are every card's, OpenBot Mobile's included (shared/tool-name.ts).
  const words = shareWords(action);
  if (!words) return null;
  return {
    ...words,
    files: filesOf((action.args as { files?: unknown } | undefined)?.files),
  };
}

/**
 * The files a held reply carries, as the server names them on its request (`args.files`): what a
 * Bot sent from its computer with a reply in a group, shown with the words so the person sees the
 * files they would share. Anything not shaped like one is left out.
 */
function filesOf(value: unknown): SentFile[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((file) => {
    const { id, name, mimeType, sizeBytes } = (file ?? {}) as Record<
      string,
      unknown
    >;
    return typeof id === "string" &&
      id &&
      typeof name === "string" &&
      typeof mimeType === "string" &&
      typeof sizeBytes === "number"
      ? [
          {
            attachmentId: id,
            name,
            mimeType,
            sizeBytes,
            url: storedAttachmentUrl(id),
          },
        ]
      : [];
  });
}

/**
 * What a share would send, whole, as it will look where it goes. A short text is shown as it is. A
 * long one is cut to a few lines and faded at the foot, with Show all to read the rest in place, as
 * a step's output is in the conversation. Never a box that scrolls on its own: where scroll bars
 * hide until used, the end of the text looked like the end of the box, and the person allowed
 * words they never saw.
 *
 * THE WORDS ARE DRAWN AS THE CONVERSATION DRAWS THEM, AND THE FILES AS THEIR CARDS. Shown as the
 * stored text, a group reply that sent a file read "Sent [group-budget.csv](/api/attachments/…)"
 * and "Attached: **group-budget.csv**", so the person deciding whether to share a file read a URL
 * and asterisks and never saw the file (found by the end-to-end pass). The cards are the compact
 * ones a list has room for; the person may open or download the file, which is their Bot's.
 */
export function ShareText({
  text,
  files = [],
  label = "What it would send",
  forBot = false,
}: {
  text: string | undefined;
  files?: readonly SentFile[];
  /** What the text is, for a screen reader: a preview of the thing an action names is not a send. */
  label?: string;
  /**
   * The text is instructions written for another Bot (`shareWords`). The card's sentence says what
   * they are, and they show only on Show the instructions. FOUND IN DOGFOODING (18 Dec 2026): a
   * Chief of Staff's instructions to a colleague's Bot, shown first and whole, made the card
   * unreadable.
   */
  forBot?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(!forBot);
  const { ref, long } = useOverflows<HTMLQuoteElement>();
  if (!text) return <SharedFiles files={files} />;
  if (!shown)
    return (
      <div className="space-y-2">
        <button
          aria-expanded={false}
          className="font-medium text-muted-foreground text-xs hover:text-foreground"
          onClick={() => setShown(true)}
          type="button"
        >
          Show the instructions
        </button>
        <SharedFiles files={files} />
      </div>
    );
  return (
    <div className="space-y-2">
      <div className="rounded bg-muted p-3 text-xs">
        <blockquote
          aria-label={label}
          className={cn(
            "relative break-words text-foreground text-sm",
            open ? "" : "max-h-40 overflow-hidden",
          )}
          ref={ref}
        >
          <BotMarkdown
            components={markdownComponents}
            plugins={markdownPlugins}
            remarkPlugins={replyRemarkPlugins}
          >
            {text}
          </BotMarkdown>
          {long && !open ? (
            <span
              aria-hidden
              className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-muted to-transparent"
            />
          ) : null}
        </blockquote>
        {long ? (
          <button
            aria-expanded={open}
            className="mt-1.5 font-medium text-muted-foreground hover:text-foreground"
            onClick={() => setOpen(!open)}
            type="button"
          >
            {open ? "Show less" : "Show all"}
          </button>
        ) : null}
      </div>
      <SharedFiles files={files} />
    </div>
  );
}

/** The files a share would send, each as its compact card. */
function SharedFiles({ files }: { files: readonly SentFile[] }) {
  if (files.length === 0) return null;
  return (
    <ul aria-label="Files it would send" className="space-y-2">
      {files.map((file) => (
        <li key={file.attachmentId}>
          <SentFileCard compact file={file} />
        </li>
      ))}
    </ul>
  );
}

/**
 * A share as a list row shows it under the request: the same sentence and text its card in the
 * conversation shows, so the person reads the same thing in both places before they answer.
 */
export function ShareDetails({
  action,
  className,
}: {
  action: ShareAction;
  className?: string;
}) {
  const share = shareOf(action);
  if (!share || (!share.caption && !share.text && share.files.length === 0))
    return null;
  return (
    <div className={cn("space-y-2", className)}>
      {share.caption ? (
        <p className="text-muted-foreground text-sm">{share.caption}</p>
      ) : null}
      {share.text || share.files.length > 0 ? (
        <ShareText
          files={share.files}
          forBot={share.forBot}
          text={share.text}
        />
      ) : null}
    </div>
  );
}
