import type { SentFile } from "@/lib/computers/sent-file";
import { cn } from "@/lib/utils";
import { type Mentionable, MentionText } from "./mention-text";
import { MessageFile } from "./message-file";
import { PersonFace } from "./person-face";

/**
 * Where a person's message sits among the transcript's lines, which stand 20px apart: 22px above
 * the first of a run and below its last (the design's `.personMessage`), and a paragraph's 13px
 * (`#log p`) between the messages of one run.
 */
export function personMessageSpacing(labelled: boolean, continues: boolean) {
  return cn(labelled ? "mt-[2px]" : "-mt-[7px]", !continues && "mb-[2px]");
}

/**
 * Another person's message in a shared conversation, in the new design (the design's
 * `fromPerson`): their 25px face and name over the words, 13.5px at 560, then the words as the
 * conversation sets them (15.5px on a 1.62 line; 16px on 1.55 on a phone), and any files they sent
 * under them. A message right after another of theirs carries no name (`labelledLines`), so a run
 * of them reads as one speaker.
 *
 * An article named for the person, so a screen reader hears whose words these are with or without
 * the label.
 */
export function PersonMessage({
  name,
  labelled,
  text,
  files,
  mentionable = [],
}: {
  name: string;
  /** The first of a run of their messages: headed with their face and name. */
  labelled: boolean;
  text: string;
  files?: readonly SentFile[];
  /** The people and Bots in the conversation: each one the words mention is drawn as a chip. */
  mentionable?: readonly Mentionable[];
}) {
  return (
    <article
      aria-label={name}
      className="text-conversation phone:text-16 phone:leading-[1.55]"
      data-labelled={labelled || undefined}
      data-slot="person-message"
    >
      {labelled ? (
        <div
          className="mt-[2px] mb-[10px] flex items-center gap-1.5 text-13.5 font-[560] text-foreground wrap-anywhere"
          data-slot="speaker"
        >
          <PersonFace name={name} />
          {name}
        </div>
      ) : null}
      {text ? (
        <p className="m-0 whitespace-pre-wrap text-pretty wrap-anywhere">
          <MentionText mentionable={mentionable} text={text} />
        </p>
      ) : null}
      {files?.map((file) => (
        <MessageFile file={file} key={file.attachmentId} />
      ))}
    </article>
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
  mentionable = [],
}: {
  text: string;
  files?: readonly SentFile[];
  /** The people and Bots in the conversation: each one the words mention is drawn as a chip. */
  mentionable?: readonly Mentionable[];
}) {
  const carries = (files?.length ?? 0) > 0;
  return (
    <div className="flex justify-end" data-slot="sent-message">
      <div
        className={cn(
          "max-w-[80%] rounded-bubble bg-bot-message text-bubble wrap-anywhere phone:max-w-[92%] phone:rounded-bubble-phone phone:text-16 phone:leading-[1.49]",
          carries
            ? "min-w-[min(264px,93%)] px-3 py-2.5"
            : "px-[17px] py-[11px] phone:px-[15px] phone:py-[10px]",
        )}
      >
        {text ? (
          <p className="m-0 whitespace-pre-wrap text-pretty">
            <MentionText mentionable={mentionable} text={text} />
          </p>
        ) : null}
        {files?.map((file) => (
          <MessageFile file={file} key={file.attachmentId} />
        ))}
      </div>
    </div>
  );
}
