/**
 * Written by scripts/generate-mobile-shared.ts from shared/participants.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
import { mentionLabel } from "./mention-words";

/**
 * A SUBTHREAD'S PARTICIPANTS, in one rule for the web app and the phone (the design's `teamContent`, from Subthread
 * options): the words, which Bots are listed, what each row says and does, and the row after the list.
 *
 * - Where the person can write (the design's `canCompose`: a subthread they drive), each Bot's row says "Mention in
 *   this subthread" and puts that Bot in the message box; after the list, "Mention a Bot" brings in another of their
 *   Bots, and only this subthread is shared with it.
 * - Where its Bot drives, the rows say who leads it and open each Bot's chat; after the list is Take over.
 * - Where the person drives but can't write now, the lead's row says "Lead Bot", and nothing follows the list.
 * - A Bot in it that the person can't use (no longer shared with them, or deleted) is never listed: the server would
 *   refuse a message to it, and its chat can't be opened.
 */
export const PARTICIPANTS_WORDS = {
  title: "Participants",
  /** A Bot in it, where the person can write: its row puts it in the message box. */
  mention: "Mention in this subthread",
  /** After the list: the box's @, to bring in another of the person's Bots. */
  bringIn: mentionLabel("other"),
  bringInNote: "Only this subthread is shared.",
  /** Where its Bot drives, the Bot leading it, and any other Bot in it. */
  leading: "Leading this subthread",
  lead: "Lead Bot",
  openChat: "Open chat",
  /** After the list, where its Bot drives. */
  takeOver: "Take over",
  takeOverNote: "Keep all messages, files and Bots.",
} as const;

/** A Bot's row: the Bot, the line under its name, and what pressing it does. */
export type ParticipantRow<T extends { id: string }> = {
  bot: T;
  note: string;
  /** `mention`: puts it in the message box. `open`: opens its chat. */
  does: "mention" | "open";
};

/** What follows the list: Mention a Bot, Take over, or nothing. */
export type ParticipantsAfter = "mention" | "take-over" | null;

export function participants<T extends { id: string }>({
  members,
  usable,
  botDrives,
  composes,
}: {
  /** The Bots in the subthread, its lead first, as the server lists them. */
  members: readonly string[];
  /** The Bots the person can use. */
  usable: readonly T[];
  /** Its Bot drives it now (the person hasn't taken it over). */
  botDrives: boolean;
  /** The person can write in its message box now. */
  composes: boolean;
}): { rows: ParticipantRow<T>[]; after: ParticipantsAfter } {
  const lead = members[0];
  const rows = [...new Set(members)].flatMap((id): ParticipantRow<T>[] => {
    const bot = usable.find((one) => one.id === id);
    if (!bot) return [];
    if (composes)
      return [{ bot, note: PARTICIPANTS_WORDS.mention, does: "mention" }];
    const note =
      id !== lead
        ? PARTICIPANTS_WORDS.openChat
        : botDrives
          ? PARTICIPANTS_WORDS.leading
          : PARTICIPANTS_WORDS.lead;
    return [{ bot, note, does: "open" }];
  });
  return {
    rows,
    after: composes ? "mention" : botDrives ? "take-over" : null,
  };
}
