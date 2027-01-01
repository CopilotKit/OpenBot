import type { ConversationDriver } from "../api/generated/model";

/**
 * WHO DRIVES A SUBTHREAD, AND WHAT THE MESSAGE BOX DOES ABOUT IT.
 *
 * A subthread the person started is theirs to drive. One a Bot started for them (work from the main
 * chat) is the Bot's: the message box is locked, and a bar says the Bot is driving, with Take over.
 * Taking over gives the person the message box and keeps every message, file and Bot; Hand back
 * returns it to the Bot, which reports back in the main chat. The main chat is never locked.
 *
 * Taking over never counts as consent: an approval waiting in the subthread stays waiting. The
 * server holds who drives and refuses a change made against an older state (`run`), so two tabs or a
 * Bot finishing in the same second can't leave two drivers.
 */

export type Driver = "person" | "bot";

/**
 * The server's `ConversationDriver` read as a driver. The field is an open string: a value this app
 * doesn't know, or none, is read as the person, so the message box is never locked by mistake.
 */
export function driverOf(value: ConversationDriver | undefined): Driver {
  return value === "bot" ? "bot" : "person";
}

export type DrivenChat = {
  main: boolean;
  driver: Driver;
  /** The person took this subthread over from its Bot. */
  tookOver: boolean;
  /** The subthread's run number when this was read: Take over and Hand back name it. */
  run: number;
};

/** What waits on the person in a Bot-driven subthread, if anything. */
export type Waiting =
  | { kind: "none" }
  | { kind: "question" }
  | { kind: "approval" }
  /** A run paused at its own limit ("Keep going?"). */
  | { kind: "pause" }
  /** A request the person must handle themselves, or one a policy blocks. */
  | { kind: "request" };

/** Whether the message box is locked: a subthread its Bot drives. */
export function composerLocked(chat: DrivenChat): boolean {
  return !chat.main && chat.driver === "bot";
}

/** A conversation as far as Take over cares: whether it is a subthread, and who drives it. */
export type Drivable = {
  id: string;
  originConversationId?: string | null;
  driver?: ConversationDriver | string;
};

/**
 * Whether the dock offers Take over beside a request raised in `conversationId`, on the screen of
 * `here`: only in a subthread its Bot drives now. Never in a main chat itself, never in a run with no
 * conversation, never where the person already drives, and never in a conversation this screen knows
 * nothing about (`subthreads`: the main chat's own, as read). The web app's rule, held to it by
 * tests/main-chat-parity.test.ts.
 */
export function offersTakeOver(
  conversationId: string | null | undefined,
  here: Drivable,
  subthreads: readonly Drivable[],
): boolean {
  if (!conversationId) return false;
  const at =
    conversationId === here.id
      ? here
      : subthreads.find((row) => row.id === conversationId);
  if (!at?.originConversationId) return false;
  return at.driver === "bot";
}

/** Whether Hand back is offered: a subthread the person took over and still drives. */
export function canHandBack(chat: DrivenChat): boolean {
  return !chat.main && chat.tookOver && chat.driver === "person";
}

/** Why Hand back can't go ahead right now, or null when it can. */
export function handBackBlocked({
  inCall,
  queued,
}: {
  inCall: boolean;
  queued: number;
}): string | null {
  if (inCall) return "End the call before handing back this subthread.";
  if (queued > 0)
    return "Send or remove queued messages before handing back this subthread.";
  return null;
}

/** The button on the driver bar that shows the waiting card in the transcript, if any. */
export function reviewLabel(waiting: Waiting): string | null {
  switch (waiting.kind) {
    case "approval":
      return "Review approval";
    case "pause":
      return "Review pause";
    case "request":
      return "Review request";
    default:
      return null;
  }
}

/** What the Hand back dialog says will happen, after "{Bot} will report back in your chat." */
export function handBackDetail({
  waiting,
  computerStep,
  unsent,
}: {
  waiting: Waiting;
  computerStep: boolean;
  unsent: boolean;
}): string {
  const parts: string[] = [];
  if (computerStep)
    parts.push(
      "This hands back the subthread only. Computer control stays the same.",
    );
  else if (waiting.kind === "approval")
    parts.push("Your decision is still required.");
  else if (waiting.kind === "question")
    parts.push("The question will stay open.");
  if (unsent) parts.push("Your draft stays here.");
  return parts.join(" ");
}

/** The longest note a person can leave when handing back. */
export const HAND_BACK_NOTE_MAX = 2000;
