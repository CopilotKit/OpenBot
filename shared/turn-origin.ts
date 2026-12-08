/**
 * What started a turn nobody typed, drawn in the conversation as the app's own line: never as
 * something the person said, never as something the Bot said.
 *
 * NOTHING IN A PERSON'S NAME THEY DIDN'T TYPE, NOTHING IN A BOT'S NAME IT DIDN'T SAY (David,
 * 2026-12-08). A routine's firing and Work on it each start a turn without the person writing a
 * message. The Bot is told what to do in the run's own input, which is never stored, so the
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
 * - `item`: the person pressed Work on it on an item a Bot raised. `title` is the item's title.
 * - `routine`: one of the person's routines ran. `instruction` is what they wrote for it.
 */
export type TurnOrigin =
  | { kind: "item"; itemId: string; title: string }
  | { kind: "routine"; instruction: string };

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
  if (
    value.kind === "item" &&
    typeof value.itemId === "string" &&
    typeof value.title === "string" &&
    value.title.trim()
  )
    return { kind: "item", itemId: value.itemId, title: value.title };
  if (
    value.kind === "routine" &&
    typeof value.instruction === "string" &&
    value.instruction.trim()
  )
    return { kind: "routine", instruction: value.instruction };
  return null;
}
