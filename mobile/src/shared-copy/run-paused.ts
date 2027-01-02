/**
 * Written by scripts/generate-mobile-shared.ts from shared/run-paused.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * A RUN NOBODY IS WATCHING PAUSES AT ITS LIMIT AND ASKS THE PERSON, INSTEAD OF JUST ENDING.
 *
 * At the step limit of a run with no person in the loop (a routine, a goal, a scheduled check-in), or
 * at the cost (token) limit of any run, OpenBot's harness, never the model, ends the run as a wait on
 * the person with one call of this tool on it: the same AG-UI path an approval card or a question to
 * the person takes (`DECISION_TOOLS`), so every engine and every connected Bot gets it. The thread
 * keeps every step; nothing is wrapped up. The person is told how the run was going, as a check of
 * its steps found it: still making progress, has found something worth reading, or going round in
 * circles.
 *
 * The person answers with the call's result, from wherever they see it (the card in the
 * conversation, a check-in, a chat surface):
 * - keep going: the run carries on from the thread, with a fresh allowance counted from the answer;
 * - stop: one last step with tools off, the Bot's final answer from what it has, and the run ends as
 *   stopped short.
 * "Look at it" opens the conversation and is not an answer. With no answer the wait stays, like any
 * other question to the person; the run never goes on by itself.
 *
 * WHAT THE LEADERS DO (searched 11 Dec 2026): most pause and ask to continue rather than kill. Cursor
 * stops after 25 tool calls and the person presses continue; VS Code's agent mode asks "Continue to
 * iterate?" at `chat.agent.maxRequests`; Devin sleeps at its credit limit and resumes when messaged;
 * ChatGPT agent lets the person pause a long task, ask for a progress summary, and resume.
 *
 * ONE DECLARATION, READ FROM EVERY SIDE: the server puts the call on the run, every app draws it and
 * sends the answer, and a chat surface answers it from its buttons. Its name is never offered to a
 * model as a tool it may call.
 */

/** The decision call a paused run ends on. */
export const RUN_PAUSED_TOOL = "openbot_run_paused";

/** Which limit the run reached: its step limit, or its cost (input token) limit. */
export type RunPausedReason = "step_limit" | "cost_limit";

/**
 * How the run was going, as the harness's check of its steps found it.
 * - `progressing`: it was getting somewhere; `summary` says where.
 * - `found`: it has results worth reading now; `found` holds them.
 * - `looping`: it kept doing the same thing without getting further; `repeated` says what.
 */
export type RunPausedVerdict = "progressing" | "found" | "looping";

/** The call's arguments: what the person is told. */
export type RunPausedArgs = {
  reason: RunPausedReason;
  verdict: RunPausedVerdict;
  /** One line, for the person: how far the run got. */
  summary: string;
  /** The results so far, when `verdict` is `found`. */
  found?: string;
  /** What the run kept doing, when `verdict` is `looping`. */
  repeated?: string;
  /** The model steps the run took since it was last started or kept going. */
  steps: number;
  /** The input tokens it used in that time, when it paused at the cost limit. */
  inputTokens?: number;
};

/** What the person chose. */
export type RunPausedChoice = "keep_going" | "stop";

/** The call's answer (its result, as JSON). */
export type RunPausedAnswer = { choice: RunPausedChoice };

const REASONS: readonly RunPausedReason[] = ["step_limit", "cost_limit"];
const VERDICTS: readonly RunPausedVerdict[] = [
  "progressing",
  "found",
  "looping",
];
const CHOICES: readonly RunPausedChoice[] = ["keep_going", "stop"];

const parsed = (value: unknown): unknown => {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
};

const textOr = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value : undefined;

/** A call's arguments (an object or its JSON) as a paused run's, or null when they are not one. */
export function runPausedArgsOf(value: unknown): RunPausedArgs | null {
  const args = parsed(value);
  if (!args || typeof args !== "object" || Array.isArray(args)) return null;
  const given = args as Record<string, unknown>;
  const reason = given.reason as RunPausedReason;
  const verdict = given.verdict as RunPausedVerdict;
  if (!REASONS.includes(reason) || !VERDICTS.includes(verdict)) return null;
  if (typeof given.summary !== "string") return null;
  const steps =
    typeof given.steps === "number" && Number.isFinite(given.steps)
      ? given.steps
      : 0;
  const found = textOr(given.found);
  const repeated = textOr(given.repeated);
  return {
    reason,
    verdict,
    summary: given.summary,
    ...(found ? { found } : {}),
    ...(repeated ? { repeated } : {}),
    steps,
    ...(typeof given.inputTokens === "number" &&
    Number.isFinite(given.inputTokens)
      ? { inputTokens: given.inputTokens }
      : {}),
  };
}

/**
 * A call's result (an object or its JSON) as the person's answer, or null when it is not one: a
 * result an app put there for a call it could not answer, or a reply typed instead of an answer.
 */
export function runPausedAnswerOf(value: unknown): RunPausedAnswer | null {
  const answer = parsed(value);
  if (!answer || typeof answer !== "object" || Array.isArray(answer))
    return null;
  const choice = (answer as { choice?: unknown }).choice as RunPausedChoice;
  return CHOICES.includes(choice) ? { choice } : null;
}

/** The answer an app or a chat surface sends for a choice, as the call's result. */
export function runPausedAnswer(choice: RunPausedChoice): string {
  return JSON.stringify({ choice } satisfies RunPausedAnswer);
}
