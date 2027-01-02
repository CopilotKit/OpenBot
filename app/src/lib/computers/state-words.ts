import type { ComputerStatus } from "@/lib/api/generated/model";
import { activityState } from "./queries";

/**
 * ONE COMPUTER, ONE WORD FOR HOW IT STANDS, EVERYWHERE. The computer panel's screen and status line, its Terminal tab,
 * Bot settings' Computer row and the Computer page each used to name the same computer from their own list: the panel
 * said "Ready" under a screen saying the computer was off, and Bot settings called it "Asleep". Every place that names
 * a Bot computer's state now reads it here, from the one status the server answers (`getComputer`: its life `state`,
 * `paused`, and `activity`), so they can't disagree.
 *
 * The words are the design's (Paused, You have control, Waiting for you, In use, Ready), and for the states it has no
 * word for, the ones the screen already says: Off (with Turn on), Starting, Not answering, Can't start.
 */
export type ComputerStanding =
  /** Not running (`absent`): never started, or put to sleep after a quiet spell. Turn on starts it. */
  | "off"
  /** The person paused the Bot's use of it (`paused`): nothing starts or acts on it until they resume it. */
  | "paused"
  | "starting"
  /** Up, and nothing is using it. */
  | "ready"
  /** A Bot's run is taking steps on it. */
  | "in-use"
  /** A Bot asked the person to take over, and waits for them. */
  | "waiting"
  /** A person holds control of it. */
  | "held"
  | "unreachable"
  | "failed";

/** The word for each standing: the one list every screen names a Bot computer's state from. */
export const COMPUTER_STATE_WORDS: Record<ComputerStanding, string> = {
  off: "Off",
  paused: "Paused",
  starting: "Starting",
  ready: "Ready",
  "in-use": "In use",
  waiting: "Waiting for you",
  held: "You have control",
  unreachable: "Not answering",
  failed: "Can't start",
};

/**
 * What every view of the computer says while a press of its wheel is going, on the button and in the status line
 * alike, from the press until the server answers: the design's "Handing back" and "Requesting control", said as the
 * button's own verb (Apple's "Checking out…").
 */
export const WHEEL_CHANGING_WORDS = {
  take: "Taking control…",
  release: "Handing back…",
  cancel: "Cancelling…",
} as const;

/** What the status read says, as the server answers it. */
type Status = Pick<ComputerStatus, "state" | "paused" | "activity">;

/**
 * Who holds the wheel, from the control read, for a server too old to send `activity`: a request open for the person
 * is waiting, the person holding it is held. Left out, nothing is claimed beyond the computer's life state.
 */
type Wheel = { holder: string; requested: boolean } | null | undefined;

/**
 * How a Bot's computer stands, from its status (and, where the server sends no `activity`, the wheel). Undefined
 * while the status is unread, or for a life state a newer server sends that this app doesn't know.
 *
 * Paused comes first: the person stopped it, whatever it was doing. Off next: a computer that isn't running is used by
 * nothing. Then what is happening on it, then where it is in its life.
 *
 * WHO HOLDS THE WHEEL IS THE WHEEL'S TO SAY. Given the wheel, held and waiting come from it alone, never from the
 * status read's `activity`, which is read on its own and lags a hand-over. Seen in real use: a person pressed Hand back,
 * the wheel answered that the Bot held it, and the panel's status line still said "You have control" from a status read
 * a moment older, beside a button that already offered Take control.
 */
export function computerStanding(
  status: Status | undefined,
  wheel?: Wheel,
): ComputerStanding | undefined {
  if (!status) return undefined;
  if (status.paused === true) return "paused";
  if (status.state === "absent") return "off";
  const read = status.activity ? activityState(status.activity) : "idle";
  const activity = !wheel
    ? read
    : wheel.holder === "human"
      ? "held"
      : wheel.requested
        ? "waiting"
        : read === "held" || read === "waiting"
          ? "idle"
          : read;
  if (activity === "held") return "held";
  if (activity === "waiting") return "waiting";
  if (activity === "working") return "in-use";
  switch (status.state) {
    case "ready":
      return "ready";
    case "starting":
      return "starting";
    case "unreachable":
      return "unreachable";
    case "failed":
      return "failed";
    default:
      return undefined;
  }
}

/** The word for how a Bot's computer stands ({@link computerStanding}), or undefined where there is none. */
export function computerStateLabel(
  status: Status | undefined,
  wheel?: Wheel,
): string | undefined {
  const standing = computerStanding(status, wheel);
  return standing ? COMPUTER_STATE_WORDS[standing] : undefined;
}

/**
 * Whether Take control is offered for a computer standing so, outside a request (a request's own block offers it with
 * Cancel request). Only on a running computer with a screen to drive: the design's panel offers it under the screen
 * while it is ready or in a Bot's use, never on one that is off, paused, starting, can't start or isn't answering,
 * and not to the person already holding it.
 */
export function offersTakeControl(standing: ComputerStanding | undefined) {
  return standing === "ready" || standing === "in-use";
}

/**
 * Whether the computer is up for a terminal or a screen to open on. Off, paused and can't start are not: opening one
 * would start the computer, or be refused. A state a newer server sends is opened, as the terminal always did.
 */
export function computerLive(status: Status | undefined): boolean {
  if (!status) return false;
  if (status.paused === true) return false;
  return status.state !== "absent" && status.state !== "failed";
}
