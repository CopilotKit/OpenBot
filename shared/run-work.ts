import { TURN_ORIGIN_ACTIVITY } from "./turn-origin";

/**
 * WHETHER A RUN THAT FAILED MAY HAVE STARTED ON THE WORK, read from its AG-UI events: one rule for the
 * apps (what a failed turn says, and whether it offers Try again) and for OpenBot's server (whether a
 * failed run took its message, so the same message sent again is turned away). Kept here once, so the
 * two can't drift.
 *
 * RUNNING A TASK TWICE IS THE WORST OUTCOME, so whatever isn't named here counts as work. A run did
 * nothing only where its provider refused its first model call and its events show that call beginning
 * and nothing else, or where it failed before any event of its own.
 *
 * SEEN IN REAL USE. A Bot on LangGraph says its run is beginning before its first model call: RAW
 * `on_chain_start`, STEP_STARTED, RAW `on_chain_start`, RAW `on_chat_model_start`. Each was counted as
 * work, so a request its provider refused outright was said to have maybe started.
 *
 * It reads plain AG-UI events and never asks whose Bot it is, so every Bot gets the same answer. What
 * it can't see: a Bot whose own code acts before its first model call, and sends no event about it.
 */

/**
 * How far a run has got:
 * - `nothing`: no event of its own;
 * - `opening`: its framework said the run began, and nothing else;
 * - `step`: it opened its first step, and nothing shows a model call in it;
 * - `calling`: the last thing it said is that its first model call began;
 * - `worked`: anything else at all.
 */
export type RunWork = "nothing" | "opening" | "step" | "calling" | "worked";

/** A run before any of its events. */
export const NO_WORK: RunWork = "nothing";

/**
 * OpenBot's own words about a run's way to its model, said while it tries again or moves to another
 * model: nothing the Bot did. By name, one at a time, never by a prefix: an event of OpenBot's that
 * records a tool call or an approval is work.
 */
export const OPENBOT_RUN_NOTICES: ReadonlySet<string> = new Set([
  "openbot.reconnecting",
  "openbot.reconnected",
  "openbot.model-fallback",
]);

/** The framework event a RAW event passes on, by the name LangGraph's AG-UI integrations give it. */
function frameworkEvent(raw: unknown): unknown {
  return raw && typeof raw === "object"
    ? (raw as { event?: unknown }).event
    : undefined;
}

/** How far a run has got, after one more of its events. */
export function workAfter(before: RunWork, event: unknown): RunWork {
  if (before === "worked" || !event || typeof event !== "object") return before;
  const said = event as {
    type?: unknown;
    name?: unknown;
    activityType?: unknown;
    subagentRunId?: unknown;
    event?: unknown;
  };
  // A subagent's event is its run's work, its start and end included.
  if (said.subagentRunId) return "worked";
  switch (said.type) {
    case undefined:
    case "RUN_STARTED":
    case "RUN_ERROR":
    case "RUN_FINISHED":
      return before;
    case "CUSTOM":
      return typeof said.name === "string" && OPENBOT_RUN_NOTICES.has(said.name)
        ? before
        : "worked";
    // The server's own line on where the turn came from: a routine, a connector event, a hand-off.
    case "ACTIVITY_SNAPSHOT":
      return said.activityType === TURN_ORIGIN_ACTIVITY ? before : "worked";
    case "STEP_STARTED":
      return before === "nothing" || before === "opening" ? "step" : "worked";
    case "RAW": {
      // Once the model call has begun, a second call or another chain is the run going on.
      if (before === "calling") return "worked";
      const framework = frameworkEvent(said.event);
      if (framework === "on_chat_model_start") return "calling";
      if (framework === "on_chain_start")
        return before === "nothing" ? "opening" : before;
      return "worked";
    }
    default:
      return "worked";
  }
}

/**
 * What each kind of refusal (`metadata.refusalKind` on a RUN_ERROR) says about the model call:
 * - `refused`: the provider, or OpenBot before it, turned the call down, so it did nothing;
 * - `cut-off`: the way to the Bot or its model dropped or went quiet, so nobody can say what came
 *   after;
 * - `unclear`: it may have come part way through an answer.
 * OpenBot's server holds this list to every kind it knows, so a new kind is decided here.
 */
export const REFUSAL_SAYS: Readonly<
  Record<string, "refused" | "cut-off" | "unclear">
> = {
  key: "refused",
  billing: "refused",
  usage_credits: "refused",
  usage_limit: "refused",
  rate_limit: "refused",
  model: "refused",
  model_unavailable: "refused",
  too_many_tools: "refused",
  too_long: "refused",
  message_too_long: "refused",
  window_too_small: "refused",
  too_large: "refused",
  provider_down: "refused",
  provider_refuses_runs: "refused",
  provider_error: "refused",
  malformed_request: "refused",
  outdated_client: "refused",
  declined: "refused",
  other: "refused",
  unreachable: "cut-off",
  connection_dropped: "cut-off",
  no_response: "cut-off",
  model_silent: "cut-off",
  no_end: "cut-off",
  bot_unreachable: "cut-off",
  context_thrashing: "unclear",
  answer_too_large: "unclear",
  run_pass_expired: "unclear",
  unknown: "unclear",
};

/**
 * The server's reasons (`metadata.failureReason`) that can't tell a call that was refused from a run
 * that went on without a word reaching anyone.
 */
export const MAY_HAVE_GONE_ON: ReadonlySet<string> = new Set([
  "provider_timeout_or_network",
  "output_limit",
  "engine_unreachable",
  "internal_error",
  "ended_without_saying",
  "server_lost_carried_on",
  "server_lost",
  "platform_unreached",
  "run_stalled",
]);

/**
 * Whether a run that had got as far as `work`, and then failed this way, may have started on the work.
 * Its message is then never run again from the start.
 */
export function mayHaveStarted(
  work: RunWork,
  failure: { kind?: string; reason?: string },
): boolean {
  const says =
    failure.kind !== undefined && Object.hasOwn(REFUSAL_SAYS, failure.kind)
      ? REFUSAL_SAYS[failure.kind]
      : undefined;
  if (says === "cut-off") return true;
  if (failure.reason !== undefined && MAY_HAVE_GONE_ON.has(failure.reason))
    return true;
  if (work === "nothing") return false;
  return work !== "calling" || says !== "refused";
}
