import type { TaskListEntry } from "@/lib/api/generated/model";

/**
 * WHERE AN ENTRY OPENS: ONE RULE FOR EVERY SURFACE THAT LISTS IT. The Tasks list, the Needs you
 * sheet, the morning brief's card and a look's card all ask this, so an entry opens the same place
 * wherever it is shown, and one with nowhere to go never looks as if it goes somewhere.
 *
 * Built from the entry's own ids, as the server sends them (api/openapi/tasks.yaml), never guessed:
 *
 * - `conversation`: it has a conversation, where it is answered or worked on. An approval the Chief
 *   of Staff's look raised is filed under the Chief of Staff's own conversation, which draws its card.
 * - `source`: no conversation, but a page in the app it came from (the email, the Slack message), as
 *   the Tasks list's "Open gmail.com" has it. Only a web address: anything else is no place.
 * - `answer`: anything waiting on the person with neither, answered on its own row on the Tasks list
 *   and in Needs you: a run paused at its limit (its card opens under the row, `PausedEntryRow`), an
 *   approval (what it would do and Allow / Deny open under the row, `AnswerHereRow`), a question
 *   (its answer box), a stalled hand-off (its Bot's Activity). From elsewhere, a link to that row.
 * - null: nowhere to open. Drawn as plain text.
 *
 * Found from a person's report (21 Dec 2026): two approvals a Bot raised in a run with no conversation
 * of theirs sat in Needs you with no control at all, "nothing i can do about it". Something that waits
 * on the person always has an answer within reach: the leaders answer a waiting approval in place
 * (Cursor's Accept / Reject on its notification, OpenBot Mobile's Allow / Deny on the row) or open the
 * run it stopped (Claude's and ChatGPT's scheduled tasks).
 *
 * Found in dogfooding (18 Dec 2026): a brief named eight things that needed the person, none of which
 * could be opened, and the Tasks list's titles showed a link's pointer that went nowhere. The leaders
 * give each item in a summary a link to its exact source (Slack's daily recap, Copilot in Outlook),
 * and a scheduled run's asks live in a chat of its own (ChatGPT's tasks, Grok's automations).
 */
export type EntryPlace =
  | {
      kind: "conversation";
      channelId: string;
      /**
       * An approval's id: the conversation is taken to its card and marks it (`showInChat`), as
       * Microsoft Teams' activity feed jumps to the message and Slack marks a linked one. Without it,
       * the conversation opens where it would.
       */
      approvalId?: string;
    }
  | { kind: "source"; href: string }
  | { kind: "answer"; entryId: string }
  /** Something a Bot found, still open: its own page, where the person's reply starts its conversation. */
  | { kind: "item"; itemId: string }
  | null;

/** The entry's fields the rule reads, so a brief's recorded entry and a list row both answer it. */
export type PlacedEntry = Pick<
  TaskListEntry,
  "id" | "conversationId" | "link"
> &
  Partial<Pick<TaskListEntry, "kind" | "sourceId" | "state">> & {
    pausedRun?: TaskListEntry["pausedRun"];
  };

export function entryPlace(
  entry: PlacedEntry,
  options: {
    /**
     * The server offers an item's own page (`useItemConversations`): a found item still open opens
     * there, ahead of the page it was read from, which the item's page links to.
     */
    itemPages?: boolean;
  } = {},
): EntryPlace {
  if (
    options.itemPages &&
    entry.kind === "item" &&
    entry.state === "needs_you" &&
    entry.sourceId &&
    !entry.conversationId
  )
    return { kind: "item", itemId: entry.sourceId };
  if (entry.conversationId)
    return entry.kind === "approval" && entry.sourceId
      ? {
          kind: "conversation",
          channelId: entry.conversationId,
          approvalId: entry.sourceId,
        }
      : { kind: "conversation", channelId: entry.conversationId };
  const source = webAddress(entry.link);
  if (source) return { kind: "source", href: source };
  if (
    entry.pausedRun ||
    answeredOnItsRow(entry) ||
    askedWithNoConversation(entry)
  )
    return { kind: "answer", entryId: entry.id };
  return null;
}

/**
 * Waiting on the person, with no conversation and no page to open, and answered on its row: an
 * approval, a question, a stalled hand-off.
 */
export function answeredOnItsRow(entry: PlacedEntry): boolean {
  return (
    entry.state === "needs_you" &&
    !entry.conversationId &&
    !webAddress(entry.link) &&
    (entry.kind === "approval" ||
      entry.kind === "question" ||
      entry.kind === "handoff")
  );
}

/**
 * A Bot's own question or yes-or-no where no conversation shows its thread (a card with none: a
 * check-in's look, whose Bot asked with AG-UI's interrupt). The server answers it on its Inbox row
 * (`answeredIn: here`), so it opens there, never nowhere.
 */
function askedWithNoConversation(entry: PlacedEntry): boolean {
  return (
    entry.state === "needs_you" &&
    entry.kind === "card" &&
    !entry.conversationId &&
    !webAddress(entry.link)
  );
}

/** The link as a web page's address, or null for none, or for anything that isn't http(s). */
function webAddress(link: string | null | undefined): string | null {
  if (!link) return null;
  try {
    const url = new URL(link);
    return url.protocol === "https:" || url.protocol === "http:" ? link : null;
  } catch {
    return null;
  }
}
