import { type AbstractAgent, EventType } from "@copilotkit/react-core/v2";
import { useEffect, useState } from "react";

/**
 * Whether the Bot is waiting to ask its model again, as its run says it is, and for how long.
 *
 * A model call that doesn't get through (a rate limit, an overloaded provider, a dropped connection)
 * is tried again by the Bot itself, with a wait between tries, and the turn carries on. While it
 * waits, the run says so in plain AG-UI, so any Bot can, built in or connected (api/asyncapi.yaml,
 * `AgUiEvent`):
 *
 * - `CUSTOM` named `openbot.reconnecting`, `{ attempt, attempts, retryInMs }`, once per wait;
 * - `CUSTOM` named `openbot.reconnected`, `{}`, when the call it tried again starts answering.
 *
 * The wait also ends on anything else the run says: words, a tool call, reasoning, a step, its end.
 * Each of those means the Bot is past the wait, whether or not `openbot.reconnected` came first.
 * And it ends with the run, however the run ends, so a turn that stops never leaves it standing.
 *
 * The person's live line says it as Claude Code does while it retries: "Retrying in 8s · attempt
 * 2/10", counting down each second (`retryingLine`). If the Bot runs out of tries, the run ends with
 * its error and the turn's usual notice says so, Carry on and all.
 */
export const RECONNECTING_EVENT = "openbot.reconnecting";
export const RECONNECTED_EVENT = "openbot.reconnected";

/**
 * One wait, as the Bot said it. Each number is left out when the Bot didn't send a usable one: an
 * older Bot sends `{}`, and a Bot's numbers are never trusted to be sane.
 */
export type Retrying = {
  /** The attempt it waits to make, counted from 1, with `attempts`, the most it will make. */
  attempt?: number;
  attempts?: number;
  /** How long until it tries, from `receivedAt`. */
  retryInMs?: number;
  /** When the app heard it (`Date.now()`), which the countdown runs from. */
  receivedAt: number;
};

/** Longer than this is not a wait a person watches count down; the plain line says it instead. */
const LONGEST_WAIT_MS = 60 * 60 * 1000;
/** More tries than this is not a count a person reads; the attempt is left out. */
const MOST_ATTEMPTS = 1000;

/** A count of attempts, or nothing when it isn't a whole number a person could read. */
function attemptCount(value: unknown): number | undefined {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= MOST_ATTEMPTS
    ? value
    : undefined;
}

/** What one `openbot.reconnecting` says, its numbers checked. */
export function readRetrying(value: unknown, receivedAt: number): Retrying {
  const said =
    value && typeof value === "object"
      ? (value as {
          attempt?: unknown;
          attempts?: unknown;
          retryInMs?: unknown;
        })
      : {};
  const attempt = attemptCount(said.attempt);
  const attempts = attemptCount(said.attempts);
  const wait = said.retryInMs;
  const retryInMs =
    typeof wait === "number" &&
    Number.isFinite(wait) &&
    wait >= 0 &&
    wait <= LONGEST_WAIT_MS
      ? wait
      : undefined;
  return {
    receivedAt,
    // "attempt 3/2" says nothing true: the two are shown together or not at all.
    ...(attempt !== undefined && attempts !== undefined && attempt <= attempts
      ? { attempt, attempts }
      : {}),
    ...(retryInMs !== undefined ? { retryInMs } : {}),
  };
}

/** The live line's words for a wait the Bot didn't time: what it said before there was a countdown. */
export const RECONNECTING_LINE = "Reconnecting…";

/**
 * The live line while the Bot waits, at `now`: "Retrying in 8s · attempt 2/10", then "Retrying
 * now · attempt 2/10" once the wait is up. Claude Code's own line, its shape and its middle dot
 * (code.claude.com/docs/en/errors). Seconds are rounded up, so it never says 0s while still waiting.
 */
export function retryingLine(retrying: Retrying, now: number): string {
  if (retrying.retryInMs === undefined) return RECONNECTING_LINE;
  const left = retrying.retryInMs - Math.max(0, now - retrying.receivedAt);
  const seconds = Math.ceil(left / 1000);
  const when = seconds > 0 ? `Retrying in ${seconds}s` : "Retrying now";
  return retrying.attempt !== undefined && retrying.attempts !== undefined
    ? `${when} · attempt ${retrying.attempt}/${retrying.attempts}`
    : when;
}

/**
 * What a screen reader is told of a wait: once per attempt, never each second of the countdown. A
 * live region that changes every second talks over everything else (WAI-ARIA's `timer` role is
 * silent by default for the same reason, w3.org/TR/wai-aria-1.2/#timer).
 */
export function retryingAnnouncement(retrying: Retrying): string {
  return retrying.attempt !== undefined && retrying.attempts !== undefined
    ? `Retrying, attempt ${retrying.attempt} of ${retrying.attempts}`
    : retrying.retryInMs === undefined
      ? RECONNECTING_LINE
      : "Retrying";
}

/** A CUSTOM event's name, when it has one. */
function customName(event: unknown): string | null {
  if (!event || typeof event !== "object") return null;
  const { type, name } = event as { type?: unknown; name?: unknown };
  if (type !== EventType.CUSTOM) return null;
  return typeof name === "string" ? name : "";
}

/**
 * Tells `setRetrying` when one agent's run starts waiting to ask its model again, and each new wait,
 * and `null` when it stops waiting. Returns the function that stops watching, which also says it is
 * no longer waiting.
 */
export function watchReconnecting(
  agent: Pick<AbstractAgent, "subscribe">,
  setRetrying: (retrying: Retrying | null) => void,
  now: () => number = Date.now,
): () => void {
  // An end is passed on only once: a reply streams many events a second, and each would set it again.
  let waiting = false;
  const stop = () => {
    if (!waiting) return;
    waiting = false;
    setRetrying(null);
  };
  const subscription = agent.subscribe({
    onRunInitialized: stop,
    onEvent: ({ event }) => {
      const name = customName(event);
      if (name === null) stop();
      else if (name === RECONNECTING_EVENT) {
        // Each wait is new: its own attempt, and its own countdown from now.
        waiting = true;
        setRetrying(readRetrying((event as { value?: unknown }).value, now()));
      } else if (name === RECONNECTED_EVENT) stop();
      // Any other CUSTOM event is about something else, and changes nothing here.
    },
    onRunFinalized: stop,
    onRunFailed: stop,
  });
  return () => {
    subscription.unsubscribe();
    stop();
  };
}

/**
 * The wait this agent's run is in now, or `null` when it is not waiting to ask its model again. See
 * `watchReconnecting`.
 */
export function useReconnecting(
  agent: Pick<AbstractAgent, "subscribe">,
): Retrying | null {
  const [retrying, setRetrying] = useState<Retrying | null>(null);
  useEffect(() => watchReconnecting(agent, setRetrying), [agent]);
  return retrying;
}

/**
 * The live line's words for `retrying` (`retryingLine`), drawn again as each second of the countdown
 * passes, on the second, until the wait is up. `null` when there is no wait.
 */
export function useRetryingLine(retrying: Retrying | null): string | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!retrying || retrying.retryInMs === undefined) return;
    const { receivedAt, retryInMs } = retrying;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      const at = Date.now();
      setNow(at);
      const left = retryInMs - Math.max(0, at - receivedAt);
      if (left <= 0) return;
      // To the next whole second left, when the number on the line changes.
      timer = setTimeout(tick, left % 1000 || 1000);
    };
    tick();
    return () => clearTimeout(timer);
  }, [retrying]);
  return retrying ? retryingLine(retrying, now) : null;
}
