import { type AbstractAgent, EventType } from "@copilotkit/react-core/v2";
import { formatTime } from "@openbot/shared/time-text";
import { useEffect, useState } from "react";

/**
 * Whether the Bot is waiting to ask its model again, as its run says it is, and for how long.
 *
 * A model call that doesn't get through (a rate limit, an overloaded provider, a dropped connection)
 * is tried again by the Bot itself, with a wait between tries, and the turn carries on. While it
 * waits, the run says so in plain AG-UI, so any Bot can, built in or connected (api/asyncapi.yaml,
 * `AgUiEvent`):
 *
 * - `CUSTOM` named `openbot.reconnecting`, `{ attempt, attempts, retryInMs }`, once per wait; or,
 *   for a wait bounded by time, `{ reason, retryInMs }`, sent again every 30 seconds while it lasts;
 * - `CUSTOM` named `openbot.reconnected`, `{}`, when the call it tried again starts answering.
 *
 * The wait also ends on anything else the run says: words, a tool call, reasoning, a step, its end.
 * Each of those means the Bot is past the wait, whether or not `openbot.reconnected` came first.
 * And it ends with the run, however the run ends, so a turn that stops never leaves it standing.
 *
 * The person's live line says it as Claude Code does while it retries: "Retrying in 8s · attempt
 * 2/10", counting down each second (`retryingLine`). If the Bot runs out of tries, the run ends with
 * its error and the turn's usual notice says so, Continue and all.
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
  /**
   * Why it waits, for a wait bounded by time rather than by a count of attempts: the provider is out
   * of capacity and the Bot waits it out, or the plan's usage limit and the Bot waits for it to
   * reset. Left out for any other word: an app ignores a reason it doesn't know.
   */
  reason?: RetryReason;
  /** When the app heard it (`Date.now()`), which the countdown runs from. */
  receivedAt: number;
};

/** The reasons a wait can give (api/asyncapi.yaml, `openbot.reconnecting`). */
const REASONS = ["rate_limit", "provider_down", "usage_limit"] as const;
export type RetryReason = (typeof REASONS)[number];

function reasonOf(value: unknown): RetryReason | undefined {
  return REASONS.find((reason) => reason === value);
}

/**
 * Longer than this is not a wait anyone will be told to watch; the plain line says it instead. A
 * plan's usage limit is waited for until it resets, never more than a day away (as Claude Code
 * does, code.claude.com/docs/en/interactive-mode, "Wait for a usage limit to reset"), with a little
 * spread after it.
 */
const LONGEST_WAIT_MS = 25 * 60 * 60 * 1000;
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
          reason?: unknown;
        })
      : {};
  const attempt = attemptCount(said.attempt);
  const attempts = attemptCount(said.attempts);
  const reason = reasonOf(said.reason);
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
    ...(reason !== undefined ? { reason } : {}),
  };
}

/**
 * A wait left, as a person reads it: "8s", "4m 12s", "1h 5m". Seconds are rounded up, so it never
 * says 0s while still waiting.
 */
export function waitLeft(ms: number): string {
  const seconds = Math.ceil(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** The time of day a wait ends, as the person's own clock says it; with the day when it isn't today. */
export function clockAt(at: number, now: number): string {
  const end = new Date(at);
  const sameDay = end.toDateString() === new Date(now).toDateString();
  return formatTime(end, {
    ...(sameDay ? {} : { weekday: "short" }),
    hour: "numeric",
    minute: "2-digit",
  });
}

/**
 * What a usage limit's wait says. Claude Code's status line says "Usage limit reached · limit resets
 * 3:45pm" over "Continuing automatically at 3:45pm" (interactive-mode, as above); the live line is
 * one line in a column as narrow as a phone's, so it says the two in one: "Usage limit · continuing
 * at 3:45 PM". A screen reader is told the whole of it (`retryingAnnouncement`).
 */
function usageLimitLine(retrying: Retrying, now: number): string | undefined {
  if (retrying.reason !== "usage_limit" || retrying.retryInMs === undefined)
    return undefined;
  const at = retrying.receivedAt + retrying.retryInMs;
  return at > now
    ? `Usage limit · continuing at ${clockAt(at, now)}`
    : "Usage limit · continuing now";
}

/** The live line's words for a wait the Bot didn't time: what it said before there was a countdown. */
export const RECONNECTING_LINE = "Reconnecting…";

/**
 * The live line while the Bot waits, at `now`: "Retrying in 8s · attempt 2/10", then "Retrying
 * now · attempt 2/10" once the wait is up. Claude Code's own line, its shape and its middle dot
 * (code.claude.com/docs/en/errors). A wait of a minute or more counts in minutes and seconds,
 * "Retrying in 4m 12s"; a plan's usage limit says when it continues, "Usage limit · continuing at
 * 3:45 PM", as Claude Code's own status line does (`usageLimitLine`).
 */
export function retryingLine(retrying: Retrying, now: number): string {
  if (retrying.retryInMs === undefined) return RECONNECTING_LINE;
  const limit = usageLimitLine(retrying, now);
  if (limit) return limit;
  const left = retrying.retryInMs - Math.max(0, now - retrying.receivedAt);
  const when = left > 0 ? `Retrying in ${waitLeft(left)}` : "Retrying now";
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
  // The time it continues is told once: the same words for as long as the wait lasts.
  if (retrying.reason === "usage_limit" && retrying.retryInMs !== undefined)
    return `Usage limit reached. Continuing automatically at ${clockAt(
      retrying.receivedAt + retrying.retryInMs,
      retrying.receivedAt,
    )}`;
  return retrying.attempt !== undefined && retrying.attempts !== undefined
    ? `Retrying, attempt ${retrying.attempt} of ${retrying.attempts}`
    : retrying.retryInMs === undefined
      ? RECONNECTING_LINE
      : "Retrying";
}

/**
 * WHEN A TURN THAT ENDED ON A USAGE LIMIT GOES ON BY ITSELF: the RUN_ERROR's `metadata.resumesAt`
 * (api/asyncapi.yaml), as a time, or undefined for any other failure. The server ends the run on a
 * usage limit that says when it resets and goes on with the turn in a new run at the reset, as Claude
 * Code continues after a usage limit resets (code.claude.com/docs/en/interactive-mode, "Wait for a
 * usage limit to reset"). Never more than a day and a little away, as the server says it.
 */
export function resumesAtOf(event: unknown, now: number): number | undefined {
  if (!event || typeof event !== "object") return undefined;
  const metadata = (event as { metadata?: unknown }).metadata;
  if (!metadata || typeof metadata !== "object") return undefined;
  const said = (metadata as { resumesAt?: unknown }).resumesAt;
  if (typeof said !== "string") return undefined;
  const at = Date.parse(said);
  return Number.isFinite(at) && at - now <= LONGEST_WAIT_MS ? at : undefined;
}

/** The line for a turn that goes on at `at`: "Usage limit · continuing at 3:45 PM". */
export function continuesAtLine(at: number, now: number): string {
  return (
    usageLimitLine(
      {
        reason: "usage_limit",
        retryInMs: Math.max(0, at - now),
        receivedAt: now,
      },
      now,
    ) ?? "Usage limit · continuing now"
  );
}

/** What a screen reader is told of it, once: "Usage limit reached. Continuing automatically at 3:45 PM". */
export function continuesAtAnnouncement(at: number, now: number): string {
  return `Usage limit reached. Continuing automatically at ${clockAt(at, now)}`;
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
      // To the next whole second left, when the number on the line changes. A usage limit's line
      // says a time of day, which changes only when the wait is up.
      timer = setTimeout(
        tick,
        retrying.reason === "usage_limit" ? left : left % 1000 || 1000,
      );
    };
    tick();
    return () => clearTimeout(timer);
  }, [retrying]);
  return retrying ? retryingLine(retrying, now) : null;
}
