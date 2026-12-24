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
 * - never for a task's own conversation, which stays with the Bot doing the task.
 *
 * A conversation the server refuses for another reason (one OpenBot made itself, or a Bot still
 * working in it) is told in the server's own words when the person asks.
 */
export function mayMoveConversation({
  offered,
  botCount,
  startedByYou,
  task,
}: {
  /** The server's `conversationBotChange`. */
  offered: boolean;
  /** How many Bots are in it. */
  botCount: number;
  /** Whether this person started it (`canRename`). Undefined while unknown, which offers it. */
  startedByYou: boolean | undefined;
  /** Whether it is a task's own conversation. */
  task: boolean | undefined;
}): boolean {
  return offered && botCount === 1 && startedByYou !== false && task !== true;
}
