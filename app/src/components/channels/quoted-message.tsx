import { useId } from "react";
import {
  Message,
  MessageContent,
  MessageHeader,
} from "@/components/ui/message";
import {
  BotMarkdown,
  markdownComponents,
  markdownPlugins,
  replyRemarkPlugins,
} from "@/lib/markdown";

/**
 * A Bot's words quoted outside the conversation: the dialog's text size, headings no larger than the
 * text, a quote's spacing, and a wide table scrolling inside the quote, never past it. As `SkillFiles`
 * sets a SKILL.md.
 */
const QUOTED_MARKDOWN =
  "min-w-0 break-words text-sm [&_h1]:text-sm [&_h2]:text-sm [&_h3]:text-sm [&_li]:my-0 [&_ol]:my-1 [&_p]:my-1 [&_ul]:my-1 [&_[data-streamdown=table-wrapper]]:my-2 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0";

/**
 * One message quoted out of a conversation, with who said it: the speaker heads the message and the
 * message sits under it, as one group named by its speaker, the way the group conversation, Slack and
 * a meeting transcript set a message under its author's name.
 *
 * WHY ONE COMPONENT. A message can start with a heading, a table or a list. Written as "Bot: " in
 * front of it, the label was a word left alone on its own line, with the Bot's title starting on the
 * next: it read as a stray word, not as whose message it was. Every place that quotes a message with
 * its speaker draws it here, so none draws the label as text in front of the message again.
 *
 * `markdown` draws the words as the conversation draws a Bot's reply (`BotMarkdown`, a line ending
 * kept as a line break). Without it the words are shown as written, line breaks included, as a
 * person's message is in the transcript.
 */
export function QuotedMessage({
  speaker,
  text,
  markdown = false,
}: {
  speaker: string;
  text: string;
  markdown?: boolean;
}) {
  const id = useId();
  return (
    <Message aria-labelledby={id} role="group">
      <MessageContent className="gap-1">
        <MessageHeader className="px-0" id={id}>
          {speaker}
        </MessageHeader>
        {markdown ? (
          <BotMarkdown
            className={QUOTED_MARKDOWN}
            components={markdownComponents}
            controls={false}
            mode="static"
            plugins={markdownPlugins}
            remarkPlugins={replyRemarkPlugins}
          >
            {text}
          </BotMarkdown>
        ) : (
          <p className="whitespace-pre-wrap text-pretty [overflow-wrap:anywhere]">
            {text}
          </p>
        )}
      </MessageContent>
    </Message>
  );
}
