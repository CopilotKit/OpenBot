/**
 * The rows of the more (...) menu at the end of a Bot's main chat's bar, or a subthread's, in the new design: the
 * design's conversation menu (`#chatMore`), in its order, with a line between its groups. Each row is something that
 * happens when it is pressed: a phone screen, or the web app's page where the phone has none (./chat-extras.ts).
 *
 * - A main chat ("Chat options"): New subthread, Add people where the server offers shared conversations, Files and
 *   links where it lists a conversation's files; then Tasks, Routines and Goals; then Bot settings, Global settings and
 *   OpenBot home.
 * - A subthread ("Subthread options"): Back to {Bot}, Participants (its Bots, each to mention there, and Mention a Bot
 *   or Take over, app/participants.tsx), People in this group for a group (its details) or Add people likewise, Files
 *   and links likewise; then the subthread's own rows (src/subthreads/menu.ts): Rename, Pin, Move to…, Schedule a
 *   routine, with Bot settings and Global settings after them; then Archive, and Delete subthread or Leave group.
 *
 * Left out, with the reasons the design brief asks for: calls (the phone has no voice calls), the Bot's computer and
 * the canvas (not phone jobs, docs/app-guidelines.md), and the prototype's own Preview controls.
 */
import { PARTICIPANTS_WORDS } from "../shared-copy/participants";
import {
  type MenuItem,
  type SubthreadMenuId,
  type SubthreadMenuInput,
  subthreadMenu,
} from "../subthreads/menu";
import type { ChatExtraId } from "./chat-extras";

export type ChatPlaceKind = "main" | "subthread";

export type ChatMenuRowId =
  | "new-subthread"
  | "back-to-bot"
  | "participants"
  | "add-people"
  | "people-in-group"
  | "bot-settings"
  | ChatExtraId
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
  files = false,
  group = false,
  subthread,
}: {
  /** It opens as a group (two Bots or more): People in this group opens its details, in Add people's place. */
  group?: boolean;
  kind: ChatPlaceKind;
  botName: string;
  /** The server offers this person shared conversations, and this one can start one (not a group, not a task's). */
  addPeople: boolean;
  /** The server lists a conversation's files and links (`conversationFiles`). */
  files?: boolean;
  /** In a subthread, what its own rows need to know of it; without it, only the settings follow. */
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
  // A subthread's Bots, as the web app's Subthread options opens them (the design's `teamContent`), group or not.
  if (kind === "subthread")
    rows.push({
      id: "participants",
      title: PARTICIPANTS_WORDS.title,
      image: "person.2",
    });
  // The design's people row: a group's own people and Bots (its details), else starting one where offered.
  if (group)
    rows.push({
      id: "people-in-group",
      title: "People in this group",
      image: "person.2",
    });
  else if (addPeople)
    rows.push({
      id: "add-people",
      title: "Add people",
      image: "person.badge.plus",
    });
  if (files)
    rows.push({ id: "files", title: "Files and links", image: "folder" });
  const settings = (group: number): ChatMenuRow[] => [
    {
      id: "bot-settings",
      title: "Bot settings",
      image: "slider.horizontal.3",
      group,
    },
    {
      id: "global-settings",
      title: "Global settings",
      image: "gearshape",
      group,
    },
  ];
  if (kind === "main")
    return [
      ...rows,
      { id: "tasks", title: "Tasks", image: "checklist", group: 1 },
      { id: "routines", title: "Routines", image: "repeat", group: 1 },
      { id: "goals", title: "Goals", image: "target", group: 1 },
      ...settings(2),
      { id: "home", title: "OpenBot home", image: "house", group: 2 },
    ];
  if (!subthread) return [...rows, ...settings(1)];
  // The design's order: the subthread's own rows, the settings last among them, then Archive and Delete or Leave.
  const own = subthreadMenu(subthread);
  const firstLater = own.findIndex((row) => row.group === 2);
  const at = firstLater < 0 ? own.length : firstLater;
  return [...rows, ...own.slice(0, at), ...settings(1), ...own.slice(at)];
}
