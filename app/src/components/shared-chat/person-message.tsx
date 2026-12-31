import type { SentFile } from "@/lib/computers/sent-file";
import { cn } from "@/lib/utils";
import { MessageFile } from "./message-file";
import { PersonFace } from "./person-face";

/** The conversation's words: 15.5px on a 1.62 line, 16px on 1.55 on a phone (the design's `#log`). */
const WORDS =
  "text-(length:--text-conversation)/(--text-conversation--line-height) tracking-[-.013em] phone:text-[16px]/[1.55]";

/**
 * Another person's message in a shared conversation, in the new design (the design's
 * `fromPerson`): their 25px face and name over the words, 13.5px at 560, then the words as the
 * conversation sets them, and any files they sent under them. A message right after another of
 * theirs carries no name (`labelledLines`), so a run of them reads as one speaker.
 *
 * A group named for the person, so a screen reader hears whose words these are with or without the
 * label.
 */
export function PersonMessage({
  name,
  labelled,
  continues = false,
  text,
  files,
}: {
  name: string;
  /** The first of a run of their messages: headed with their face and name. */
  labelled: boolean;
  /** Their next message follows straight on, unlabelled: the run is spaced as one speaker's. */
  continues?: boolean;
  text: string;
  files?: readonly SentFile[];
}) {
  return (
    <div
      aria-label={name}
      /*
       * 22px above and below (`.personMessage`), collapsing with its neighbours' margins as the
       * design's transcript does; within a run, a paragraph's 13px between messages (`#log p`).
       */
      className={cn(
        WORDS,
        labelled ? "mt-[22px]" : "mt-0",
        continues ? "mb-[13px]" : "mb-[22px]",
      )}
      data-labelled={labelled || undefined}
      data-slot="person-message"
      role="group"
    >
      {labelled ? (
        <div
          className="mt-[2px] mb-[10px] flex items-center gap-1.5 text-[13.5px] font-[560] text-foreground wrap-anywhere"
          data-slot="speaker"
        >
          <PersonFace name={name} />
          {name}
        </div>
      ) : null}
      {text ? (
        <p className="m-0 whitespace-pre-wrap text-pretty wrap-anywhere">
          {text}
        </p>
      ) : null}
      {files?.map((file) => (
        <MessageFile file={file} key={file.attachmentId} />
      ))}
    </div>
  );
}

/**
 * The reader's own message in a shared conversation: the sent bubble, on the right, in the Bot's
 * message colour (`bot-message`), 24px corners and 11px by 17px inside (22px and 10px by 15px on a
 * phone), with any files they sent as rows inside it. No name: the side says who sent it.
 */
export function SentMessage({
  text,
  files,
  sending = false,
}: {
  text: string;
  files?: readonly SentFile[];
  /** Written here as it was sent, and not read back from the server yet. */
  sending?: boolean;
}) {
  const carries = (files?.length ?? 0) > 0;
  return (
    <div className="flex justify-end" data-slot="sent-message">
      <div
        aria-busy={sending || undefined}
        className={cn(
          "max-w-[80%] rounded-bubble bg-bot-message px-[17px] py-[11px] text-(length:--text-bubble)/(--text-bubble--line-height) tracking-[-.013em] wrap-anywhere phone:max-w-[92%] phone:rounded-bubble-phone phone:px-[15px] phone:py-[10px] phone:text-[16px]/[1.49]",
          carries && "min-w-[min(264px,93%)] px-3 py-2.5",
        )}
      >
        {text ? (
          <p className="m-0 whitespace-pre-wrap text-pretty">{text}</p>
        ) : null}
        {files?.map((file) => (
          <MessageFile file={file} key={file.attachmentId} />
        ))}
      </div>
    </div>
  );
}
