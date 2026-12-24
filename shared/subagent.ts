/**
 * A subagent: a fresh run of the same Bot, as the same person, given one piece of a larger answer.
 *
 * ONE DECLARATION, READ FROM BOTH SIDES. The server runs `run_subagent` and answers the Bot that
 * called it with the result below; the browser draws the call's card from that same result, and
 * finds the subagent's own thread by the same derivation while it is still working, before any
 * result exists.
 */

/** What the model is offered. One name, so a transcript can find every subagent by searching for it. */
export const SUBAGENT_TOOL = "run_subagent";

/**
 * How many of one answer's subagents run at the same time, by default. One more waits for a free
 * place rather than being refused, so a Bot working through a long list of independent parts gets
 * every one of them done, this many at a time. A deployment sets its own number.
 */
export const SUBAGENTS_AT_ONCE = 10;

/**
 * How many subagents one answer may start in all, by default: the guard against a run that never
 * stops starting them, not a budget a long job is expected to reach. The next one is refused with a
 * sentence telling the Bot to do the rest itself. A deployment sets its own number.
 */
export const SUBAGENTS_PER_ANSWER = 100;

/**
 * What a subagent that answered without calling a tool is said to have done, to the Bot that started
 * it and on its line. Its run is real work with no step to count, so it is never "0 steps".
 */
export const ANSWERED_DIRECTLY = "Answered directly";

/**
 * The limits a subagent works within, as its result names the one that stopped it: its model steps,
 * its tool calls, its reading (input), its time, and failed results in a row.
 */
export const SUBAGENT_LIMITS = [
  "steps",
  "tool_calls",
  "input",
  "time",
  "failures",
] as const;

export type SubagentLimit = (typeof SUBAGENT_LIMITS)[number];

/**
 * What a subagent hands back to the Bot that started it, and what its card is drawn from.
 *
 * `steps` is how many tools it called. A subagent that called none hands back no count: a finished
 * one says it answered directly (`worked`), so the Bot never reports "0 steps" for work that was
 * done. A result from before that still says `steps: 0`, and is read the same way.
 *
 * `modelSteps` is how many of its model steps called tools, on every result however it ended: what
 * its step limit counts, and the count its line shows. Absent in a result from before it was given
 * on every ending, where its line counts the steps in its thread instead.
 */
export type SubagentResult =
  /** It finished: its answer, and where its steps are. */
  | {
      answer: string;
      threadId: string;
      steps?: number;
      /** Said in place of a count when it called no tool: {@link ANSWERED_DIRECTLY}. */
      worked?: string;
      /**
       * The model it ran on, named as the model picker names it ("Claude Opus 5.5"), when the Bot
       * gave it one of its own. Absent when it ran on the conversation's model, and in a result from
       * before a subagent could be given one.
       */
      model?: string;
      /**
       * The Bot it ran as, by name, when the Bot that asked gave the part to another of the person's
       * Bots. Absent when it was the asking Bot again.
       */
      bot?: string;
      /**
       * OpenBot stopped it before it finished: at its budget (steps, tool calls, reading or time),
       * or because it kept repeating itself. Its answer is what it found and what it did not get to,
       * as Claude Code marks a subagent that reached its `maxTurns` "partial". Absent when it
       * finished, and in a result from before subagents had a budget.
       */
      partial?: true;
      /**
       * With a partial answer, which of its limits stopped it ({@link SUBAGENT_LIMITS}). Absent when
       * it stopped for repeating itself, and in a result from before the limit was named.
       */
      limit?: SubagentLimit;
      modelSteps?: number;
      /** For the model, with a partial answer: what it may do with the rest. */
      next?: string;
    }
  /**
   * It stopped before an action that needs the person's yes. Nothing was done and nobody was asked;
   * `next` tells the Bot to do it itself, in the conversation, where the person is asked as usual.
   */
  | {
      handedBack: {
        /** The tool it called, by the name the model is offered. */
        tool: string;
        args: unknown;
        /** Why it stopped, as the approval gate said it. */
        reason: string;
        /** What it had said before stopping, if anything: the why, in its own words. */
        said?: string;
      };
      next: string;
      threadId: string;
      steps?: number;
      modelSteps?: number;
      bot?: string;
    }
  /** It ran and did not finish. */
  | {
      error: string;
      threadId: string;
      steps?: number;
      modelSteps?: number;
      model?: string;
      bot?: string;
    };

/** The result, read back from the text a tool call carries, or null when it is not one. */
export function readSubagentResult(text: string): SubagentResult | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
    // The runtime may carry a tool's string answer encoded once more.
    if (typeof parsed === "string") parsed = JSON.parse(parsed);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return null;
  const result = parsed as Record<string, unknown>;
  if (
    typeof result.threadId !== "string" ||
    (result.steps !== undefined && typeof result.steps !== "number") ||
    (result.model !== undefined && typeof result.model !== "string") ||
    (result.bot !== undefined && typeof result.bot !== "string") ||
    (result.partial !== undefined && result.partial !== true) ||
    (result.modelSteps !== undefined && typeof result.modelSteps !== "number")
  )
    return null;
  // A limit this app does not know (a newer server's) is dropped, never the whole result.
  if (
    result.limit !== undefined &&
    !SUBAGENT_LIMITS.includes(result.limit as SubagentLimit)
  ) {
    const { limit: _unknown, ...known } = result;
    return readSubagentResult(JSON.stringify(known));
  }
  if (typeof result.answer === "string") return result as SubagentResult;
  if (typeof result.error === "string") return result as SubagentResult;
  const handedBack = result.handedBack as Record<string, unknown> | undefined;
  if (
    handedBack &&
    typeof handedBack === "object" &&
    typeof handedBack.tool === "string" &&
    typeof handedBack.reason === "string" &&
    typeof result.next === "string"
  )
    return result as SubagentResult;
  return null;
}

/**
 * A HELPER STARTED IN THE BACKGROUND, AS CLAUDE CODE STARTS ONE.
 *
 * Claude Code runs a subagent in the background by default: the launch returns at once, the parent
 * keeps working, and the subagent's result reaches it later "as a completion notification", "marked
 * as an automated event rather than a message from you" (code.claude.com/docs/en/sub-agents, read
 * 2026-12-14). Cursor's `is_background` subagents and Grok Build's workflows leave the parent free the
 * same way. Ours used to hold the Bot's next step until every helper of the step had answered, and
 * helpers were 40% of a task's time.
 *
 * So a helper's call is answered at once with {@link SubagentLaunched}, and its result arrives later
 * as an activity message of its own ({@link SUBAGENT_DONE_ACTIVITY}), placed in the conversation
 * where it arrived. The app draws the call's card from that message once it is there, and as working
 * until then. A server or app from before reads neither: the call's answer is a result it doesn't
 * know, and an activity type it doesn't know is not drawn.
 */
export type SubagentLaunched = {
  background: "running";
  /** The helper's own thread, the one {@link subagentThreadId} derives. */
  threadId: string;
  /** For the model: what happens next. */
  next?: string;
};

/** The call's answer when it started a helper in the background, or null when it is not one. */
export function readSubagentLaunched(text: string): SubagentLaunched | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
    if (typeof parsed === "string") parsed = JSON.parse(parsed);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return null;
  const value = parsed as Record<string, unknown>;
  return value.background === "running" && typeof value.threadId === "string"
    ? (value as SubagentLaunched)
    : null;
}

/** The activity type a background helper's result is written under. */
export const SUBAGENT_DONE_ACTIVITY = "openbot-subagent-done";

const SUBAGENT_DONE_PREFIX = "subagent-done:";

/** The id of the message a background helper's result arrives in: one per call that started it. */
export function subagentDoneMessageId(toolCallId: string): string {
  return `${SUBAGENT_DONE_PREFIX}${toolCallId}`;
}

/**
 * What a background helper's result message holds: the call that started it, the part it was given,
 * and its result, the same {@link SubagentResult} a helper that ran in place answers its call with.
 */
export type SubagentDone = {
  toolCallId: string;
  /** The part it was given, as the Bot wrote it (cut short). */
  task?: string;
  result: SubagentResult;
};

/**
 * A background helper's result out of a conversation's message, or null for any other message.
 * Read from an activity message whose type is {@link SUBAGENT_DONE_ACTIVITY}; a result this side
 * can't read is no result.
 */
export function readSubagentDone(message: {
  role?: unknown;
  activityType?: unknown;
  content?: unknown;
}): SubagentDone | null {
  if (message.role !== "activity") return null;
  if (message.activityType !== SUBAGENT_DONE_ACTIVITY) return null;
  const content = message.content;
  if (!content || typeof content !== "object" || Array.isArray(content))
    return null;
  const value = content as Record<string, unknown>;
  if (typeof value.toolCallId !== "string" || !value.toolCallId) return null;
  const result = readSubagentResult(JSON.stringify(value.result ?? null));
  if (!result) return null;
  return {
    toolCallId: value.toolCallId,
    ...(typeof value.task === "string" && value.task
      ? { task: value.task }
      : {}),
    result,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The thread a subagent runs in: its own, derived from the conversation and the call that started it.
 *
 * DERIVED RATHER THAN MINTED, so the browser can find it while the subagent is still working. A call
 * on screen knows its conversation and its own id and nothing else until its result arrives, and
 * the result is what arrives last. Both sides compute it the same way from those two values.
 *
 * A UUID because every thread id this deployment mints is one, and version 8 for the reason
 * `channels/thread-identity.ts` gives: these bits are not random. The first six bytes are the
 * parent's when the parent is a UUID, so a subagent's thread carries the same deployment fingerprint
 * as the conversation it belongs to.
 *
 * Nothing here is a secret. A thread is read as its owner only, so knowing the id reaches nothing.
 */
export async function subagentThreadId(
  parentThreadId: string,
  toolCallId: string,
): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(
        `${SUBAGENT_TOOL}\n${parentThreadId}\n${toolCallId}`,
      ),
    ),
  );
  const bytes = digest.slice(0, 16);
  if (UUID.test(parentThreadId)) {
    const hex = parentThreadId.replaceAll("-", "");
    for (let index = 0; index < 6; index += 1)
      bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x80;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = [...bytes]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join("-");
}
