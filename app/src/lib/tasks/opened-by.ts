import type { TurnOrigin } from "@openbot/shared/turn-origin";
import type { BotTask } from "./queries";

/**
 * WHO SENT THE REQUEST THAT OPENS A SUBTHREAD, AND WHO DOES THE WORK IN IT. Today one line reads
 * it: the "Sent from {Bot}" that opens a task's thread (`SentFromLabel` in task-thread.tsx). The
 * phone app doesn't import it; its `sentFrom` (mobile/src/turn-origin-line.ts) applies the same rule
 * to the task line on its own. The routine, Work on it and own-subthread cases are here and tested,
 * but nothing draws from them yet. The doer is the Bot the server's single driver rule gives the
 * subthread (the server's server/src/channels/drivers.ts, `subthreadDriverSql`): a task's
 * conversation is its Bot's, and so is a routine's.
 *
 * - A helper (a task a Bot handed out of its conversation with the person): sent by that Bot, done by
 *   that same Bot, in a conversation of its own with it (the server's server/src/tasks/runner.ts,
 *   `delegate`). Which of the Bot's agents runs the work (`task.agent`, the engine it picked, often
 *   the built-in one named OpenBot) is not a Bot and not whom the request went to, so no line names
 *   it as the receiver.
 * - Work on it: the subthread opens with the Bot's own ask, in the finding's words, sent by the Bot
 *   that works on it (the finding's reply Bot, else the Bot that found it); a reply the person wrote
 *   on the finding's page is their own message.
 * - A routine: the person wrote its instruction and the routine's Bot does it. The conversation opens
 *   with the app's line for the routine that ran, never in a Bot's name.
 * - The person's own subthread: everything in it is theirs. A person's message never says "sent by".
 *
 * Found on staging (candidate 290, 2 Jan 2027): a helper's thread read "sent by General Assistant to
 * OpenBot" under "General Assistant is driving": "to OpenBot" named the Bot's engine as if another Bot
 * had been sent the work.
 */
export type Party = { kind: "bot"; botId: string | null } | { kind: "person" };

export type Opening = {
  /** The app's own line at the top of the subthread (`shared/turn-origin.ts`), or none. */
  origin: TurnOrigin | null;
  /** The subthread's task, when it has one. */
  task?: Pick<BotTask, "agentId"> | null;
  /** The finding Work on it began from, when it did. */
  item?: { botId: string; replyBotId?: string | null } | null;
  /** The conversation's Bot: the routine's, for a routine's conversation. */
  bot?: string | null;
};

const PERSON: Party = { kind: "person" };

export function openedBy({ origin, task, item, bot }: Opening): {
  sender: Party;
  doer: Party;
} {
  switch (origin?.kind) {
    case "task":
    case "passed-on": {
      const its: Party = { kind: "bot", botId: task?.agentId ?? null };
      return { sender: its, doer: its };
    }
    case "item": {
      const its: Party = {
        kind: "bot",
        botId: item ? (item.replyBotId ?? item.botId) : (task?.agentId ?? null),
      };
      return { sender: origin.reply?.trim() ? PERSON : its, doer: its };
    }
    case "routine":
      return { sender: PERSON, doer: { kind: "bot", botId: bot ?? null } };
    default:
      return task
        ? {
            sender: { kind: "bot", botId: task.agentId },
            doer: { kind: "bot", botId: task.agentId },
          }
        : { sender: PERSON, doer: PERSON };
  }
}

/** The sender's Bot, by id, or null when the person sent it. */
export function senderBotId(opening: Opening): string | null {
  const { sender } = openedBy(opening);
  return sender.kind === "bot" ? sender.botId : null;
}

/** The Bot that sent a helper's brief: the task's own Bot, never the agent that runs it. */
export function helperSender(
  task: Pick<BotTask, "agentId"> | null | undefined,
): string | null {
  return senderBotId({ origin: { kind: "task", title: "" }, task });
}
