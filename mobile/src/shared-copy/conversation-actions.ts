/**
 * Written by scripts/generate-mobile-shared.ts from shared/conversation-actions.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * Rename, Move to… and Delete of a conversation, said once for every app: the rule for who is offered Move to…, and
 * the words of each one's question. The web app's dialogs (app/src/components/channels/) and OpenBot Mobile's
 * subthread menus (its copy, mobile/src/shared-copy/conversation-actions.ts, written by
 * scripts/generate-mobile-shared.ts) read them here. It imports nothing, so the phone's copy is this file word for word.
 *
 * The server's rules (updateConversation, deleteConversation):
 * - Only the person who started a conversation renames it or changes its Bot (`canRename` on the list says so ahead).
 * - Its Bot changes only for a conversation with one Bot that isn't a task's own, and not while a Bot answers in it.
 * - Deleting one that other people are in takes only the caller out, as leaving does; they keep it.
 *
 * FOUND IN THE SWEEP (2026-12-31): the phone had no Rename, Move to… or Delete at all, and the web app kept these
 * words and the Move rule in files only it could read, so a phone built later would have written its own.
 */

/**
 * Whether a conversation can be moved to another Bot from an app: Move to… in its menu, This conversation beside it,
 * and the Bot switcher in its message box all ask this one rule.
 *
 * The leaders' rule, as the server keeps it (updateConversation's botId): ChatGPT and Claude move a chat you own into
 * another project, and it takes on that project's instructions and files. Here a conversation goes to another Bot,
 * which answers from then on with its own instructions, apps and memory. So it is offered:
 *
 * - where the server says it can carry a conversation's history to another Bot (`conversationBotChange`);
 * - for a conversation with one Bot. A group conversation keeps the Bots it was started with;
 * - to the person who started it, as only the owner of a chat moves it in ChatGPT and Claude. Anybody else in it sees
 *   it move with them;
 * - never for a task's own conversation, which stays with the Bot doing the task;
 * - never for a Bot's main chat, in any menu: it stays the person's one chat with that Bot, as it is never deleted
 *   either. Its subthreads move.
 *
 * A conversation the server refuses for another reason (one OpenBot made itself, or a Bot still working in it) is told
 * in the server's own words when the person asks.
 */
export function mayMoveConversation({
  offered,
  botCount,
  startedByYou,
  task,
  main,
}: {
  /** The server's `conversationBotChange`. */
  offered: boolean;
  /** How many Bots are in it. */
  botCount: number;
  /** Whether this person started it (`canRename`). Undefined while unknown, which offers it. */
  startedByYou: boolean | undefined;
  /** Whether it is a task's own conversation. */
  task: boolean | undefined;
  /** Whether it is a Bot's main chat (`main`). Required, so no menu forgets to ask. */
  main: boolean | undefined;
}): boolean {
  return (
    offered &&
    botCount === 1 &&
    startedByYou !== false &&
    task !== true &&
    main !== true
  );
}

/**
 * WHETHER DELETE AND LEAVE ARE OFFERED for a conversation, in every menu of every app: a list's row, a phone's held
 * row, the options at the top of a conversation, a group's options and the panel beside a conversation. One rule, so a
 * menu added later can't offer Delete where the others don't (app/tests/conversation-delete-offered).
 *
 * - A Bot's main chat: neither. It is the person's one chat with that Bot, and the server refuses deleting it
 *   (deleteConversation, 409).
 * - Every other conversation, whatever its kind (a subthread, an older or an imported conversation, a group, a shared
 *   one), offers Delete to whoever owns it, as every conversation did before main chats. In one other people are in,
 *   Delete takes only the caller out; nobody deletes it for everyone.
 * - Somebody who doesn't own it has Leave in Delete's place. The owner of a shared conversation has Leave beside
 *   Delete, as Slack, Google Chat and Teams offer an owner both; its Leave asks first.
 * - Owner unknown (a server that says neither `owner` nor `canRename`): Delete, as before; the server refuses anybody
 *   it must in its own words.
 */
export type ConversationEndings = { delete: boolean; leave: boolean };

export function conversationEndings({
  main,
  shared,
  owner,
}: {
  /** Whether it is a Bot's main chat (`main`). Required, so no menu forgets to ask. */
  main: boolean | undefined;
  /** Whether other people are in it (`shared`). */
  shared: boolean | undefined;
  /** Whether this person owns it (`owner`, else `canRename`); undefined while unknown. */
  owner: boolean | undefined;
}): ConversationEndings {
  if (main === true) return { delete: false, leave: false };
  if (owner === false) return { delete: false, leave: true };
  return { delete: true, leave: shared === true && owner === true };
}

/** How much of a name a delete question quotes before it is cut. */
const NAME_LIMIT = 60;

/** The first `limit` code units of `text`, without a trailing half character. */
function openingOf(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const opening = text.slice(0, limit);
  const last = opening.charCodeAt(opening.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? opening.slice(0, -1) : opening;
}

/**
 * The question deleting a conversation asks, naming it by what its list calls it. A conversation nobody has used yet
 * has no name to quote.
 */
export function deleteConversationQuestion(title: string): string {
  const trimmed = title.trim();
  if (!trimmed) return "Delete this conversation?";
  const shown =
    trimmed.length > NAME_LIMIT
      ? `${openingOf(trimmed, NAME_LIMIT).trimEnd()}…`
      : trimmed;
  return `Delete “${shown}”?`;
}

/**
 * What deleting it does: the conversation and its messages go, the Bot stays, and it can't be undone. Only a team has
 * other people in a conversation, and there deleting takes only the person out, as leaving does: the others keep it
 * (deleteConversation). The personal edition has one person, and an edition not known yet is told nothing that could
 * be wrong for either.
 */
export function deleteConversationOutcome(
  edition: "team" | "personal" | undefined,
): string {
  return edition === "team"
    ? "This deletes the conversation and all its messages. If other people are in it, only you leave, and they keep it. The Bot stays. You can't undo this."
    : "This deletes the conversation and all its messages. The Bot stays. You can't undo this.";
}

/** The server's cap on a chosen name, `MAX_CHOSEN_TITLE_GRAPHEMES`, so a name field stops where it does. */
export const MAX_CONVERSATION_NAME = 60;

/** Rename: its title, what an empty name does, and the field's placeholder. */
export const RENAME_CONVERSATION = {
  title: "Rename conversation",
  description: "Leave it empty to go back to the name OpenBot chose.",
  label: "Name",
  placeholder: "New conversation",
} as const;

/** Move to…: its title, and what moving it does, naming the Bot it has now where that is known. */
export const MOVE_CONVERSATION_TITLE = "Move conversation";

export function moveConversationDescription(
  botName: string | undefined,
): string {
  return `The Bot you choose gets everything said so far. It answers from now on with its own instructions, connectors and memory. Routines set in this conversation go with it. ${botName ?? "The Bot it has now"} keeps its own memory, proactive checks and goals.`;
}

/** Move to… while a Bot is still working in it: it moves once that's done. */
export function moveConversationBusy(botName: string): string {
  return `${botName} is still working here. Move the conversation once it's done, or stop it first.`;
}

/** Move to… while the move is on its way. */
export const MOVING_CONVERSATION = "Moving the conversation…";

/*
 * THE NEW DESIGN'S WORDS, for a subthread: the design's own titles, buttons and confirmations, where the old design
 * says "conversation" (above). OpenBot Mobile's subthread menus and the web app's new-design subthread list read them;
 * the old design keeps its words in both apps.
 */

/** Rename, in the new design: the design's sheet is a title, the Name field holding the name, and Save. */
export const RENAME_SUBTHREAD = {
  title: "Rename subthread",
  label: "Name",
  save: "Save",
} as const;

/** Move to…, in the new design: the design's sheet, its line, and its Bot search. */
export const MOVE_SUBTHREAD = {
  title: "Move subthread",
  description: "The Bot you choose gets this subthread and responds from here.",
  search: "Search your Bots",
  placeholder: "Search Bots",
} as const;

/**
 * What the new design's Delete is deleting: a group, which other people or several Bots are in and which opens on the
 * group screen, or a subthread of one Bot. A Bot's main chat is never deleted, so it has no kind here.
 */
export type DeleteKind = "group" | "subthread";

/** The kind of a conversation, by the rule the web app's `opensAsGroup` and the phone's people rules both keep. */
export function deleteKindOf({
  botCount,
  shared,
}: {
  /** How many Bots are in it. */
  botCount: number;
  /** Whether other people are in it. */
  shared: boolean | undefined;
}): DeleteKind {
  return shared === true || botCount > 1 ? "group" : "subthread";
}

/**
 * Delete, in the new design: its question, its button, what the list says once it's gone, and a refusal we word
 * ourselves, by what is deleted. The design asks "Delete subthread?" (P:8324); a group is asked about as a group.
 *
 * SEEN IN REAL USE: deleting a group chat asked "Delete subthread?".
 *
 * `menu` is the row that opens the question, in a conversation's options on the web app and the phone, so the row
 * names what the question does. SEEN ON THE PHONE: the owner of a group or a shared conversation was offered
 * "Delete subthread", which then asked "Delete group?".
 */
export const DELETE_BY_KIND = {
  confirm: "Delete",
  group: {
    menu: "Delete group",
    title: "Delete group?",
    unnamed: "This group",
    deleted: "Group deleted.",
    failed: "Couldn't delete this group.",
  },
  subthread: {
    menu: "Delete subthread",
    title: "Delete subthread?",
    unnamed: "This subthread",
    deleted: "Subthread deleted.",
    failed: "Couldn't delete this subthread.",
  },
} as const;

/**
 * What deleting it does, naming it as the design's question does, with what the server really does
 * (deleteConversation): as `deleteConversationOutcome` says it for the old design.
 */
export function deleteByKindOutcome(
  kind: DeleteKind,
  title: string,
  edition: "team" | "personal" | undefined,
): string {
  const trimmed = title.trim();
  const named = trimmed
    ? `“${trimmed.length > NAME_LIMIT ? `${openingOf(trimmed, NAME_LIMIT).trimEnd()}…` : trimmed}” and all its messages`
    : `${DELETE_BY_KIND[kind].unnamed} and all its messages`;
  const bots = kind === "group" ? "Its Bots stay." : "The Bot stays.";
  return edition === "team"
    ? `${named} will be deleted. If other people are in it, only you leave, and they keep it. ${bots} You can't undo this.`
    : `${named} will be deleted. ${bots} You can't undo this.`;
}

/** Leave group, in the new design: the design's question, what it does, and its button. */
export const LEAVE_SUBTHREAD = {
  title: "Leave this group?",
  confirm: "Leave",
} as const;

export function leaveSubthreadOutcome(title: string): string {
  const trimmed = title.trim();
  return `You’ll lose access to ${trimmed || "this group"}. Everyone else keeps the conversation.`;
}
