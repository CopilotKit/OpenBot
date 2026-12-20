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
 * - `answer`: a run paused at its limit with no conversation, answered on the Tasks list, where its
 *   row opens its card (`PausedEntryRow`). From elsewhere, a link to that row on the list.
 * - null: nowhere to open. Drawn as plain text.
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
  | null;

/** The entry's fields the rule reads, so a brief's recorded entry and a list row both answer it. */
export type PlacedEntry = Pick<
  TaskListEntry,
  "id" | "conversationId" | "link"
> &
  Partial<Pick<TaskListEntry, "kind" | "sourceId">> & {
    pausedRun?: TaskListEntry["pausedRun"];
  };

export function entryPlace(entry: PlacedEntry): EntryPlace {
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
  if (entry.pausedRun) return { kind: "answer", entryId: entry.id };
  return null;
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
