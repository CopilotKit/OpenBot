/**
 * What the dock says of a request's subject: its one line in a row, a title or a screen reader's name, and what a card
 * says under its heading. The server gives a question's words whole as the subject, markdown and all, so these read it
 * with the phone's markdown parser (../plain-markdown).
 *
 * Kept apart from ./dock-words, whose rules load nothing but the phone's own files: the root's `bun test` runs those
 * without the phone's install, and the parser's packages are the phone's only (tests/phone-only-packages.test.ts).
 * These are tested with the phone's packages (tests/with-packages/dock-subject.check.ts).
 */
import type { BotRequest } from "../api/generated/model";
import { leadOf, plainMarkdown } from "../plain-markdown";

/**
 * A request's subject in one line, as a row, a title or a screen reader says it: the plain words of
 * what the Bot wrote, never its `**` or its "- ".
 */
export const subjectLine = (request: Pick<BotRequest, "subject">) =>
  plainMarkdown(request.subject);

/**
 * What a request says under its heading, in markdown: the subject's words past its first paragraph
 * (a list of the choices, say), then the message. A card heads itself with the first paragraph.
 */
export const askedUnder = (request: Pick<BotRequest, "subject" | "message">) =>
  [leadOf(request.subject).rest, request.message?.trim()]
    .filter(Boolean)
    .join("\n\n");

/** A row's title in the list: its subject, with its work's title when another row has the same subject. */
export function rowTitle(
  request: Pick<BotRequest, "subject" | "job">,
  subjects: readonly (string | undefined)[],
): string {
  return subjects.filter((one) => one === request.subject).length > 1 &&
    request.job?.title
    ? `${subjectLine(request)} · ${request.job.title}`
    : subjectLine(request);
}
