/**
 * What one run holds while it answers (run.ts), shared by the parts that make each step: the
 * history it sends (step-history.ts) and the tools it binds (step-tools.ts).
 */
import {
  type BaseEvent,
  type TokenUsage,
  type Tool,
  tokenUsageFromLangChainMetadata,
} from "@ag-ui/core";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { AIMessageChunk } from "@langchain/core/messages";
import type { RunnableConfig } from "@langchain/core/runnables";
import type { ModelAt } from "../../shared/learned-window.ts";
import { inputTokensOf } from "./context-room.ts";
import type { RunMode } from "./retry.ts";

export type Emit = (event: BaseEvent) => void;

/**
 * What one step has put on the person's screen so far, kept across its tries (`retry.ts`), so a try
 * after a broken answer carries on the same message instead of starting another.
 */
export type Carry = {
  /** The step's message: its words, and the parent of its calls. */
  messageId: string;
  /** Whether its TEXT_MESSAGE_START was sent. */
  textOpen: boolean;
  /** The words it has said, across every try. */
  said: string;
  /** Calls a broken try started and never finished, to be closed before the next try. */
  unfinished: string[];
  /**
   * Calls a broken try finished writing before it broke: each closed with TOOL_CALL_END the moment
   * its arguments were whole, so the caller may already be running it (`streamStep`). Such a try is
   * never asked again, as one that broke inside a call is not: a new try could make the same call a
   * second time.
   */
  finished?: string[];
  /** A try is under way after a failure, and says `openbot.reconnected` once it answers. */
  reconnecting: boolean;
  /**
   * The note the next try is sent after the words so far, where it is not the dropped connection's
   * `CONTINUE`: the carry-on after an answer reached its output limit (output-limit.ts). Sent even
   * with no words, after a cap cut off only a call.
   */
  note?: string;
  /**
   * The step's words were left open at an answer that reached its output limit, so the try that
   * carries it on joins them; closed once the step is done (output-limit.ts).
   */
  textHeld?: boolean;
};

export type RunContext = {
  tools: readonly Tool[];
  model: BaseChatModel;
  emit: Emit;
  signal?: AbortSignal;
  /**
   * The caller turned this step's tools off (`forwardedProps.openbotToolsOff`: the last step of a
   * turn its run guard wound up). The tool list goes as the step before, so the provider's cache
   * holds; `choiceNone` sends `tool_choice: "none"` where the route says so
   * (`tools.off_step` in shared/model-call-policy.json), and any call made anyway goes back to the
   * caller, which refuses it.
   */
  toolsOff?: { choiceNone: boolean };
  /**
   * The room in front of this Bot edited what it sent (`forwardedProps.openbotContextRoom`: a result
   * cleared, a step left out, or a harder try after a refusal): what it sent is not what an earlier
   * request was sent, so Claude's thinking is sent with its binding control (thinking-binding.ts).
   */
  serverEdited?: boolean;
  /** What the run's first model call came to, as the provider counted it, for the run's report. */
  firstCallTokens?: number;
  /**
   * The run's model, where it is served and on whose account, for what a provider's refusal teaches
   * about it (shared/learned-window.ts): its window, and the answer budget it takes.
   */
  at: ModelAt;
  /**
   * The run asked Claude for its progress updates, so a thinking block with text is a line for the
   * person (progress-updates.ts). Otherwise thinking is never shown.
   */
  progressUpdates: boolean;
  /**
   * The thread's key for OpenAI's prompt cache, sent on every call of the run (prompt-cache-key.ts),
   * or undefined where the model's address does not take it or refused it.
   */
  cacheKey?: string | undefined;
  /**
   * The conversation the run is in, for what a provider's refusal teaches about it (Claude's thinking
   * bound elsewhere, thinking-binding.ts).
   */
  threadId?: string | undefined;
  /**
   * Whether a step whose model call failed for a passing reason is asked again here (`retry.ts`):
   * always, but for a run the server retries itself (`openbotSendOnce`).
   */
  retries: boolean;
  /**
   * Whether anybody watches the run: one nobody watches (a routine, a task) waits out a provider's
   * longer wait (`forwardedProps.openbotUnattended`, `shared/model-retry.ts`).
   */
  mode: RunMode;
  /**
   * A try that broke while it was writing a call was asked again: the half-written call is in the
   * caller's thread, and the run ends with a MESSAGES_SNAPSHOT that holds only what the step made.
   * So does a step whose answer reached its output limit while writing a call (output-limit.ts).
   */
  brokeMidCall: boolean;
  /** The answer budget is an operator's own (`BOT_MAX_OUTPUT_TOKENS`): never sent again larger. */
  outputCapFixed?: boolean;
  /**
   * What each of this run's model calls used, as the provider counted it (`usage_metadata`), for the
   * run's own RUN_FINISHED or RUN_ERROR (`runUsage`).
   */
  usage: TokenUsage[];
  log: Pick<Console, "warn" | "error">;
};

export function runOf(config: RunnableConfig): RunContext {
  return (config.configurable as { openbot: RunContext }).openbot;
}

/**
 * One model call's usage, kept for the run's end: the provider's own counts as LangChain gives them
 * (`usage_metadata`, which counts cache reads and writes inside the input, as AG-UI does), with the
 * provider and the model the answer named. A call whose provider said nothing adds nothing.
 */
export function counted(
  run: RunContext,
  whole: AIMessageChunk,
  step = true,
): void {
  // The first step's input, cached included, for the room the server counts the thread by: not a
  // summary's, which is another request.
  if (step) run.firstCallTokens ??= inputTokensOf(whole);
  const metadata = (whole.response_metadata ?? {}) as {
    model?: unknown;
    model_name?: unknown;
  };
  // The model the answer named, else the one this run's model was asked for (Claude's stream names
  // it only on `message_start`, which LangChain does not keep on the answer).
  const named =
    metadata.model ??
    metadata.model_name ??
    (run.model as { model?: unknown }).model;
  let provider: string | undefined;
  try {
    provider = run.model._llmType();
  } catch {
    // No name: the entry goes without one.
  }
  const entry = tokenUsageFromLangChainMetadata(whole.usage_metadata, {
    ...(provider ? { provider } : {}),
    ...(typeof named === "string" && named ? { model: named } : {}),
  });
  if (entry) run.usage.push(entry);
}
