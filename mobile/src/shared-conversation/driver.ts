/**
 * WHO DRIVES A SHARED SUBTHREAD, AND TAKE OVER BETWEEN PEOPLE, in the new design.
 *
 * The server holds who drives (Conversation.driver, S1): `bot` while a Bot works through a subthread on its own,
 * `person` once somebody took it over. While a Bot drives, the message box is locked and a bar says so, with Take over.
 * In a shared subthread several people may press Take over at once: each sends the run they last read
 * (`expectedRun`), so only one wins, and the others are refused with DRIVER_CHANGED. They see "Someone else is driving"
 * until they read it again: they never take it from the winner by accident, and never see anyone's draft.
 *
 * Taking over never answers anything: an approval or a question stays open and is answered only on its own card.
 *
 * The same reading as the web app's (app/src/lib/main-chat/driver.ts `driverOf`, `composerLocked`), held to it by
 * tests/shared-multiplayer.test.ts. Nothing here imports the phone.
 */
import type { Conversation } from "../api/generated/model";

export type Driver = "person" | "bot";

/** The server's open string: a value this app doesn't know, or none, reads as the person, so nothing locks by mistake. */
export function driverOf(value: string | undefined | null): Driver {
  return value === "bot" ? "bot" : "person";
}

/** The refusal a take over meets when somebody changed who drives since the caller read it. */
export const DRIVER_CHANGED = "DRIVER_CHANGED";

/**
 * Where the bar is, the handoff's "Take over a subthread" states the phone draws:
 * - `free`: a person drives (or the server says nothing): the normal message box, no bar;
 * - `bot`: its Bot drives: the box locked, "{Bot} is driving" and Take over;
 * - `person`: another person in it drives (S6 `driverPersonId`): "{Name} is driving" and Take over;
 * - `taking`: Take over pressed, waiting for the server: still locked;
 * - `someoneElse`: the server refused because somebody else changed it first: "Someone else is driving", and Refresh;
 * - `checking`: an unclear answer (the reply was lost): locked until the conversation is read again.
 */
export type DriverState =
  | "free"
  | "bot"
  | "person"
  | "taking"
  | "someoneElse"
  | "checking";

/**
 * The state as the conversation reads now, before anything is pressed.
 *
 * S6 SEAM: `driverPersonId` (who of the people drives a shared subthread) is coming to Conversation. Until a server
 * sends it, a person-driven shared subthread is open to everyone in it, as today; once it does, anybody but that
 * person reads "Someone else is driving". Pass it from the conversation once the generated client has it.
 */
export function drivenState(
  conversation: Pick<Conversation, "driver">,
  who: { me: string | undefined; driverPersonId?: string | null } = {
    me: undefined,
  },
): DriverState {
  if (driverOf(conversation.driver) === "bot") return "bot";
  if (who.driverPersonId && who.me && who.driverPersonId !== who.me)
    return "person";
  return "free";
}

/** What a take over's answer leaves: the server's reading, somebody else first, or not known until read again. */
export function afterTakeOver(
  outcome:
    | { kind: "taken"; driver: string }
    | { kind: "refused"; code: string | undefined }
    | { kind: "lost" },
): DriverState {
  if (outcome.kind === "taken")
    return driverOf(outcome.driver) === "bot" ? "bot" : "free";
  if (outcome.kind === "refused" && outcome.code === DRIVER_CHANGED)
    return "someoneElse";
  return "checking";
}

/** Whether the message box takes general typing. */
export function canType(state: DriverState): boolean {
  return state === "free";
}

/** The bar's words, the web app's and the handoff's: null where there is no bar. */
export function driverLine(
  state: DriverState,
  /** Who drives: the Bot's name, or the person's. */
  driver: string,
): { lead: string | null; rest: string } | null {
  switch (state) {
    case "free":
      return null;
    case "bot":
    case "person":
    case "taking":
      return { lead: driver, rest: " is driving" };
    case "someoneElse":
      return { lead: null, rest: "Someone else is driving" };
    case "checking":
      return { lead: null, rest: "Checking who can act" };
  }
}

/** The bar's button: Take over while a Bot drives, Refresh once somebody else did or it isn't known. */
export function driverAction(
  state: DriverState,
): { label: "Take over" | "Refresh"; busy: boolean } | null {
  if (state === "bot" || state === "person")
    return { label: "Take over", busy: false };
  if (state === "taking") return { label: "Take over", busy: true };
  if (state === "someoneElse" || state === "checking")
    return { label: "Refresh", busy: false };
  return null;
}
