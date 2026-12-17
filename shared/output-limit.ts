/**
 * OpenBot's one rule for an answer that reaches its output limit, and the one reading of a provider's
 * stop that says it did. Every engine reads this: the built-in Bot on the server
 * (`agents/output-limit.ts`), the LangGraph TypeScript engine (`agent-langgraph-ts/src/output-limit.ts`),
 * and the LangGraph Python engine through its twin `output_limit.py`, which reads the same numbers
 * from `output-limit.json`.
 *
 * WHAT CLAUDE CODE DOES, AND SO WHAT THIS DOES (sources in output-limit.json, each read 2026-12-14):
 *  - It asks for the model's own largest answer: max_tokens 128,000 on 99.99% of its requests on Opus
 *    5.5, measured from its own transcripts; 32,000 for a model it can't resolve, at most 128,000.
 *    The LangGraph engine's Claude client sent its library's default instead, 16,384 with the
 *    model's thinking inside it: a long file or report was cut off at an eighth of what Claude takes.
 *  - An answer cut off at its cap is sent once more with a much larger cap and nothing added, unless
 *    the person set the cap themselves. Here, the larger cap is the model's own largest answer, and
 *    the resend happens only where the request named a smaller one; where no cap was sent (OpenAI,
 *    Gemini) the provider already used the model's largest and a resend would end the same way.
 *  - Then up to three hidden notes to carry on where it stopped, with no apology and no recap, in
 *    smaller pieces (`CARRY_ON`). Words already on the person's screen stay, and the carried-on answer
 *    joins them in the same message, the way a step broken by a dropped connection carries on
 *    (model-retry.ts `CONTINUE`).
 *  - The person is told only once all of that is used up (`OutputLimitError`), in the app's usual
 *    failure notice. A tool call the cap cut off part way is never run: its arguments are not whole.
 */
import policyJson from "./output-limit.json";

type Policy = {
  carry_on_nudges: number;
  default_max_output_tokens: number;
  escalated_max_output_tokens: number;
  max_output_tokens: { model: string; tokens: number }[];
  stops: Record<string, string[]>;
  carry_on: string;
  carry_on_unsaid: string;
  message: string;
};

export const OUTPUT_LIMIT = policyJson as unknown as Policy;

/** How many hidden carry-on notes one step gets, after its one larger resend: Claude Code's three. */
export const CARRY_ON_NUDGES = OUTPUT_LIMIT.carry_on_nudges;

/** The hidden note a step capped mid-answer is sent, after its words so far. Written for the model. */
export const CARRY_ON = OUTPUT_LIMIT.carry_on;

/**
 * The hidden note a step capped before any of its answer was written is sent: it spent its whole cap
 * thinking, so nothing of it is on the person's screen to carry on from. Telling the model its words
 * are there made it say so ("There's no earlier reply on my end", Opus 5.5, live, 15 Dec 2026).
 */
export const CARRY_ON_UNSAID = OUTPUT_LIMIT.carry_on_unsaid;

/** The note for a capped step, by whether any of its answer's words reached the person. */
export function carryOnFor(saidWords: boolean): string {
  return saidWords ? CARRY_ON : CARRY_ON_UNSAID;
}

const MODELS = OUTPUT_LIMIT.max_output_tokens.map((row) => ({
  pattern: new RegExp(row.model, "i"),
  tokens: row.tokens,
}));

const STOPS = new Set(Object.values(OUTPUT_LIMIT.stops).flat());

/** The model's own largest answer, where the table lists it. */
export function maxOutputFor(model: string | undefined): number | undefined {
  if (!model) return undefined;
  return MODELS.find((row) => row.pattern.test(model))?.tokens;
}

/**
 * The cap a request starts with on a wire that must name one (Anthropic's Messages API): the
 * model's own largest answer, else Claude Code's default for a model it can't resolve.
 */
export function startingOutputCap(model: string | undefined): number {
  return maxOutputFor(model) ?? OUTPUT_LIMIT.default_max_output_tokens;
}

/** Whether a provider's stop reason, in any provider's spelling, says the answer reached its cap. */
export function isCapStop(reason: unknown): boolean {
  return typeof reason === "string" && STOPS.has(reason);
}

/**
 * The cap an operator set for every answer (`BOT_MAX_OUTPUT_TOKENS`), as Claude Code's
 * CLAUDE_CODE_MAX_OUTPUT_TOKENS: never more than the model takes, and never sent again larger.
 */
export function operatorOutputCap(
  env: Record<string, string | undefined>,
): number | undefined {
  const value = Number(env.BOT_MAX_OUTPUT_TOKENS?.trim());
  return Number.isInteger(value) && value > 0 ? value : undefined;
}

/** What a step capped mid-answer does next. */
export type Recovery =
  /** The same request once more, with this larger cap. */
  | { kind: "escalate"; cap: number }
  /** Carried on with the hidden note: this is the `attempt`th of `attempts`. */
  | { kind: "carry_on"; attempt: number; attempts: number };

/** One step's recovery: one larger resend where it helps, then up to three carry-on notes. */
export class OutputRecovery {
  private escalated = false;
  private nudged = 0;

  /** How many times this step has been sent again for its cap. */
  get count(): number {
    return (this.escalated ? 1 : 0) + this.nudged;
  }

  /**
   * The step's cap was just brought down to what the provider takes (a window the prompt and the cap
   * together passed): never sent larger again in this step.
   */
  keepCap(): void {
    this.escalated = true;
  }

  /**
   * After a capped answer: the next thing to try, or undefined when it is all used up.
   * `sent` is the cap the capped request named, if it named one; `fixed` says an operator set it;
   * `takes` is the largest the provider has said this model takes (learned-window.ts), if it has.
   */
  next(step: {
    model: string | undefined;
    sent: number | undefined;
    fixed?: boolean;
    takes?: number;
  }): Recovery | undefined {
    if (!this.escalated) {
      this.escalated = true;
      const listed =
        maxOutputFor(step.model) ?? OUTPUT_LIMIT.escalated_max_output_tokens;
      const largest =
        step.takes !== undefined ? Math.min(listed, step.takes) : listed;
      if (!step.fixed && step.sent !== undefined && step.sent < largest)
        return { kind: "escalate", cap: largest };
    }
    if (this.nudged >= CARRY_ON_NUDGES) return undefined;
    this.nudged += 1;
    return {
      kind: "carry_on",
      attempt: this.nudged,
      attempts: CARRY_ON_NUDGES,
    };
  }
}

/** What the person reads once every recovery is used up. */
export const OUTPUT_LIMIT_MESSAGE = OUTPUT_LIMIT.message;

/** A step still capped after its larger resend and every carry-on note. */
export class OutputLimitError extends Error {
  readonly cap: number | undefined;
  constructor(cap?: number) {
    super(OUTPUT_LIMIT_MESSAGE);
    this.name = "OutputLimitError";
    this.cap = cap;
  }
}
