/**
 * The rows of the more (...) menu at the end of a Bot's main chat's bar, or a subthread's, in the new design: the
 * design's conversation menu (`#chatMore`), keeping only the jobs the phone really does through the server. Each row
 * is something that happens when it is pressed; none is drawn for a job the phone can't do.
 *
 * - A main chat ("Chat options"): New subthread, Add people where the server offers shared conversations, Bot settings.
 * - A subthread ("Subthread options"): Back to {Bot}, Add people likewise, then the subthread's own rows in the design's
 *   order (src/subthreads/menu.ts): Rename, Pin, Move to…, Schedule a routine, with Bot settings after them, then
 *   Archive, and Delete subthread or Leave group.
 *
 * Left out, with the reasons the design brief asks for: calls (the phone has no voice calls), the Bot's computer, files
 * and canvas (not phone jobs, docs/app-guidelines.md), Tasks, Routines and Goals (the Bots tab's own screens).
 */
import {
  type MenuItem,
  type SubthreadMenuId,
  type SubthreadMenuInput,
  subthreadMenu,
} from "../subthreads/menu";

export type ChatPlaceKind = "main" | "subthread";

export type ChatMenuRowId =
  | "new-subthread"
  | "back-to-bot"
  | "add-people"
  | "bot-settings"
  | SubthreadMenuId;

export type ChatMenuRow = MenuItem<ChatMenuRowId>;

/** The menu's own name, for a screen reader: the design's `aria-label`s. */
export function chatMenuLabel(kind: ChatPlaceKind): string {
  return kind === "main" ? "Chat options" : "Subthread options";
}

export function chatMenuRows({
  kind,
  botName,
  addPeople,
  subthread,
}: {
  kind: ChatPlaceKind;
  botName: string;
  /** The server offers this person shared conversations, and this one can start one (not a group, not a task's). */
  addPeople: boolean;
  /** In a subthread, what its own rows need to know of it; without it, only Bot settings follows. */
  subthread?: SubthreadMenuInput;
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
  const settings: ChatMenuRow = {
    id: "bot-settings",
    title: "Bot settings",
    image: "gearshape",
  };
  if (kind !== "subthread" || !subthread) return [...rows, settings];
  // The design's order: the subthread's own rows, Bot settings last among them, then Archive and Delete or Leave.
  const own = subthreadMenu(subthread);
  const firstLater = own.findIndex((row) => row.group === 2);
  const at = firstLater < 0 ? own.length : firstLater;
  return [
    ...rows,
    ...own.slice(0, at),
    { ...settings, group: 1 },
    ...own.slice(at),
  ];
}
