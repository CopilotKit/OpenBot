/**
 * What started a turn nobody typed, drawn in the conversation as the app's own line: never as
 * something the person said, never as something the Bot said.
 *
 * NOTHING IN A PERSON'S NAME THEY DIDN'T TYPE, NOTHING IN A BOT'S NAME IT DIDN'T SAY (David,
 * 2026-12-08). A routine's firing, Work on it, a task a Bot handed off, another Bot's ask, a
 * follow-up, a goal, what a Bot passes on to its task, and a task carrying on once the person has
 * acted each start a turn without the person writing a message. The Bot is told what to do in the run's own input, which is never stored, so the
 * conversation holds only what the Bot then says. What started the turn is said once, above it, by
 * the app: an AG-UI activity message, which AG-UI keeps for the app to draw and never sends to an
 * agent (https://docs.ag-ui.com/concepts/messages). The server writes it when the turn begins; the
 * web app, OpenBot Desktop and the phone app draw it from this shape.
 *
 * A check-in a person watches (a Chief of Staff's first look) writes none: what it found is the
 * Bot's own message and its cards, and the app's working status says it is looking meanwhile.
 *
 * Older conversations hold the framed messages these replaced (`routine-firing.ts`,
 * `live-check-in.ts`). Those are still read and drawn as before; nothing new writes them.
 */

/** The activity type every turn origin is written under. */
export const TURN_ORIGIN_ACTIVITY = "openbot-turn-origin";

/**
 * What started the turn.
 *
 * - `item`: the person pressed Work on it on an item a Bot raised, or replied on the item's own page.
 *   `title` is the item's title, and `reply` what they wrote or picked there, when the turn began from
 *   their reply (absent from Work on it, and from a server before it).
 * - `routine`: one of the person's routines ran. `instruction` is what they wrote for it.
 * - `task`: their Bot handed a piece of work out of their conversation into a task of its own.
 *   `title` is the task's title, and `taskId` the task, so the line names the Bot that sent it and
 *   leads back to the conversation that asked (absent from a server before it). The brief the Bot
 *   wrote is its instruction, never theirs.
 * - `handoff`: another Bot asked this one for something on their behalf. `from` names the Bot that
 *   asked, and `task` is what it asked for.
 * - `follow-up`: a follow-up the Bot scheduled for itself came due. `reason` is its own reason.
 * - `goal`: one of their goals ran. `instruction` is what they wrote for it, and `trigger` what set
 *   it off, as `source/type`.
 * - `passed-on`: their Bot passed something more on to a task it started, from the conversation
 *   that asked for it (`follow_up`). `message` is what the Bot passed on, and `taskId` the task, so
 *   the line names the Bot that sent it and leads back, as a task's opening does.
 * - `carried-on`: a task that stopped for the person carries on now they have acted. `why` says
 *   what they did: `app-ready` (the app it stopped for is ready for its Bot, named in `app`),
 *   `handed-back` (they took over the Bot's browser and handed it back), `declined` (they chose
 *   not to take it over) or `typed-secret` (they typed what it asked for into the page).
 */
export type TurnOrigin =
  | { kind: "item"; itemId: string; title: string; reply?: string }
  | { kind: "routine"; instruction: string }
  | { kind: "task"; title: string; taskId?: string }
  | { kind: "handoff"; from: string; task: string }
  | { kind: "follow-up"; reason: string }
  | { kind: "goal"; goalId: string; instruction: string; trigger: string }
  | { kind: "passed-on"; message: string; taskId?: string }
  | { kind: "carried-on"; why: CarriedOnWhy; app?: string };

/** What the person did that lets a task carry on: see `carried-on` on {@link TurnOrigin}. */
export const CARRIED_ON_WHY = [
  "app-ready",
  "handed-back",
  "declined",
  "typed-secret",
] as const;

export type CarriedOnWhy = (typeof CARRIED_ON_WHY)[number];

const ORIGIN_ID_PREFIX = "turn-origin:";

/** The activity message's id for a turn: one per turn, so a carried-on run never writes a second. */
export function turnOriginMessageId(turnId: string): string {
  return `${ORIGIN_ID_PREFIX}${turnId}`;
}

/**
 * The turn an origin line was written for, out of its message id, or null for any other id. A task's
 * turns are named by what they answered (`askId`); a turn nobody typed answered its instruction,
 * which is never stored, so its origin line is how a thread finds it.
 */
export function turnOfOriginMessage(messageId: string): string | null {
  return messageId.startsWith(ORIGIN_ID_PREFIX)
    ? messageId.slice(ORIGIN_ID_PREFIX.length) || null
    : null;
}

/** A turn origin out of an activity's content, or null when it is not one this reads. */
export function readTurnOrigin(content: unknown): TurnOrigin | null {
  if (!content || typeof content !== "object" || Array.isArray(content))
    return null;
  const value = content as Record<string, unknown>;
  const said = (field: string): string | null => {
    const text = value[field];
    return typeof text === "string" && text.trim() ? text : null;
  };
  switch (value.kind) {
    case "item": {
      const title = said("title");
      const reply = said("reply");
      return typeof value.itemId === "string" && title
        ? {
            kind: "item",
            itemId: value.itemId,
            title,
            ...(reply ? { reply } : {}),
          }
        : null;
    }
    case "routine": {
      const instruction = said("instruction");
      return instruction ? { kind: "routine", instruction } : null;
    }
    case "task": {
      const title = said("title");
      const taskId = said("taskId");
      return title
        ? { kind: "task", title, ...(taskId ? { taskId } : {}) }
        : null;
    }
    case "handoff": {
      const from = said("from");
      const task = said("task");
      return from && task ? { kind: "handoff", from, task } : null;
    }
    case "follow-up": {
      const reason = said("reason");
      return reason ? { kind: "follow-up", reason } : null;
    }
    case "goal": {
      const instruction = said("instruction");
      const trigger = said("trigger");
      return typeof value.goalId === "string" && instruction && trigger
        ? { kind: "goal", goalId: value.goalId, instruction, trigger }
        : null;
    }
    case "passed-on": {
      const message = said("message");
      const taskId = said("taskId");
      return message
        ? { kind: "passed-on", message, ...(taskId ? { taskId } : {}) }
        : null;
    }
    case "carried-on": {
      const why = CARRIED_ON_WHY.find((known) => known === value.why);
      const app = said("app");
      // The app is what the line names, so one that is ready without a name says nothing.
      if (!why || (why === "app-ready" && !app)) return null;
      return { kind: "carried-on", why, ...(app ? { app } : {}) };
    }
    default:
      return null;
  }
}
