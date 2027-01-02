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
 * - Any other conversation (a shared conversation started from New chat, an older chat or group, a task's own
 *   conversation): the same Subthread options, less Back to {Bot} and Participants, which only a subthread has. So
 *   every conversation that isn't a main chat has Pin, Rename, Archive and Leave group or Delete on its own bar, as the
 *   web app's Subthread options and its group's options have them (`barMenuKind`).
 * - A shared conversation or a group never has Participants, Move to… or Schedule a routine (the web app's group
 *   options leave them out: a routine runs into a conversation with one Bot).
 *
 * Left out, with the reasons the design brief asks for: calls (the phone has no voice calls), the Bot's computer and
 * the canvas (not phone jobs, docs/app-guidelines.md), and the prototype's own Preview controls.
 */
import { PARTICIPANTS_WORDS } from "../shared-copy/participants";
import { PEOPLE_IN_GROUP } from "../shared-copy/people-actions";
import {
  type MenuItem,
  type SubthreadMenuId,
  type SubthreadMenuInput,
  subthreadMenu,
} from "../subthreads/menu";
import type { ChatExtraId } from "./chat-extras";
import { chatPlaceOf, type PlacedConversation } from "./place";

/** A Bot's main chat, a subthread, or any other conversation. */
export type ChatPlaceKind = "main" | "subthread" | "conversation";

/**
 * WHICH MENU A CONVERSATION'S BAR ENDS IN, in the new design: every conversation has one. A main chat has Chat options,
 * a subthread and everything else Subthread options.
 *
 * FOUND (1.5 restore, Jan 2027): the bar's menu was drawn only for a main chat or a subthread, so on the phone a shared
 * conversation started from New chat, an older chat and an older group had no Leave group, Pin, Rename or Archive at
 * all, and "All subthread options" on such a row opened a sheet without them.
 */
export function barMenuKind(conversation: PlacedConversation): ChatPlaceKind {
  return chatPlaceOf(conversation)?.kind ?? "conversation";
}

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

/**
 * Where People in this group goes, as the conversation's heading opens it: a shared conversation's people (add,
 * remove, Make owner, Leave), else a group's details (its Bots, and starting a shared conversation with them).
 *
 * FOUND (1.5 restore, Jan 2027): a shared conversation's "All subthread options" opened the plain group's details,
 * with nobody in it to add and no Leave.
 */
export function peopleRowScreen(
  shared: boolean,
): "/conversation-people" | "/conversation-info" {
  return shared ? "/conversation-people" : "/conversation-info";
}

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
  shared = false,
  subthread,
}: {
  /** It opens as a group (two Bots or more, or shared): People in this group opens its people, in Add people's place. */
  group?: boolean;
  /** A shared conversation: no Participants, as the web app's group options leave it out. */
  shared?: boolean;
  kind: ChatPlaceKind;
  /**
   * The Bot Back goes to (../shared-copy/way-back.ts), by name. Null where none of its Bots is the person's: no
   * Back to {Bot} and no Bot settings, so no row names or opens a Bot they can't use. The bar's own back goes where
   * they came from.
   */
  botName: string | null;
  /** The server offers this person shared conversations, and this one can start one (not a group, not a task's). */
  addPeople: boolean;
  /** The server lists a conversation's files and links (`conversationFiles`). */
  files?: boolean;
  /** In a subthread, what its own rows need to know of it; without it, only the settings follow. */
  subthread?: SubthreadMenuInput;
}): ChatMenuRow[] {
  const rows: ChatMenuRow[] = [];
  if (kind === "main")
    rows.push({
      id: "new-subthread",
      title: "New subthread",
      image: "plus.bubble",
    });
  else if (kind === "subthread" && botName !== null)
    rows.push({
      id: "back-to-bot",
      title: `Back to ${botName}`,
      image: "chevron.backward",
    });
  // A subthread's Bots, as the web app's Subthread options opens them (the design's `teamContent`): never a shared one's.
  if (kind === "subthread" && !shared)
    rows.push({
      id: "participants",
      title: PARTICIPANTS_WORDS.title,
      image: "person.2",
    });
  // The design's people row: a group's own people and Bots (its details), else starting one where offered.
  if (group)
    rows.push({
      id: "people-in-group",
      // The sheet it opens has the same title (people-sheet.tsx): one wording.
      title: PEOPLE_IN_GROUP,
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
  const settings = (group: number): ChatMenuRow[] => {
    const botSettings: ChatMenuRow = {
      id: "bot-settings",
      title: "Bot settings",
      image: "slider.horizontal.3",
      group,
    };
    const globalSettings: ChatMenuRow = {
      id: "global-settings",
      title: "Global settings",
      image: "gearshape",
      group,
    };
    // No Bot of theirs in it: no Bot settings, so none opens a Bot they can't use.
    return botName === null ? [globalSettings] : [botSettings, globalSettings];
  };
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
