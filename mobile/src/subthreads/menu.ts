/**
 * A SUBTHREAD'S MENUS, AS ONE MODEL: the rows of the menu a row in the Subthreads list opens (its options button and a
 * long press) and of the more (...) menu on an open subthread's bar, in the design's order, with the words and system
 * symbols each draws. The row, the bar and the long-press preview all draw from here, so a row is offered in one place
 * and never drawn dead in another.
 *
 * The design's row menu (Subthread options on a row): Open subthread, Pin, Rename, Move up and down among the pins, All
 * subthread options, then Archive and Delete. Its bar menu on a subthread: Back to {Bot}, Add people, then Rename, Pin,
 * Move to…, Schedule a routine (Edit routine where one reports here), Bot settings, then Archive, and Delete subthread
 * (Delete group for a group or a shared conversation, as its question asks), or Leave group for somebody who didn't
 * start it.
 *
 * What the server allows decides what is drawn (shared/conversation-actions.ts, updateConversation,
 * deleteConversation): Rename and Delete only for the person who started it (`canRename`), Leave in its place for
 * anybody else; Move to… only where the server changes a conversation's Bot and the rule there allows it, and never
 * while a Bot drives it (the design's `human(c)`); Archive only where the server keeps the person's own order.
 */
import type { MenuAction } from "@expo/ui/community/menu";
import {
  DELETE_BY_KIND,
  mayMoveConversation,
} from "../shared-copy/conversation-actions";

/** The SF Symbols these menus draw. */
export type MenuImage =
  | "arrow.up.right"
  | "pin"
  | "pin.slash"
  | "pencil"
  | "arrow.up"
  | "arrow.down"
  | "ellipsis"
  | "archivebox"
  | "tray.and.arrow.up"
  | "trash"
  | "arrow.right"
  | "repeat"
  | "rectangle.portrait.and.arrow.right"
  | "plus.bubble"
  | "chevron.backward"
  | "person.badge.plus"
  | "gearshape"
  | "slider.horizontal.3"
  | "folder"
  | "checklist"
  | "target"
  | "house"
  | "person.2";

export type MenuItem<Id extends string> = {
  id: Id;
  title: string;
  image: MenuImage;
  /** Drawn in the alert colour, last: Delete and Leave. */
  destructive?: boolean;
  /** Starts a new group, with a line before it. */
  group?: number;
};

export type RowMenuId =
  | "open"
  | "pin"
  | "rename"
  | "up"
  | "down"
  | "options"
  | "archive"
  | "remove";

/** What a row's menu needs to know of it. */
export type RowMenuInput = {
  pinned: boolean;
  archived: boolean;
  /** The person started it (`canRename`): Rename and Delete are theirs. */
  owner: boolean;
  /** Pinned and sortable: two or more pins are shown. */
  sortable: boolean;
  /** Its place among the pins shown, and how many are shown. */
  index: number;
  pins: number;
  /** The server keeps the person's own order, so it archives. */
  archive: boolean;
};

/** The design's row menu (`rowMenu`), for the options button, a long press and its preview. */
export function rowMenu(input: RowMenuInput): MenuItem<RowMenuId>[] {
  const items: (MenuItem<RowMenuId> | false)[] = [
    { id: "open", title: "Open subthread", image: "arrow.up.right" },
    {
      id: "pin",
      title: input.pinned ? "Unpin" : "Pin",
      image: input.pinned ? "pin.slash" : "pin",
    },
    input.owner && { id: "rename", title: "Rename", image: "pencil" },
    input.sortable &&
      input.index > 0 && { id: "up", title: "Move up", image: "arrow.up" },
    input.sortable &&
      input.index + 1 < input.pins && {
        id: "down",
        title: "Move down",
        image: "arrow.down",
      },
    { id: "options", title: "All subthread options", image: "ellipsis" },
    input.archive && {
      id: "archive",
      title: input.archived ? "Unarchive" : "Archive",
      image: input.archived ? "tray.and.arrow.up" : "archivebox",
      group: 1,
    },
    input.owner && {
      id: "remove",
      title: "Delete",
      image: "trash",
      destructive: true,
      group: 1,
    },
  ];
  return items.filter((item): item is MenuItem<RowMenuId> => item !== false);
}

export type SubthreadMenuId =
  | "rename"
  | "pin"
  | "move"
  | "schedule"
  | "archive"
  | "leave"
  | "remove";

/** What an open subthread's bar menu needs to know of it. */
export type SubthreadMenuInput = {
  /** The person started it (`canRename`); undefined when no list the phone holds says, which offers it. */
  owner: boolean | undefined;
  /** Pinned, and archived, as the list the phone holds says; undefined when none says, so neither is offered. */
  pinned: boolean | undefined;
  archived: boolean | undefined;
  /** The server changes a conversation's Bot (`conversationBotChange`). */
  botChange: boolean;
  botCount: number;
  /** A task's own conversation; undefined when unknown. */
  task: boolean | undefined;
  /** A Bot drives it. */
  botDrives: boolean;
  /** A routine reports here. */
  routine: boolean;
  /** The server keeps the person's own order, so it archives. */
  archive: boolean;
  /**
   * A shared conversation or a group: no Move to… and no Schedule a routine, as the web app's group options leave them
   * out (a routine runs into a conversation with one Bot, and a shared one is never moved).
   */
  group?: boolean;
};

/** The subthread's own rows of the design's bar menu (`conversationMenu`), after Back to {Bot} and Add people. */
export function subthreadMenu(
  input: SubthreadMenuInput,
): MenuItem<SubthreadMenuId>[] {
  const starter = input.owner !== false;
  const movable =
    mayMoveConversation({
      offered: input.botChange,
      botCount: input.botCount,
      startedByYou: input.owner,
      task: input.task,
      // A subthread is never a Bot's main chat.
      main: false,
    }) &&
    !input.botDrives &&
    input.group !== true;
  const items: (MenuItem<SubthreadMenuId> | false)[] = [
    starter && { id: "rename", title: "Rename", image: "pencil", group: 1 },
    input.pinned !== undefined && {
      id: "pin",
      title: input.pinned ? "Unpin" : "Pin",
      image: input.pinned ? "pin.slash" : "pin",
      group: 1,
    },
    movable && {
      id: "move",
      title: "Move to…",
      image: "arrow.right",
      group: 1,
    },
    input.group !== true && {
      id: "schedule",
      title: input.routine ? "Edit routine" : "Schedule a routine",
      image: "repeat",
      group: 1,
    },
    input.archive &&
      input.archived !== undefined && {
        id: "archive",
        title: input.archived ? "Unarchive" : "Archive",
        image: input.archived ? "tray.and.arrow.up" : "archivebox",
        group: 2,
      },
    starter
      ? {
          id: "remove",
          // What is deleted, as the question it opens names it (deleteKindOf: shared, or several Bots, is a group).
          title: DELETE_BY_KIND[input.group === true ? "group" : "subthread"]
            .menu,
          image: "trash",
          destructive: true,
          group: 2,
        }
      : {
          id: "leave",
          title: "Leave group",
          image: "rectangle.portrait.and.arrow.right",
          destructive: true,
          group: 2,
        },
  ];
  return items.filter(
    (item): item is MenuItem<SubthreadMenuId> => item !== false,
  );
}

/**
 * The items as the system menu draws them: each group after the first as an inline section, which iOS draws with a
 * line before it, as the design's `<hr>`.
 */
export function menuActions<Id extends string>(
  items: readonly MenuItem<Id>[],
): MenuAction[] {
  const out: MenuAction[] = [];
  let section: MenuAction[] | null = null;
  let current: number | undefined;
  for (const item of items) {
    const action: MenuAction = {
      id: item.id,
      title: item.title,
      image: item.image,
      ...(item.destructive ? { attributes: { destructive: true } } : {}),
    };
    if (item.group === undefined) {
      section = null;
      current = undefined;
      out.push(action);
      continue;
    }
    if (section === null || item.group !== current) {
      section = [];
      current = item.group;
      out.push({
        id: `section-${item.group}`,
        title: "",
        displayInline: true,
        subactions: section,
      });
    }
    section.push(action);
  }
  return out;
}
