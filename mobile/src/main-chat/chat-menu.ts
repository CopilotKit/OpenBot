/**
 * The rows of the more (...) menu at the end of a Bot's main chat's bar, or a subthread's, in the new design: the
 * design's conversation menu (`#chatMore`), keeping only the jobs the phone really does through the server. Each row
 * is something that happens when it is pressed; none is drawn for a job the phone can't do.
 *
 * - A main chat ("Chat options"): New subthread, Add people where the server offers shared conversations, Bot settings.
 * - A subthread ("Subthread options"): Back to {Bot}, Add people likewise, Bot settings.
 *
 * Left out, with the reasons the design brief asks for: calls (the phone has no voice calls), the Bot's computer, files
 * and canvas (not phone jobs, docs/app-guidelines.md), Tasks, Routines and Goals (the Bots tab's own screens), Rename,
 * Pin, Move, Archive and Delete of a subthread (the Subthreads list's own rows).
 */

export type ChatPlaceKind = "main" | "subthread";

export type ChatMenuRowId =
  | "new-subthread"
  | "back-to-bot"
  | "add-people"
  | "bot-settings";

export type ChatMenuRow = {
  id: ChatMenuRowId;
  title: string;
  /** The SF Symbol iOS draws beside it. */
  image: "plus.bubble" | "chevron.backward" | "person.badge.plus" | "gearshape";
};

/** The menu's own name, for a screen reader: the design's `aria-label`s. */
export function chatMenuLabel(kind: ChatPlaceKind): string {
  return kind === "main" ? "Chat options" : "Subthread options";
}

export function chatMenuRows({
  kind,
  botName,
  addPeople,
}: {
  kind: ChatPlaceKind;
  botName: string;
  /** The server offers this person shared conversations, and this one can start one (not a group, not a task's). */
  addPeople: boolean;
}): ChatMenuRow[] {
  const rows: ChatMenuRow[] = [
    kind === "main"
      ? { id: "new-subthread", title: "New subthread", image: "plus.bubble" }
      : {
          id: "back-to-bot",
          title: `Back to ${botName}`,
          image: "chevron.backward",
        },
  ];
  if (addPeople)
    rows.push({
      id: "add-people",
      title: "Add people",
      image: "person.badge.plus",
    });
  rows.push({ id: "bot-settings", title: "Bot settings", image: "gearshape" });
  return rows;
}
