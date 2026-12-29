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
 *
 * NOT STARTED IS NOT BLOCKED. FOUND IN CANDIDATE 3 (EBNX14, 12 Dec 2026): helpers OpenBot's one-round
 * rule declined were drawn as a red "Blocked", because every "Refused." answer read as `refused`. The
 * subagent tool now says why it started nothing in a code (`NOT_STARTED_REASONS`), and only a real
 * block (the person's or an admin's rule) reads as `refused`.
 */
import {
  ALREADY_WAITING,
  declinedByPerson,
  HANDLED_BY_PERSON,
  OUTCOME_UNKNOWN,
  skippedForPerson,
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
  /**
   * It was blocked before it started: the person's or an admin's rule said no, or a step the person
   * declined. Also a name the Bot holds no tool for.
   */
  | "refused"
  /**
   * OpenBot didn't start it: one of its own limits or rules on how subtasks run (one round per task,
   * the most one task or reply may start), or a call that named something missing. Never a block.
   */
  | "not-started"
  /** An answer no producer here is known to give. Said neutrally, never as a failure. */
  | "unrecognised";

/**
 * WHY A SUBAGENT WASN'T STARTED, AS THE SERVER CODES IT: `Refused. No subagent was started (<code>):
 * <why>`. Declared at both ends, like `REFUSAL_MARKER`: the server's list is `NOT_STARTED_REASONS` in
 * its agents/not-started.ts, and its test reads every one it produces through `subtaskEnding`.
 *
 * FOUND IN CANDIDATE 3 (EBNX14, 12 Dec 2026): helpers the one-round rule declined were drawn as a
 * red "Blocked". Nothing was blocked. Claude Code says "Concurrent subagent limit reached" and Codex
 * "agent thread limit reached" for the same thing: a limit, named as one. Only `blocked` is a block.
 */
export const NOT_STARTED_REASONS = [
  "no-task",
  "check-needs-bot",
  "check-own-model",
  "unknown-bot",
  "bots-unread",
  "check-cap",
  "unknown-model",
  "answer-cap",
  "asks-each-step",
  "task-cap",
  "one-round",
  "blocked",
] as const;

export type NotStartedReason = (typeof NOT_STARTED_REASONS)[number];

/**
 * What every answer of the subagent tool that started nothing says first, with its code in brackets
 * from servers that code it, and without from those before.
 */
const NOT_STARTED =
  /^No subagent was started(?: \(([a-z][a-z-]*)\))?:\s*([\s\S]*)$/;

/** How a subtask ended, and why where it says. */
export type SubtaskEnding = {
  kind: SubtaskEndingKind;
  reason?: string;
  /**
   * Why it wasn't started, for a `not-started` ending whose server said in a code this app knows.
   * Unset for a server before the codes, and for a code added after this app.
   */
  notStarted?: Exclude<NotStartedReason, "blocked">;
};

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

export function subtaskEnding(answer: string): SubtaskEnding {
  const { text, flagged } = unwrapped(answer);
  const ending = endingOf(text);
  // The harness marked it a failure: it failed, whatever its words.
  return flagged && ending.kind === "unrecognised"
    ? { kind: "failed", reason: text }
    : ending;
}

/**
 * A refusal's reason, read for whether it is the subagent tool saying it started nothing, and why.
 * `blocked` is a block. Any other code, a code added after this app, and no code at all (a server
 * before the codes) are not started: the server only ever said "No subagent was started" for a
 * subagent it didn't start, and a block is the one reason it now names as one.
 */
function refusedOrNotStarted(reason: string): SubtaskEnding {
  const said = NOT_STARTED.exec(reason);
  if (!said) return { kind: "refused", reason };
  const [, code, why = ""] = said;
  // Said as the server said it before the codes, without the code.
  if (code === "blocked")
    return {
      kind: "refused",
      reason: `No subagent was started: ${why.trim()}`,
    };
  const known = NOT_STARTED_REASONS.find((one) => one === code) as
    | Exclude<NotStartedReason, "blocked">
    | undefined;
  return {
    kind: "not-started",
    reason: why.trim(),
    ...(known ? { notStarted: known } : {}),
  };
}

function endingOf(text: string): SubtaskEnding {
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
    return refusedOrNotStarted(text.replace(REFUSED, "").trim());
  if (
    declinedByPerson(text) ||
    skippedForPerson(text) ||
    text === ALREADY_WAITING
  )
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
