/**
 * How a subtask ended, read from the answer its `run_subagent` call was given.
 *
 * ONE READING FOR EVERY ANSWER A CALL CAN GET, FROM EVERY PRODUCER. A call is answered by the
 * subagent tool itself (an answer, a hand-back, or "did not finish"), and also by whatever ends the
 * turn around it: the person's Stop, answered by the runtime's stop finalizer for every call still
 * open; a server that went away mid-step, answered "outcome unknown" or cut at the drain's bound; the
 * headless middleware, which answers a call that threw, a name the Bot holds nothing for, and a step
 * of a turn its run guard stopped; and the approval service's "not run" answers. Each of those is a
 * different end, said differently on the subtask's row.
 *
 * FOUND ON OPENBOT CLOUD. A Bot started eight subtasks in one step and the person pressed Send now,
 * which stops the turn. The runtime answered every open call `{"status":"stopped",...}`, which the
 * row did not recognise, and anything it did not recognise was drawn "Didn't finish" in warning
 * colour: one that had been stopped while it worked, and six that had never started. So
 * `unrecognised` is its own kind, drawn as a neutral, true word, and never as a failure. A failure
 * is only one the subagent, or the call running it, reported.
 *
 * Shared because the server's own producers are tested against it: a new answer added there that
 * this does not read fails that test, rather than reaching a person as the wrong word.
 */
import {
  ALREADY_WAITING,
  DECLINED_BY_PERSON,
  HANDLED_BY_PERSON,
  OUTCOME_UNKNOWN,
} from "./approval-outcomes";
import { readSubagentResult } from "./subagent";

export type SubtaskEndingKind =
  /** It finished with an answer. */
  | "finished"
  /** It stopped before an action that needs the person's yes, and handed it back. */
  | "handed-back"
  /** It ran and failed, as it or the call running it reported. */
  | "failed"
  /** Its turn was stopped (by the person, or by OpenBot) before it finished, or before it began. */
  | "stopped"
  /** The server went away while it worked, so nobody knows how it ended. */
  | "cut-off"
  /** It was turned away before it started: a limit, a rule, a name the Bot holds nothing for. */
  | "refused"
  /** An answer no producer here is known to give. Said neutrally, never as a failure. */
  | "unrecognised";

/**
 * What the server puts in front of a refused call's reason (`REFUSAL_MARKER`, declared at both ends
 * as in `app/src/lib/plugins/tool-result.ts`), and the headless middleware's answer to a call naming
 * a tool the Bot holds nothing for (`notAToolYouHold`), which says "Refused:".
 */
const REFUSED = /^Refused[.:]/;

/** How a call's answer begins when its run was cut off before the result was recorded. */
const CUT_OFF_PREFIX = "Outcome unknown:";

/** An approved action that could not be carried out (`notCarriedOut`): a failure, not a refusal. */
const NOT_CARRIED_OUT = "Not done: this action could not be carried out";

/** The words a thrown abort carries: the call ran into its turn's stop. */
const ABORTED = /\b(?:the|this) operation was aborted\b|^AbortError\b/i;

/** What a built-in Bot's run rejects a call still waiting with, when the run is stopped. */
const NATIVE_RUN_STOPPED = "The native tool run was stopped.";

/** What a call the conversation already holds an answer for is answered with, above that answer. */
const ALREADY_ANSWERED =
  "This call was already made earlier in this conversation (the same call, with the same id), so it was not run again. What it answered then:";

/** The subagent tool's own failure, said to the Bot that called it. */
const DID_NOT_FINISH = "The subagent did not finish: ";

export function subtaskEnding(answer: string): {
  kind: SubtaskEndingKind;
  reason?: string;
} {
  const { text, flagged } = unwrapped(answer);
  const ending = endingOf(text);
  // The harness marked it a failure: it failed, whatever its words.
  return flagged && ending.kind === "unrecognised"
    ? { kind: "failed", reason: text }
    : ending;
}

function endingOf(text: string): { kind: SubtaskEndingKind; reason?: string } {
  const result = readSubagentResult(text);
  if (result) {
    if ("answer" in result) return { kind: "finished" };
    if ("handedBack" in result)
      return { kind: "handed-back", reason: result.handedBack.reason };
    return {
      kind: "failed",
      reason: result.error.startsWith(DID_NOT_FINISH)
        ? result.error.slice(DID_NOT_FINISH.length)
        : result.error,
    };
  }
  if (REFUSED.test(text))
    return { kind: "refused", reason: text.replace(REFUSED, "").trim() };
  if (text === DECLINED_BY_PERSON || text === ALREADY_WAITING)
    return { kind: "refused", reason: text };
  if (text === HANDLED_BY_PERSON) return { kind: "finished" };
  if (text.startsWith(CUT_OFF_PREFIX) || text === OUTCOME_UNKNOWN)
    return { kind: "cut-off" };
  if (text.startsWith(NOT_CARRIED_OUT)) return { kind: "failed", reason: text };
  // An approved step turned away by the check just before it ran ("Not done: <why>").
  if (text.startsWith("Not done")) return { kind: "refused", reason: text };
  /*
   * Never run: the turn stopped before this call (its run guard, a wait for the person on another
   * call), or the conversation moved on without an answer. Stopped, as far as this subtask goes; its
   * row tells "never started" apart from "stopped while it worked" by whether it has a thread.
   */
  if (text.startsWith("Not run:")) return { kind: "stopped", reason: text };
  const object = objectOf(text);
  if (object) {
    // The runtime's stop finalizer, for every call still open when the person stopped the turn.
    if (object.status === "stopped")
      return {
        kind: "stopped",
        ...(typeof object.message === "string"
          ? { reason: object.message }
          : {}),
      };
    // The same finalizer for a stream that ended with no terminal event: the server went away.
    if (object.status === "error" && object.reason === "missing_terminal_event")
      return {
        kind: "cut-off",
        ...(typeof object.message === "string"
          ? { reason: object.message }
          : {}),
      };
    // The headless middleware's answer for a call that threw.
    if (object.ok === false && typeof object.error === "string")
      return ABORTED.test(object.error)
        ? { kind: "stopped", reason: object.error }
        : { kind: "failed", reason: object.error };
  }
  /*
   * A call that threw, as a built-in Bot's run (`native-approval.ts`) or the runtime puts it:
   * `Error: <reason>`. One that threw because its turn was stopped is stopped, not failed.
   */
  if (text.startsWith("Error: ")) {
    const reason = text.slice("Error: ".length).trim();
    if (ABORTED.test(reason) || reason === NATIVE_RUN_STOPPED)
      return { kind: "stopped", reason };
    const inner = subtaskEnding(reason);
    return inner.kind === "unrecognised" ? { kind: "failed", reason } : inner;
  }
  // A call replayed with the answer it was given before: that answer says how it ended.
  if (text.startsWith(ALREADY_ANSWERED))
    return subtaskEnding(text.slice(ALREADY_ANSWERED.length));
  const toolUseError =
    /^<tool_use_error>([\s\S]*?)(?:<\/tool_use_error>)?$/.exec(text);
  if (toolUseError)
    return { kind: "failed", reason: (toolUseError[1] ?? "").trim() };
  return { kind: "unrecognised" };
}

/**
 * The answer as its producer wrote it. The runtime may carry a string answer encoded once more, and
 * the Claude Agent SDK harness wraps a failed one as `{"error": true, "content": "..."}`
 * (`flaggedFailure` in `app/src/lib/plugins/tool-result.ts`).
 */
function unwrapped(answer: string): { text: string; flagged: boolean } {
  let text = answer.trim();
  let flagged = false;
  for (let depth = 0; depth < 3; depth += 1) {
    if (text.startsWith('"')) {
      try {
        const parsed: unknown = JSON.parse(text);
        if (typeof parsed === "string") {
          text = parsed.trim();
          continue;
        }
      } catch {
        break;
      }
    }
    const object = objectOf(text);
    if (object) {
      const { error, content, ...rest } = object;
      if (
        error === true &&
        typeof content === "string" &&
        Object.keys(rest).length === 0
      ) {
        text = content.trim();
        flagged = true;
        continue;
      }
    }
    break;
  }
  return { text, flagged };
}

function objectOf(text: string): Record<string, unknown> | undefined {
  if (!text.startsWith("{")) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}
