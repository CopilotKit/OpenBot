/**
 * AN ANSWER THAT REACHED ITS OUTPUT LIMIT, RECOVERED BY ITSELF, the way Claude Code does it
 * (shared/output-limit.ts holds the rule, its numbers and its sources; every engine reads it).
 *
 * Before this the engine read a capped answer as a whole one: the person got a reply cut off
 * mid-sentence that looked finished, and a call cut off mid-arguments went back to the caller with
 * what parsed of them, or nothing, to be run. Here:
 *  - The answer's words stay on the person's screen, in the same message, open for the try that
 *    carries them on (`textHeld`).
 *  - A call the cap cut off part way is left out: never handed back, never run. Its start is already
 *    in the caller's thread, so the run ends with a snapshot that takes it out (run.ts `brokeMidCall`).
 *    Calls the step finished before the cap are handed back as usual, and the turn goes on from them.
 *  - With no whole call, the step is asked again: once with the model's largest answer where it was
 *    asked for less, then up to three times with the carry-on note after its words so far. The
 *    person is told only when every try is used up (`OutputLimitError`, in the run's RUN_ERROR).
 */
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { AIMessage, AIMessageChunk } from "@langchain/core/messages";
import { ChatGoogle } from "@langchain/google";
import {
  CARRY_ON,
  carryOnFor,
  isCapStop,
  OutputLimitError,
  type OutputRecovery,
  operatorOutputCap,
} from "../../shared/output-limit.ts";
import { startingFor } from "../../shared/learned-window.ts";
import type { Env } from "./models.ts";
import type { Carry, RunContext } from "./run-context.ts";

/** The answer budget the model is asked with, where one is set. */
export function outputBudgetOf(model: BaseChatModel): number | undefined {
  const fields = model as {
    maxTokens?: unknown;
    params?: { maxOutputTokens?: unknown };
  };
  const value =
    model instanceof ChatGoogle
      ? fields.params?.maxOutputTokens
      : fields.maxTokens;
  return typeof value === "number" && value > 0 ? value : undefined;
}

/** Ask the model for at most `budget` tokens of answer from here on. */
export function setOutputBudget(model: BaseChatModel, budget: number): void {
  if (model instanceof ChatGoogle) {
    const fields = model as unknown as { params?: Record<string, unknown> };
    if (fields.params) fields.params.maxOutputTokens = budget;
    return;
  }
  (model as { maxTokens?: number }).maxTokens = budget;
}

/**
 * The budget a run starts with: an operator's own cap (`BOT_MAX_OUTPUT_TOKENS`) where one is set,
 * then never more than a provider has said this model takes (learned-window.ts). Whether the cap is
 * the operator's, which is never sent again larger, as Claude Code keeps a cap the person set.
 */
export function startingBudget(
  model: BaseChatModel,
  env: Env,
  learned: number | undefined,
): { fixed: boolean } {
  const operator = operatorOutputCap(env);
  if (operator !== undefined) setOutputBudget(model, operator);
  const asked = outputBudgetOf(model);
  if (learned !== undefined && (asked === undefined || learned < asked))
    setOutputBudget(model, learned);
  return { fixed: operator !== undefined };
}

/**
 * Whether an answer stopped at its output limit, in its provider's way of saying so: Anthropic's
 * `stop_reason` (`max_tokens`, or `model_context_window_exceeded` when the answer filled the window),
 * which LangChain keeps on the response or on the streamed `message_delta`; OpenAI's Chat Completions
 * `finish_reason: "length"`; the Responses API's answer left incomplete for `max_output_tokens`;
 * Gemini's `MAX_TOKENS`.
 */
export function cappedAnswer(message: AIMessage | AIMessageChunk): boolean {
  const metadata = (message.response_metadata ?? {}) as Record<string, unknown>;
  const kwargs = (message.additional_kwargs ?? {}) as Record<string, unknown>;
  const incomplete = (
    metadata.incomplete_details as { reason?: unknown } | null | undefined
  )?.reason;
  return [
    metadata.stop_reason,
    kwargs.stop_reason,
    metadata.finish_reason,
    metadata.finishReason,
    incomplete,
  ].some(isCapStop);
}

/**
 * Whether a call's streamed arguments are whole: a JSON object that parses. In an answer the cap cut
 * off, the call it was writing is the one whose arguments don't, and an empty one is not taken as
 * whole there either.
 */
export function wholeArguments(args: string): boolean {
  if (!args.trim()) return false;
  try {
    const value = JSON.parse(args);
    return !!value && typeof value === "object" && !Array.isArray(value);
  } catch {
    return false;
  }
}

/** The model a chat model was built for, by its provider's name, where it has one. */
function modelOf(model: BaseChatModel): string | undefined {
  const named =
    (model as { model?: unknown }).model ??
    (model as { modelName?: unknown }).modelName;
  return typeof named === "string" && named ? named : undefined;
}

/**
 * After a step's answer stopped at its output limit: true when the step is to be asked again (its
 * budget raised, or its carry-on note set on `carry`), false when it is done (it made whole calls,
 * handed back as usual). Throws `OutputLimitError` once every try is used up.
 */
export function carryOnCapped(
  run: RunContext,
  carry: Carry,
  recovery: OutputRecovery,
  step: AIMessage,
): boolean {
  if ((step.tool_calls?.length ?? 0) > 0) {
    run.log.warn(
      JSON.stringify({
        type: "output-limit-calls-handed-back",
        calls: step.tool_calls?.length,
      }),
    );
    return false;
  }
  const sent = outputBudgetOf(run.model);
  const takes = startingFor(run.at, undefined).outputBudget;
  const next = recovery.next({
    model: modelOf(run.model) ?? run.at.model,
    sent,
    fixed: run.outputCapFixed === true,
    ...(takes !== undefined ? { takes } : {}),
  });
  if (!next) {
    run.log.warn(
      JSON.stringify({
        type: "output-limit-recovery-used-up",
        tries: recovery.count,
        ...(sent !== undefined ? { cap: sent } : {}),
      }),
    );
    throw new OutputLimitError(sent);
  }
  if (next.kind === "escalate") {
    setOutputBudget(run.model, next.cap);
    // Words on the person's screen can't be said again: carried on from them. Else the same request.
    carry.note = carry.said.trim() ? CARRY_ON : undefined;
    run.log.warn(
      JSON.stringify({
        type: "output-limit-resent-larger",
        ...(sent !== undefined ? { from: sent } : {}),
        to: next.cap,
        said: carry.said.length > 0,
      }),
    );
    return true;
  }
  // Words on screen carry on from where they stopped; a step that spent its cap thinking writes now.
  carry.note = carryOnFor(!!carry.said.trim());
  run.log.warn(
    JSON.stringify({
      type: "output-limit-carry-on",
      attempt: next.attempt,
      attempts: next.attempts,
      said: carry.said.length > 0,
    }),
  );
  return true;
}

/** The step is done: words left open for a carry-on are closed. */
export function closeHeldText(run: RunContext, carry: Carry): void {
  if (!carry.textHeld) return;
  carry.textHeld = false;
  run.emit({
    type: "TEXT_MESSAGE_END",
    messageId: carry.messageId,
  } as Parameters<RunContext["emit"]>[0]);
}
