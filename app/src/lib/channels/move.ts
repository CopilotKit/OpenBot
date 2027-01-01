import { offersDeleteAndMove } from "@openbot/shared/main-chat";

/**
 * Whether a conversation can be moved to another Bot from this app: Move to… in its menu, This
 * conversation beside it, and the Bot switcher in its message box all ask this one rule.
 *
 * The leaders' rule, as the server keeps it (updateConversation's botId): ChatGPT and Claude move a
 * chat you own into another project, and it takes on that project's instructions and files. Here a
 * conversation goes to another Bot, which answers from then on with its own instructions, apps and
 * memory. So it is offered:
 *
 * - where the server says it can carry a conversation's history to another Bot
 *   (`conversationBotChange`);
 * - for a conversation with one Bot. A group conversation keeps the Bots it was started with;
 * - to the person who started it, as only the owner of a chat moves it in ChatGPT and Claude.
 *   Anybody else in it sees it move with them;
 * - never for a task's own conversation, which stays with the Bot doing the task;
 * - never for a Bot's main chat, in any menu (`offersDeleteAndMove`). Its subthreads move.
 *
 * A conversation the server refuses for another reason (one OpenBot made itself, or a Bot still
 * working in it) is told in the server's own words when the person asks.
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
    offersDeleteAndMove({ main })
  );
}

/**
 * Whether Delete is offered for a conversation, in any of this app's menus: everywhere but a Bot's
 * main chat (`offersDeleteAndMove`). Its subthreads are deleted as any conversation is.
 */
export function mayDeleteConversation({
  main,
}: {
  /** Whether it is a Bot's main chat (`main`). */
  main?: boolean;
}): boolean {
  return offersDeleteAndMove({ main });
}

/**
 * Whether **Move to…** is offered for a subthread in the new design: its Subthread options inside it,
 * and its row's menu in the list. The design offers it only on a subthread the person drives, alone
 * with its Bot, with nothing running and no call on (prototype `conversationMenu`'s `canMove`):
 *
 * - everything {@link mayMoveConversation} asks;
 * - never in a shared conversation, which its people keep where it is;
 * - never while its Bot drives it (work the Bot handed out stays with the Bot until taken over);
 * - never while a Bot is still working in it, or during a call in it.
 */
export function maySubthreadMove({
  shared,
  driver,
  busy,
  inCall = false,
  ...conversation
}: Parameters<typeof mayMoveConversation>[0] & {
  /** A shared conversation (`shared`). */
  shared: boolean | undefined;
  /** Who drives it (`driver`): absent is the person. */
  driver: string | undefined;
  /** A Bot is still working in it (`busy`). */
  busy: boolean | undefined;
  /** A voice call is on in it. */
  inCall?: boolean;
}): boolean {
  return (
    mayMoveConversation(conversation) &&
    shared !== true &&
    driver !== "bot" &&
    busy !== true &&
    !inCall
  );
}
