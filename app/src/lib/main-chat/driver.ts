import type { ConversationDriver } from "@/lib/api/generated/model";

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

/**
 * What waits on the person in a Bot-driven subthread, if anything. `requestId` names the request
 * (S2's) that Review brings forward.
 */
export type Waiting =
  | { kind: "none" }
  | { kind: "question"; requestId?: string }
  | { kind: "approval"; requestId?: string }
  /** A run paused at its own limit ("Keep going?"). */
  | { kind: "pause"; requestId?: string }
  /** A request the person must handle themselves, or one a policy blocks. */
  | { kind: "request"; requestId?: string };

/** A request as far as the driver bar reads it (S2's `BotRequest`). */
type WaitingRequest = { id: string; kind: string; canAnswer: boolean };

/**
 * What the driver bar says waits, from the conversation's open requests (newest raised first), as the
 * design's `status` reads its subthread: a question first (the bar names the Bot, and the question is
 * answered where it is asked); else the newest request: a run at its limit is a pause, an approval the
 * person can answer is an approval, and one they can't answer here (theirs to do elsewhere, or one a
 * policy blocks) or of a kind this app doesn't know is a request.
 */
export function waitingFrom(requests: readonly WaitingRequest[]): Waiting {
  const question = requests.find((request) => request.kind === "question");
  if (question) return { kind: "question", requestId: question.id };
  const first = requests[0];
  if (!first) return { kind: "none" };
  if (first.kind === "run_limit") return { kind: "pause", requestId: first.id };
  if (first.kind === "approval" && first.canAnswer)
    return { kind: "approval", requestId: first.id };
  return { kind: "request", requestId: first.id };
}

/** Whether the message box is locked: a subthread its Bot drives. */
export function composerLocked(chat: DrivenChat): boolean {
  return !chat.main && chat.driver === "bot";
}

/** A conversation as far as Take over cares: whether it is a subthread, and who drives it. */
type Drivable = {
  id: string;
  main?: boolean;
  originConversationId?: string | null;
  driver?: ConversationDriver | string;
};

/**
 * THE ONE RULE FOR WHO DRIVES BEING SHOWN: only a task thread has a driver to show or take over from,
 * a subthread carrying work started from a main chat, which a Bot or a person runs. A main chat is
 * never driven, and a chat between people (a group, shared or not) has nobody driving it: the design
 * shows its driver bar only on a subthread its Bot leads (prototype `canCompose`: main, or driven by
 * the reader) and gives a person-led one no driving chrome. The dock's Take over and the shared
 * conversation's driving line both ask this first.
 */
export function isTaskThread(
  conversation: Pick<Drivable, "main" | "originConversationId">,
): boolean {
  return conversation.main !== true && !!conversation.originConversationId;
}

/**
 * Whether the dock offers Take over beside a request raised in `conversationId`, on the screen of
 * `here`: only in a subthread its Bot drives now. Never in a main chat itself, never in a run with no
 * conversation, never where the person already drives, and never in a conversation this screen knows
 * nothing about (`subthreads`: the main chat's own, as read).
 */
export function offersTakeOver(
  conversationId: string | null,
  here: Drivable,
  subthreads: readonly Drivable[],
): boolean {
  if (!conversationId) return false;
  const at =
    conversationId === here.id
      ? here
      : subthreads.find((row) => row.id === conversationId);
  if (!at || !isTaskThread(at)) return false;
  return at.driver === "bot";
}

/** Whether Hand back is offered: a subthread the person took over and still drives. */
export function canHandBack(chat: DrivenChat): boolean {
  return !chat.main && chat.tookOver && chat.driver === "person";
}

/** Everything that can hold up a hand back, read in one place (`useHandBackBlockers`). */
export type HandBackBlockers = {
  inCall: boolean;
  /** Messages waiting in the subthread's queue. */
  queued: number;
  /** A Send the server has not yet confirmed as a message. */
  sending: boolean;
  /** Files on the message box still uploading. */
  uploading: number;
};

/**
 * Why Hand back can't go ahead right now, or null when it can: the design's "While an outgoing item
 * is queued, committed without a receipt or still uploading, block Hand back with the precise
 * reason", and a call.
 */
export function handBackBlocked({
  inCall,
  queued,
  sending,
  uploading,
}: HandBackBlockers): string | null {
  if (inCall) return "End the call before handing back this subthread.";
  if (sending)
    return "Wait for your message to finish sending before handing back this subthread.";
  if (uploading > 0)
    return `Wait for your ${uploading === 1 ? "file" : "files"} to finish uploading, or remove ${uploading === 1 ? "it" : "them"}, before handing back this subthread.`;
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
