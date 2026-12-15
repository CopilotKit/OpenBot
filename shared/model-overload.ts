/**
 * A PROVIDER AT CAPACITY, read the same way by every engine and by OpenBot's model gateway: which
 * answer is an overload, which call gives up on one at once, and when a call a person waits on moves
 * to a fallback model.
 *
 * WHAT CLAUDE CODE DOES, AND SO WHAT THIS DOES (each read 2026-12-14):
 *  - It retries an overload (HTTP 529, or an `overloaded` error whatever its status) only for a call
 *    somebody is waiting on. A background call (a title, a summary, a classifier that does not block)
 *    gives up at once, so a provider that is already full is not asked again by work nobody waits
 *    for. Here a call is the person's unless it says otherwise (`CALL_HEADER: background` to the
 *    model gateway, `background` to an engine's own retry).
 *  - "When the primary model is overloaded, unavailable, or returns another non-retryable server
 *    error, Claude Code can switch to a fallback model instead of failing the request.
 *    Authentication, billing, rate-limit, request-size, and transport errors ... never trigger a
 *    switch." "The switch lasts for the current turn only", with a notice when it switches
 *    (code.claude.com/docs/en/model-config, "Fallback model chains"). It switches after three
 *    overloads in a row on the same request; the model gateway counts them per run
 *    (`OverloadStreak`) and moves the rest of the run to the fallback, where there is one the
 *    person may run. Never on a 429: that is a limit, and another model on the same account meets it.
 *  - While it waits it shows "Retrying in Ns · attempt x/y" (code.claude.com/docs/en/errors), which
 *    every engine of ours says as `openbot.reconnecting` (model-retry.ts).
 *
 * Gemini CLI routes a call to a fallback model when the one asked for is at capacity, and asks first
 * for some models (geminicli.com/docs/cli/model-routing); Codex CLI shows "Reconnecting… n/5" while it
 * asks again (developers.openai.com/codex/config-advanced). The numbers and words are in
 * `model-retry.json` (`overload`), which the Python twin (`model_retry.py`) reads too.
 */
import {
  errorLinks,
  RECONNECTED,
  RECONNECTING,
  RETRY_POLICY,
  sortModelFailure,
} from "./model-retry";

type OverloadPolicy = {
  statuses: number[];
  words: string;
  backgroundRetries: number;
  inARowBeforeFallback: number;
};

/** The `overload` table of model-retry.json. */
export const OVERLOAD_POLICY = (
  RETRY_POLICY as unknown as { overload: OverloadPolicy }
).overload;

const STATUSES = new Set(OVERLOAD_POLICY.statuses);
const WORDS = new RegExp(OVERLOAD_POLICY.words, "i");

/** Whose call it is: the person's (`foreground`), or work nobody waits on (`background`). */
export type CallPriority = "foreground" | "background";

/**
 * The header a caller of OpenBot's model gateway sends with a call nobody waits on: `background`.
 * The gateway then never asks a provider again on an overload for it, and an overload it meets does
 * not count toward the run's move to a fallback. Absent: the person's call.
 */
export const CALL_HEADER = "x-openbot-call";

/** The `category` of `openbot.model-fallback` when the run moved because its model was at capacity. */
export const OVERLOADED_CATEGORY = "overloaded";

/** The AG-UI CUSTOM event that says a run moved to another model, and why (`category`). */
export const MODEL_FALLBACK_EVENT = "openbot.model-fallback";

/**
 * The CUSTOM events that say how a run's model call is going while the person waits: the countdown
 * (`openbot.reconnecting`), back on (`openbot.reconnected`), and a move to another model. They are
 * the person's to see the moment they are said, so nothing between a Bot and the conversation holds
 * them back, whatever else it holds while it waits to see what a request comes to.
 *
 * FOUND IN THE LIVE OVERLOAD CHECK (15 Dec 2026): the room in front of every Bot held every CUSTOM
 * event until the Bot said something, so a run waiting out three overloads showed nothing for the
 * whole wait, and the countdown arrived with the answer.
 */
export const LIVE_RUN_STATUS: ReadonlySet<string> = new Set([
  RECONNECTING,
  RECONNECTED,
  MODEL_FALLBACK_EVENT,
]);

/** Whether an AG-UI event is one of the {@link LIVE_RUN_STATUS} events. */
export function isLiveRunStatus(event: {
  type?: unknown;
  name?: unknown;
}): boolean {
  return (
    event.type === "CUSTOM" &&
    typeof event.name === "string" &&
    LIVE_RUN_STATUS.has(event.name)
  );
}

/** How many overloads in a row move a call a person waits on to the fallback model: Claude Code's 3. */
export const OVERLOADS_BEFORE_FALLBACK = OVERLOAD_POLICY.inARowBeforeFallback;

/** A call's priority from its headers (`CALL_HEADER`), in either shape a fetch keeps them in. */
export function callPriorityOf(headers: unknown): CallPriority {
  if (!headers || typeof headers !== "object") return "foreground";
  const get = (headers as { get?: unknown }).get;
  const value =
    typeof get === "function"
      ? (get.call(headers, CALL_HEADER) as unknown)
      : Object.entries(headers as Record<string, unknown>).find(
          ([key]) => key.toLowerCase() === CALL_HEADER,
        )?.[1];
  return typeof value === "string" &&
    value.trim().toLowerCase() === "background"
    ? "background"
    : "foreground";
}

/**
 * Whether a provider's error answer says it is at capacity: a 529, or a server error that says so
 * (Gemini's 503 "high demand", OpenAI's 503 "overloaded"). Never a 429 or another 4xx: those are a
 * limit or a request the provider won't take, whatever their words.
 */
export function isOverloadedAnswer(answer: {
  status?: number;
  text: string;
}): boolean {
  const { status, text } = answer;
  if (status === undefined) return false;
  if (STATUSES.has(status)) return true;
  return status >= 500 && WORDS.test(text);
}

/**
 * Whether a stream's opening bytes are a provider's error event saying it is at capacity: Anthropic
 * answers 200 and then `event: error` with `overloaded_error`.
 */
export function isOverloadedStreamError(text: string): boolean {
  return (
    /^event:\s*error\b|"type"\s*:\s*"error"|"error"\s*:\s*\{/m.test(text) &&
    WORDS.test(text)
  );
}

function statusOf(link: Record<string, unknown>): number | undefined {
  const response = link.response as { status?: unknown } | undefined;
  for (const value of [link.statusCode, link.status, response?.status])
    if (typeof value === "number" && value >= 400 && value <= 599) return value;
  return undefined;
}

function textOf(link: Record<string, unknown>): string {
  const parts: string[] = [];
  if (typeof link.message === "string") parts.push(link.message);
  for (const value of [link.responseBody, link.body, link.error, link.data]) {
    if (typeof value === "string") parts.push(value);
    else if (value && typeof value === "object" && !(value instanceof Error)) {
      try {
        parts.push(JSON.stringify(value));
      } catch {
        // Its message is enough.
      }
    }
  }
  return parts.join(" ");
}

/**
 * Whether a thrown model-call failure is an overload, in any SDK's shape: one the shared policy
 * sorts as a passing server failure, with a 529 or the words of one, at any status or none (an
 * error event part way through a stream).
 */
export function isOverloadedFailure(error: unknown): boolean {
  const sorted = sortModelFailure(error);
  if (sorted.class !== "temporary" || sorted.kind !== "server") return false;
  const chain = errorLinks(error);
  if (chain.some((link) => STATUSES.has(statusOf(link) ?? 0))) return true;
  return WORDS.test(chain.map(textOf).join(" "));
}

/**
 * Whether a call of this priority is asked again after this failure, as far as overload goes: the
 * person's call always (the shared policy decides how often), a background one not after an
 * overload (`backgroundRetries`, none). `retriesSoFar` counts the overloads it has already been
 * asked again for.
 */
export function asksAgainOnOverload(
  priority: CallPriority,
  retriesSoFar = 0,
): boolean {
  return (
    priority === "foreground" ||
    retriesSoFar < OVERLOAD_POLICY.backgroundRetries
  );
}

/**
 * Overloads in a row on the person's calls: `saw` each answer (true for an overload, false for one
 * that came through), and `due` once there have been `OVERLOADS_BEFORE_FALLBACK` with none between.
 */
export class OverloadStreak {
  private inARow = 0;

  /** Notes one answer, and says whether the call is now due to move to the fallback model. */
  saw(overloaded: boolean): boolean {
    this.inARow = overloaded ? this.inARow + 1 : 0;
    return this.due;
  }

  get count(): number {
    return this.inARow;
  }

  get due(): boolean {
    return this.inARow >= OVERLOADS_BEFORE_FALLBACK;
  }
}
