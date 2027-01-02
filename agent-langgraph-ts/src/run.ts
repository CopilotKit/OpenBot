/**
 * One AG-UI run: the LangGraph graph that answers it, and the events it streams.
 *
 * THE CONTRACT: PLAIN AG-UI, the one a Bot somebody connects keeps. Nothing here is OpenBot's alone,
 * so anything the built-in Bot does, a connected Bot can do the same way.
 *  - The whole thread the caller sent is the conversation. Its system messages are the Bot's
 *    instructions (`history.ts`).
 *  - `input.tools` are this run's tools, and the caller runs them. A call to any of them ends the
 *    run with the call unanswered: streamed as TOOL_CALL_START / ARGS / END, then RUN_FINISHED with a
 *    success outcome naming the calls left (`pendingToolCallIds`, in the order the model made them),
 *    as AG-UI's tool calls say (https://docs.ag-ui.com/spec/draft/events/tool-calls). The next run
 *    brings each result back as a `tool` message, and the turn carries on from there. Several calls
 *    in one step hand back together, each under its own id. OpenBot answers them through policy,
 *    approvals and the audit trail, and runs computer calls in the order the model made them.
 *  - No tool is ever run here, `recall_earlier_results` included: the host that cleared a result
 *    reads it back (`context-room.ts`).
 *  - Gemini's thought signature on a handed-back call travels the AG-UI way: a
 *    REASONING_ENCRYPTED_VALUE on the call, and `encryptedValue` on it in the snapshot, which the
 *    caller returns unchanged with the call (https://docs.ag-ui.com/spec/draft/events/reasoning).
 *  - Every run ends with RUN_FINISHED or one RUN_ERROR (`errors.ts`), which says what the run's
 *    model calls used as AG-UI's `usage` (one entry per provider and model, `runUsage`), where the
 *    provider counted any.
 *  - No closing MESSAGES_SNAPSHOT. Every message a step adds is already in the caller's thread from
 *    its events (TEXT_MESSAGE_*, TOOL_CALL_*, TOOL_CALL_RESULT, REASONING_ENCRYPTED_VALUE), and a
 *    snapshot is the whole thread: each step of a long task sent the whole conversation back, N²/2
 *    messages over a turn of N steps (FOUND IN THE WASTE AUDIT AFTER 1.2.7). A caller that takes
 *    a run with no snapshot builds the same thread, as it does for any AG-UI agent that sends none.
 *    The one exception: a step asked again after a try that broke while writing a call (retry.ts)
 *    ends with a snapshot, the only AG-UI way to take the half-written call out of the thread.
 *  - A model call that fails for a passing reason (a dropped connection, a server error, an
 *    overload, a passing 429) is asked again here, with backoff, and the run carries on from where
 *    the step was; meanwhile the run sends CUSTOM `openbot.reconnecting` (`retry.ts`).
 *
 * THE ONE OPENBOT EXTENSION: MODEL ROUTING. This engine has no model of its own, so the caller may
 * name one in `forwardedProps`, AG-UI's channel for what only the agent reads: `openbotModel`,
 * `openbotModelRoute`, `openbotOrganization` and `openbotSendOnce` (`models.ts`). Every key is
 * optional, and a stock agent ignores them; a connected Bot brings its own model.
 *
 * HOW THIS AGENT WORKS INSIDE, which no caller needs to know:
 *  - No step budget. A turn runs as long as the task needs: every step is sent its tools, and a
 *    turn ends when the model answers in words or the caller stops the run. A long task takes
 *    hundreds of steps, each its own run, and nothing here counts them. One step's own size is
 *    still bounded by the model's own limits.
 *  - History sanitising, so no dangling tool call reaches the model.
 *  - No room of its own in the conversation (`context-room.ts`): each step sends it as it came.
 *    Compaction is OpenBot's model gateway's, clearing and the harder tries after a too-long
 *    refusal are the host's, as for every Bot, so no request is ever cut by two layers.
 *  - Progress reminders come from the caller (the host), like any AG-UI agent's: this agent adds
 *    none of its own.
 *
 * WHERE EACH PART LIVES. This file runs the steps: the graph, the stream of one model call and its
 * events, the tries after a passing failure, a provider's refusals, the run's start and end. What a
 * step sends as the conversation, and what it keeps of its answer, is `step-history.ts` (each
 * provider's form). Which tools it is bound with is `step-tools.ts`. What a run holds while it
 * answers is `run-context.ts`.
 */
import { randomUUID } from "node:crypto";
import {
  aggregateTokenUsage,
  type BaseEvent,
  type Message,
  type RunAgentInput,
  type TokenUsage,
} from "@ag-ui/core";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import {
  AIMessage,
  type AIMessageChunk,
  type BaseMessage,
  type ToolMessage,
} from "@langchain/core/messages";
import type { RunnableConfig } from "@langchain/core/runnables";
import {
  Annotation,
  END,
  messagesStateReducer,
  START,
  StateGraph,
} from "@langchain/langgraph";
import { smallerOutputBudget } from "../../shared/context-overflow.ts";
import { LEFT_OUT_ID } from "../../shared/context-room.ts";
import {
  learnFrom,
  type ModelAt,
  startingFor,
} from "../../shared/learned-window.ts";
import { modelCallFailureLine } from "../../shared/model-call-log.ts";
import { OutputRecovery } from "../../shared/output-limit.ts";
import {
  refusesContextEditing,
  runContextWindow,
  sendsContextEditing,
  stopContextEditing,
  tooBig,
} from "./context-room.ts";
import {
  ContextTooLongError,
  declinedByGateway,
  droppedConnection,
  MODEL_REFUSED,
  ModelDeclinedError,
  modelCallFailureOf,
  runFailure,
} from "./errors.ts";
import { modelMessages, STANDING_ROLE_PREFIX } from "./history.ts";
import {
  botSettings,
  chatModel,
  type Env,
  gatewayUrl,
  modelBaseUrl,
  providerName,
  type RunModel,
  runHarnessProfile,
  runModel,
  runRoute,
} from "./models.ts";
import {
  cappedAnswer,
  carryOnCapped,
  closeHeldText,
  outputBudgetOf,
  setOutputBudget,
  startingBudget,
  wholeArguments,
} from "./output-limit.ts";
import {
  ProgressUpdateLines,
  refusesProgressUpdates,
  showsProgressUpdates,
  stopProgressUpdates,
} from "./progress-updates.ts";
import {
  cachesPrompt,
  refusesPromptCache,
  stopPromptCache,
} from "./prompt-cache.ts";
import {
  keysPromptCache,
  promptCacheKey,
  refusesPromptCacheKey,
} from "./prompt-cache-key.ts";
import { reasoningFamily, reasoningOf, withWorkingLines } from "./reasoning.ts";
import {
  type FailureKind,
  passingFailure,
  pause,
  RECONNECTED,
  RECONNECTING,
  Retries,
} from "./retry.ts";
import { noteRetried, retryMetadataOf } from "./retry-details.ts";
import {
  type Carry,
  counted,
  type Emit,
  type RunContext,
  runOf,
} from "./run-context.ts";
import {
  asAgui,
  keptStep,
  reportFirstCall,
  stepMessages,
} from "./step-history.ts";
import { boundModel, stepTools, toolsOffFor } from "./step-tools.ts";
import {
  bindsThinking,
  boundElsewhere,
  needsThinkingBinding,
  recoverThinking,
  refusesThinkingBinding,
  stopThinkingBinding,
} from "./thinking-binding.ts";
import { signatureOf, signatureOfDelta } from "./thought-signatures.ts";
import { WorkingLines } from "./working-lines.ts";

export type { Emit, RunContext } from "./run-context.ts";

export type RunOptions = {
  emit: Emit;
  signal?: AbortSignal;
  env?: Env;
  /** For tests: the model a run would otherwise build from the environment. */
  makeModel?: (run: RunModel, env: Env) => BaseChatModel;
  log?: Pick<Console, "warn" | "error">;
};

const State = Annotation.Root({
  messages: Annotation<BaseMessage[]>({
    reducer: messagesStateReducer,
    default: () => [],
  }),
});
type StateType = typeof State.State;

type Slot = {
  index: number;
  id?: string;
  name?: string;
  args: string;
  started: boolean;
  /** Closed with TOOL_CALL_END as soon as its arguments were whole, before the answer ended. */
  ended?: boolean;
  /** Gemini's thought signature, as its OpenAI-compatible API streams it on the call. */
  signature?: string;
};

/**
 * Whether the model declined to answer, in its provider's way of saying so, with what it said about
 * why. Undefined for an answer it gave.
 *
 * - Anthropic: `stop_reason: "refusal"` with `stop_details` (`category`, `explanation`), on the
 *   response on a whole answer and on the `message_delta` on a streamed one, which LangChain keeps
 *   in `additional_kwargs` (https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/handle-streaming-refusals).
 *   A refusal can come after part of an answer, which Anthropic says to discard: the words are
 *   never the message, the decline is.
 * - OpenAI: `finish_reason: "content_filter"` (Chat Completions) or an answer left incomplete for
 *   `content_filter` (Responses), its filter stopping the answer; or `refusal` content, the model's
 *   own words declining.
 * - Gemini: a safety stop (`SAFETY`, `PROHIBITED_CONTENT`, `BLOCKLIST`, `SPII`).
 */
function declined(
  message: AIMessageChunk,
  model: string | undefined,
): ModelDeclinedError | undefined {
  const metadata = (message.response_metadata ?? {}) as Record<string, unknown>;
  const kwargs = (message.additional_kwargs ?? {}) as Record<string, unknown>;
  const named = (metadata.model ?? metadata.model_name ?? model) as unknown;
  const which = typeof named === "string" && named ? { model: named } : {};
  if (metadata.stop_reason === "refusal" || kwargs.stop_reason === "refusal") {
    const details = (kwargs.stop_details ?? metadata.stop_details) as
      | { category?: unknown; explanation?: unknown }
      | null
      | undefined;
    const category =
      typeof details?.category === "string" ? details.category : undefined;
    const explanation =
      typeof details?.explanation === "string"
        ? details.explanation
        : undefined;
    return new ModelDeclinedError(
      explanation
        ? `Claude declined to answer this request. ${explanation}`
        : "Claude declined to answer this request.",
      { ...which, category, explanation },
    );
  }
  const finish = metadata.finishReason ?? metadata.finish_reason;
  // Chat Completions' finish reason, or the Responses API's answer left incomplete by the filter.
  const incomplete = (
    metadata.incomplete_details as { reason?: unknown } | null | undefined
  )?.reason;
  if (finish === "content_filter" || incomplete === "content_filter")
    return new ModelDeclinedError(
      "The model's content filter stopped this answer.",
      { ...which, category: "content_filter" },
    );
  const refusal = (
    message.additional_kwargs as { refusal?: unknown } | undefined
  )?.refusal;
  if (typeof refusal === "string" && refusal.trim())
    return new ModelDeclinedError(refusal.trim(), {
      ...which,
      category: "refusal",
      explanation: refusal.trim(),
    });
  if (
    typeof finish === "string" &&
    /^(SAFETY|PROHIBITED_CONTENT|BLOCKLIST|SPII)$/.test(finish)
  )
    return new ModelDeclinedError("Gemini declined to answer this request.", {
      ...which,
      category: "safety",
    });
  return undefined;
}

/**
 * One model call, streamed as it arrives: its words as one text message, and each tool call under
 * its own id as soon as the provider names it (parallel calls interleave safely: each is keyed by
 * its index in the response).
 *
 * EACH CALL IS CLOSED THE MOMENT ITS ARGUMENTS ARE WHOLE, NOT WHEN THE ANSWER ENDS. Its TOOL_CALL_END
 * goes out as soon as what it has written parses as a JSON object, while the model may still be
 * writing the calls after it, so the caller can start running it at once. Claude Code runs a tool
 * as soon as its block has streamed ("Streaming tool execution is now always enabled", Claude Code
 * 2.1.154, github.com/anthropics/claude-code CHANGELOG.md), and Codex starts each call at its
 * `response.output_item.done` ("Process items as they arrive. A tool can start before its response
 * is complete.", openai/codex codex-rs/config/src/config_toml.rs); both read 16 Dec 2026. Measured on
 * Claude Code's own transcripts on OpenBot's build Mac the same day: in 86.5% of its replies with two
 * or more tool calls, a tool's result came back before the reply had finished.
 *
 * Whole is safe to act on: a call's arguments are one JSON object, and no part of one parses until
 * its closing brace, which is its last character. So a call the output limit or a broken connection
 * cut off is never closed early (`wholeArguments`), and is left out as before.
 */
async function streamStep(
  model: BaseChatModel | ReturnType<NonNullable<BaseChatModel["bindTools"]>>,
  messages: BaseMessage[],
  run: RunContext,
  carry: Carry,
): Promise<AIMessage> {
  const messageId = carry.messageId;
  const slots = new Map<string, Slot>();
  // What earlier tries of this step said, which this one carries on (`retry.ts`).
  const before = carry.said;
  let whole: AIMessageChunk | undefined;
  const answering = () => {
    if (!carry.reconnecting) return;
    carry.reconnecting = false;
    run.emit({ type: "CUSTOM", name: RECONNECTED, value: {} } as BaseEvent);
  };

  const start = (slot: Slot) => {
    // The update that introduces this call is said before it.
    updates?.end();
    working?.end();
    slot.started = true;
    run.emit({
      type: "TOOL_CALL_START",
      toolCallId: slot.id,
      toolCallName: slot.name,
      parentMessageId: messageId,
    } as BaseEvent);
    if (slot.args)
      run.emit({
        type: "TOOL_CALL_ARGS",
        toolCallId: slot.id,
        delta: slot.args,
      } as BaseEvent);
  };

  /**
   * The tool-call pieces a chunk carries. Most providers stream a call as `tool_call_chunks`; Gemini
   * (@langchain/google) streams it whole, as `tool_calls` with no chunks, and a run that read only
   * the chunks saw no call at all. A whole call is one piece of its own.
   */
  let wholeCalls = 0;
  /** The response indexes of calls the provider runs itself (`server_tool_use`): never the Bot's. */
  const providerRun = new Set<unknown>();
  const callPieces = (chunk: AIMessageChunk) => {
    if (chunk.tool_call_chunks?.length) return chunk.tool_call_chunks;
    return (chunk.tool_calls ?? []).map((call) => ({
      id: call.id,
      name: call.name,
      args: JSON.stringify(call.args ?? {}),
      index: `whole-${wholeCalls++}`,
    }));
  };

  /** A call's slot, keyed by its index in the response (or its id where it has no index). */
  const slotFor = (piece: { index?: unknown; id?: unknown }): Slot => {
    const key =
      piece.index !== undefined && piece.index !== null
        ? `index:${piece.index}`
        : `id:${piece.id}`;
    let slot = slots.get(key);
    if (!slot) {
      slot = { index: slots.size, args: "", started: false };
      slots.set(key, slot);
    }
    return slot;
  };

  /** A line about the work, said as a status line on AG-UI's reasoning channel. */
  const sayProgressLine = (line: string) => {
    const id = randomUUID();
    run.emit({ type: "REASONING_START", messageId: id } as BaseEvent);
    run.emit({
      type: "REASONING_MESSAGE_START",
      messageId: id,
      role: "reasoning",
    } as BaseEvent);
    run.emit({
      type: "REASONING_MESSAGE_CONTENT",
      messageId: id,
      delta: line,
    } as BaseEvent);
    run.emit({
      type: "REASONING_MESSAGE_END",
      messageId: id,
    } as BaseEvent);
    run.emit({ type: "REASONING_END", messageId: id } as BaseEvent);
  };
  const droppedLine = (text: string) =>
    console.warn(
      JSON.stringify({
        type: "progress-update-dropped",
        where: "engine",
        chars: text.length,
      }),
    );
  // On a run that asked for Claude's progress updates, each one is a status line on AG-UI's
  // reasoning channel, where it was written: before the call it introduces (progress-updates.ts).
  const updates = run.progressUpdates
    ? new ProgressUpdateLines(sayProgressLine, droppedLine)
    : undefined;
  // A line the model marks as about its work (OpenAI's commentary) is one too, wherever the step can
  // carry it back to the model with its reasoning (working-lines.ts, reasoning.ts).
  const working =
    reasoningFamily(run.model) === "responses"
      ? new WorkingLines((line) => {
          // Its size only, never its words: how often a model marks its lines is read from this.
          console.log(
            JSON.stringify({
              type: "working-line-shown-as-progress",
              chars: line.length,
            }),
          );
          sayProgressLine(line);
        }, droppedLine)
      : undefined;
  /** The answer broke for a passing reason after it had finished a call: it ends at its calls. */
  let brokeAfterCalls = false;
  try {
    const stream = await model.stream(messages, {
      signal: run.signal,
      // LangChain's OpenAI clients send it as `prompt_cache_key`, on Responses and Chat Completions.
      ...(run.cacheKey ? ({ promptCacheKey: run.cacheKey } as object) : {}),
    });
    for await (const chunk of stream as AsyncIterable<AIMessageChunk>) {
      answering();
      whole = whole ? whole.concat(chunk) : chunk;
      take(chunk);
    }
  } catch (error) {
    // A call this try started is left unfinished; it is closed if the step is asked again.
    carry.unfinished = [...slots.values()]
      .filter((slot) => slot.started && !slot.ended && slot.id)
      .map((slot) => slot.id as string);
    // One it finished may be running already: the try is never asked again (`answer`).
    carry.finished = [...slots.values()]
      .filter((slot) => slot.ended && slot.id)
      .map((slot) => slot.id as string);
    // OpenBot's model gateway saying the model declined: a refusal, never a failure to ask again.
    const failure = declinedByGateway(error) ?? error;
    if (!endsAtFinishedCalls(run, carry, failure, whole)) throw failure;
    brokeAfterCalls = true;
    // The error's name and code only: its message can carry an address, its body a request.
    const link = failure as { name?: unknown; code?: unknown };
    run.log.warn(
      JSON.stringify({
        type: "model-call-ended-at-its-calls",
        kind: passingFailure(failure)?.kind,
        calls: carry.finished.length,
        cut: carry.unfinished.length,
        error: typeof link?.name === "string" ? link.name : typeof failure,
        ...(typeof link?.code === "string" ? { code: link.code } : {}),
      }),
    );
  }
  answering();
  updates?.end();
  // A step that made no call and said nothing of its own ends the turn on its working line: its words.
  const last = working?.finish(carry.textOpen || slots.size > 0);
  if (last) say(last);
  if (whole && !brokeAfterCalls) counted(run, whole);
  // An answer stopped at its output limit leaves its words open, for a carry-on (output-limit.ts).
  const capped = !!whole && !brokeAfterCalls && cappedAnswer(whole);
  if (carry.textOpen && capped) carry.textHeld = true;
  else if (carry.textOpen) {
    carry.textHeld = false;
    run.emit({ type: "TEXT_MESSAGE_END", messageId } as BaseEvent);
  }
  if (!whole) return new AIMessage({ id: messageId, content: before });
  return answered(whole);

  /** Words of the step's own, said as the Bot's words. */
  function say(delta: string): void {
    if (!carry.textOpen) {
      carry.textOpen = true;
      run.emit({
        type: "TEXT_MESSAGE_START",
        messageId,
        role: "assistant",
      } as BaseEvent);
    }
    carry.said += delta;
    run.emit({ type: "TEXT_MESSAGE_CONTENT", messageId, delta } as BaseEvent);
  }

  /** One chunk of the answer, said as it arrives. */
  function take(chunk: AIMessageChunk): void {
    updates?.add(chunk.content);
    const delta = working ? working.words(chunk) : chunk.text;
    if (delta) {
      updates?.end();
      say(delta);
    }
    /*
     * A CALL THE PROVIDER RUNS ITSELF IS NOT THE BOT'S TO RUN. Claude's tool search runs on Anthropic's
     * servers inside the response (`server_tool_use`), and @langchain/anthropic streams its input as
     * tool-call pieces at the block's index with no id or name. Read as a call, it took the id and name
     * of the next real call, which was then started twice. Its block stays in the step's content
     * (reasoning.ts carries it back); its pieces are not a call.
     */
    if (Array.isArray(chunk.content))
      for (const part of chunk.content as { type?: unknown; index?: unknown }[])
        if (part?.type === "server_tool_use" && part.index !== undefined)
          providerRun.add(part.index);
    for (const piece of callPieces(chunk)) {
      if (piece.index !== undefined && providerRun.has(piece.index)) continue;
      const slot = slotFor(piece);
      if (piece.id && !slot.id) slot.id = piece.id;
      if (piece.name && !slot.name) slot.name = piece.name;
      if (slot.ended) {
        // Nothing follows a whole object but whitespace; anything else would be a broken call.
        if (piece.args?.trim())
          run.log.warn(JSON.stringify({ type: "tool-call-args-after-end" }));
        slot.args += piece.args ?? "";
        continue;
      }
      if (slot.started) {
        if (piece.args)
          run.emit({
            type: "TOOL_CALL_ARGS",
            toolCallId: slot.id,
            delta: piece.args,
          } as BaseEvent);
        slot.args += piece.args ?? "";
      } else {
        slot.args += piece.args ?? "";
        if (slot.id && slot.name?.trim()) start(slot);
      }
      // Whole: closed now, so the caller can run it while the model writes the rest.
      if (slot.started && wholeArguments(slot.args)) {
        slot.ended = true;
        run.emit({ type: "TOOL_CALL_END", toolCallId: slot.id } as BaseEvent);
      }
    }
    // Gemini's OpenAI-compatible API puts the call's thought signature on its streamed delta,
    // which @langchain/openai keeps only in the raw calls (thought-signatures.ts).
    const raw = (
      chunk.additional_kwargs as { tool_calls?: unknown } | undefined
    )?.tool_calls;
    for (const delta of Array.isArray(raw) ? raw : []) {
      const signature = signatureOfDelta(delta);
      if (signature) slotFor(delta).signature = signature;
    }
  }

  /** The step as the thread keeps it, once its answer is whole. */
  function answered(whole: AIMessageChunk): AIMessage {
    const refusal = declined(whole, modelName(run.model));
    if (refusal) throw refusal;

    const ordered = [...slots.values()].sort((a, b) => a.index - b.index);
    const parsed = whole.tool_calls ?? [];
    // A call the output limit cut off part way, or one a broken answer never finished
    // (`endsAtFinishedCalls`), is never run: left out, and taken back out of the caller's thread by
    // the run's closing snapshot (output-limit.ts).
    const cut = new Set<string>();
    /*
     * A CALL WITH NO NAME IS NO CALL. FOUND LIVE ON OPENBOT CLOUD, 1 December 2026: a call this engine
     * started with the name `""` was kept in the conversation, and every later turn in it was refused,
     * by Claude (`tool_use.name: String should have at least 1 character`) and by Gemini
     * (`function_response.name: Name cannot be empty`). No provider takes a call without a name and no
     * tool answers to one, so it is left out: never started, never run, never sent back to the model.
     * The server drops one too, for every Bot.
     */
    const nameless = new Set<string>();
    const calls = ordered.flatMap((slot, position) => {
      slot.id ??= parsed[position]?.id ?? randomUUID();
      slot.name ??= parsed[position]?.name ?? "";
      if (!slot.name.trim()) {
        nameless.add(slot.id);
        return [];
      }
      if (
        (brokeAfterCalls && !slot.ended) ||
        (capped && !slot.ended && !wholeArguments(slot.args))
      ) {
        cut.add(slot.id);
        // Closed on the stream, as a broken try's call is (`reconnect`), and taken out by the snapshot.
        if (slot.started) {
          run.emit({ type: "TOOL_CALL_END", toolCallId: slot.id } as BaseEvent);
          run.brokeMidCall = true;
        }
        return [];
      }
      if (!slot.started) start(slot);
      // Closed already, as soon as its arguments were whole (see above), or now.
      if (!slot.ended)
        run.emit({ type: "TOOL_CALL_END", toolCallId: slot.id } as BaseEvent);
      const sealed = signatureOf(parsed[position]) ?? slot.signature;
      if (sealed)
        run.emit({
          type: "REASONING_ENCRYPTED_VALUE",
          subtype: "tool-call",
          entityId: slot.id,
          encryptedValue: sealed,
        } as BaseEvent);
      let args: Record<string, unknown> = {};
      try {
        const value = slot.args.trim() ? JSON.parse(slot.args) : {};
        if (value && typeof value === "object" && !Array.isArray(value))
          args = value;
      } catch {
        args =
          (parsed[position]?.args as Record<string, unknown> | undefined) ?? {};
      }
      // What else the provider put on the call (Gemini's thought signature) stays with it.
      return [
        {
          ...(parsed[position] ?? {}),
          id: slot.id,
          name: slot.name,
          args,
          type: "tool_call" as const,
          ...(sealed ? { thoughtSignature: sealed } : {}),
        },
      ];
    });
    if (nameless.size > 0)
      console.warn(
        JSON.stringify({
          type: "nameless-tool-call-dropped",
          where: "engine",
          count: nameless.size,
        }),
      );

    // What the run's thread keeps of the step, the provider's own content with it (step-history.ts).
    if (cut.size > 0 && capped)
      run.log.warn(
        JSON.stringify({ type: "output-limit-call-left-out", count: cut.size }),
      );
    const kept = keptStep(whole, {
      messageId,
      before,
      calls,
      nameless: cut.size > 0 ? new Set([...nameless, ...cut]) : nameless,
    });
    // Lines said as progress lines are not the step's words: those are what it said as words, and the
    // lines go back to the model with its reasoning, marked as it marked them (reasoning.ts).
    const step = working?.said.length
      ? withWorkingLines(
          new AIMessage({
            id: kept.id,
            content: carry.said,
            tool_calls: kept.tool_calls,
            additional_kwargs: kept.additional_kwargs,
            response_metadata: kept.response_metadata,
            ...(kept.usage_metadata
              ? { usage_metadata: kept.usage_metadata }
              : {}),
          }),
          working.said,
        )
      : kept;
    // And for every later run: the step's reasoning, on its message, the AG-UI way (reasoning.ts).
    // Only on a message the caller holds, one with words or a call.
    const reasoning =
      carry.textOpen || calls.length > 0
        ? reasoningOf(step, run.model)
        : undefined;
    if (reasoning)
      run.emit({
        type: "REASONING_ENCRYPTED_VALUE",
        subtype: "message",
        entityId: messageId,
        encryptedValue: reasoning,
      } as BaseEvent);
    return step;
  }
}

/**
 * Whether an answer that broke ends here at the calls it finished, rather than being asked again or
 * failing the run.
 *
 * A CALL IT FINISHED MAY BE RUNNING ALREADY (each starts as soon as it is written, `streamStep`), so
 * the step is never asked again: a new try could write it, and run it, a second time. Claude Code's
 * rule for a server error, a dropped connection or a stall after the model completed a tool call:
 * "Claude Code doesn't re-run the request, because that could execute the same tool calls twice. It
 * keeps what Claude completed, runs any tool calls Claude finished, and continues the turn from their
 * results" (code.claude.com/docs/en/errors, "Automatic retries", read 18 Dec 2026). Codex the same:
 * each finished item enters the history as it completes, its call runs, and the half-written ones
 * drop out (openai/codex codex-rs/core, read 18 Dec 2026). So the step ends with its words and the
 * calls it finished; the one it was still writing is closed and left out, never run; and the turn
 * goes on from their results with no error and nothing for the person to press.
 *
 * Only for a passing failure, on a run that retries its own calls (`run.retries`). Anything else ends
 * the run as before. Before this, the run ended on the failure for the server to carry the turn on,
 * and the server, reading this engine as one that retries its own calls, did not while a person
 * watched (`run-carry-on.ts`, `WHERE_NOBODY_RETRIED`): each side left the retry to the other, and the
 * turn stopped until the person pressed Continue.
 */
function endsAtFinishedCalls(
  run: RunContext,
  carry: Carry,
  failure: unknown,
  whole: AIMessageChunk | undefined,
): boolean {
  if (!whole || (carry.finished?.length ?? 0) === 0) return false;
  if (!run.retries || run.signal?.aborted) return false;
  return passingFailure(failure) !== undefined;
}

/** The model a chat model was built for, by its provider's name, where it has one. */
function modelName(model: BaseChatModel): string | undefined {
  const named =
    (model as { model?: unknown }).model ??
    (model as { modelName?: unknown }).modelName;
  return typeof named === "string" && named ? named : undefined;
}

/**
 * A run's `usage` for its RUN_FINISHED or RUN_ERROR, as AG-UI 1.0 defines it: one entry per provider
 * and model, summed over the run's calls (https://docs.ag-ui.com/spec/draft/events/lifecycle). None
 * where no call reported any, never zeros.
 */
function runUsage(usage: readonly TokenUsage[]): { usage?: TokenUsage[] } {
  return usage.length > 0 ? { usage: aggregateTokenUsage([...usage]) } : {};
}

/**
 * Between two tries of a step: the calls the broken try started are closed, so no call is left
 * open in the caller's thread (the snapshot the run then ends with holds only the calls the step finally
 * made), the person is told the Bot is reconnecting, and the wait is waited, or the run stopped.
 */
async function reconnect(
  run: RunContext,
  carry: Carry,
  kind: FailureKind,
  next: { waitMs: number; attempt: number; attempts: number },
  error: unknown,
): Promise<void> {
  for (const toolCallId of carry.unfinished)
    run.emit({ type: "TOOL_CALL_END", toolCallId } as BaseEvent);
  if (carry.unfinished.length > 0) run.brokeMidCall = true;
  carry.unfinished = [];
  run.emit({
    type: "CUSTOM",
    name: RECONNECTING,
    value: {
      attempt: next.attempt,
      attempts: next.attempts,
      retryInMs: next.waitMs,
    },
  } as BaseEvent);
  carry.reconnecting = true;
  // The error's name and code only: its message can carry an address, its body a request.
  const link = error as { name?: unknown; code?: unknown };
  run.log.warn(
    JSON.stringify({
      type: "model-call-retrying",
      kind,
      attempt: next.attempt,
      attempts: next.attempts,
      waitMs: next.waitMs,
      said: carry.said.length > 0,
      error: typeof link?.name === "string" ? link.name : typeof error,
      ...(typeof link?.code === "string" ? { code: link.code } : {}),
    }),
  );
  await pause(next.waitMs, run.signal);
}

async function answer(state: StateType, config: RunnableConfig) {
  const run = runOf(config);
  // The tools this step is bound with (step-tools.ts).
  const offered = stepTools(run);
  // This step's tries, and what it has put on the person's screen across them (`retry.ts`).
  const tries = new Retries(run.mode);
  // Its tries after an answer that reached its output limit (output-limit.ts).
  const capped = new OutputRecovery();
  const carry: Carry = {
    messageId: randomUUID(),
    textOpen: false,
    said: "",
    unfinished: [],
    reconnecting: false,
  };
  for (;;) {
    // What this try sends: the conversation as it came, in the provider's form (step-history.ts),
    // to the model bound with the step's tools (step-tools.ts).
    const asked = stepMessages(state.messages, run, { carry });
    const cached = cachesPrompt(run.model);
    const model = boundModel(run, offered);
    try {
      const message = await streamStep(model, asked, run, carry);
      // Stopped at its output limit: asked again by itself, larger or carried on (output-limit.ts).
      if (cappedAnswer(message) && carryOnCapped(run, carry, capped, message))
        continue;
      closeHeldText(run, carry);
      if (tries.count > 0)
        run.log.warn(
          JSON.stringify({
            type: "model-call-recovered",
            retries: tries.count,
          }),
        );
      return { messages: [message] };
    } catch (error) {
      if (run.signal?.aborted) throw error;
      /*
       * A passing failure (a dropped connection, a server error, an overload, a passing 429): the
       * step is asked again after a wait, and the person sees "Reconnecting…" meanwhile. Before its
       * answer began, or part way through it: its words so far stay and are carried on (`CONTINUE`),
       * and a call it was still writing is closed and left out, never run (`reconnect`), so the next
       * try writes it whole. Nothing of the broken try has run, so nothing runs twice.
       *
       * THIS ENGINE OWNS THE RETRY OF ITS MODEL CALLS, mid-answer included. OpenBot's model gateway
       * passes a caller that says so (`x-openbot-retries: own`) every answer as it came, and never
       * asks a provider again once a byte of its answer went on (server model-gateway/retry.ts); the
       * server's carry-on runs the whole turn again only for a run that ends saying how many tries it
       * made (`retryCount`, retry-details.ts). SEEN 18 Dec 2026: OpenAI's 5xx part way through an
       * answer that had begun a call. This engine ended the run for the server to carry on,
       * the server left it to this engine's own retries because somebody watched, and the turn stopped.
       * Claude Code re-issues a request that broke before any of it completed "even if some text had
       * already started streaming", up to ten times (code.claude.com/docs/en/errors, "Automatic
       * retries", read 18 Dec 2026); Codex sends a broken turn again up to five times, the half-written
       * items dropped (openai/codex codex-rs/core); Anthropic: "Tool use and thinking blocks cannot be
       * partially recovered" (platform.claude.com/docs/en/build-with-claude/streaming).
       *
       * One that broke after it finished a call never gets here: it ended at that call
       * (`endsAtFinishedCalls`), since the caller may be running it already.
       */
      // A try that finished a call and failed for a reason that doesn't pass: never asked again.
      if ((carry.finished?.length ?? 0) > 0) throw error;
      const passing = run.retries ? passingFailure(error) : undefined;
      const next = passing ? tries.next(passing) : undefined;
      if (passing && next) {
        await reconnect(run, carry, passing.kind, next, error);
        continue;
      }
      // What it retried, and the wait it was asked for, go on the RUN_ERROR (retry-details.ts).
      if (passing)
        noteRetried(error, {
          retryCount: tries.count,
          ...(passing.askedMs !== undefined
            ? { retryAfterMs: passing.askedMs }
            : {}),
        });
      if (passing && tries.count > 0)
        run.log.warn(
          JSON.stringify({
            type: "model-call-retries-used-up",
            kind: passing.kind,
            retries: tries.count,
          }),
        );
      // A proxy in front of Claude that does not take context editing (the kept-thinking edit):
      // asked again without it.
      if (sendsContextEditing(run.model) && refusesContextEditing(error)) {
        stopContextEditing(run.model);
        continue;
      }
      // One that does not take a prompt cache mark: asked as before, unmarked.
      if (cached && refusesPromptCache(error)) {
        stopPromptCache(run.model);
        continue;
      }
      // One that does not take OpenAI's prompt cache key: asked as before, with no key.
      if (run.cacheKey && refusesPromptCacheKey(error)) {
        run.log.warn(JSON.stringify({ type: "prompt-cache-key-refused" }));
        run.cacheKey = undefined;
        continue;
      }
      // One that does not take the thinking binding control: asked as before (thinking-binding.ts).
      if (bindsThinking(run.model) && refusesThinkingBinding(error)) {
        run.log.warn(JSON.stringify({ type: "thinking-binding-refused" }));
        stopThinkingBinding(run.model);
        continue;
      }
      // Claude's thinking refused as bound to a different conversation: the conversation recovers
      // with the control from here on, as Anthropic says to (thinking-binding.ts). Once.
      if (!bindsThinking(run.model) && boundElsewhere(error)) {
        run.log.warn(JSON.stringify({ type: "thinking-bound-elsewhere" }));
        recoverThinking(run.threadId);
        if (needsThinkingBinding(run.model, true, run.threadId)) continue;
      }
      // One that does not take Claude's progress updates: asked as before, with no lines.
      if (run.progressUpdates && refusesProgressUpdates(error)) {
        stopProgressUpdates(run.model);
        run.progressUpdates = false;
        continue;
      }
      const found = tooBig(error);
      if (found === undefined) throw error;
      const { overflow } = found;
      // The limit it named is this model's, for every later run on it too (learned-window.ts).
      learnFrom(run.at, overflow);
      // The answer's budget is what is over: asked again at once with a smaller one, as Claude
      // Code retries "with a reduced max_tokens" (context-overflow.ts).
      const budget = smallerOutputBudget(overflow, outputBudgetOf(run.model));
      if (budget !== undefined) {
        setOutputBudget(run.model, budget);
        // And never sent larger again in this step, should its answer then reach the cap.
        capped.keepCap();
        run.log.warn(JSON.stringify({ type: "output-budget-lowered", budget }));
        continue;
      }
      // Else the conversation is what is over. Room is not made here (context-room.ts): the run
      // ends with the provider's own words, as a stock AG-UI Bot's does, and the room in front of
      // every Bot asks again cleared harder, or says no room can fit it.
      throw new ContextTooLongError(found.words, found.status);
    }
  }
}

export const graph = new StateGraph(State)
  .addNode("answer", answer)
  .addEdge(START, "answer")
  .addEdge("answer", END)
  .compile();

/**
 * The calls this run made and left for the caller, in the order the model made them: every call
 * with no result in the run. AG-UI's `pendingToolCallIds` must be exactly these.
 */
function pendingCalls(added: readonly BaseMessage[]): string[] {
  const answered = new Set(
    added
      .filter((message) => message.getType() === "tool")
      .map((message) => (message as ToolMessage).tool_call_id),
  );
  return added
    .filter((message) => message.getType() === "ai")
    .flatMap((message) => (message as AIMessage).tool_calls ?? [])
    .map((call) => call.id ?? "")
    .filter((id) => id && !answered.has(id));
}

/**
 * Whether the room in front of this Bot edited what it sent, by what it forwarded: a result cleared,
 * a step left out, or a harder try after a refusal in this turn (its level past stage 0; a turn is
 * the person's latest message). The server slims what was cleared out of what it forwards, so the
 * level is what says so after a refusal.
 */
function editedBefore(
  room: RunModel["room"],
  messages: readonly Message[],
): boolean {
  if (!room) return false;
  const { held } = room;
  const turn = messages.findLast(
    (message) => message.role === "user" && message.id !== LEFT_OUT_ID,
  )?.id;
  return (
    held.cleared.length > 0 ||
    (held.leftOut?.length ?? 0) > 0 ||
    (!!held.level && held.level.turn === turn && held.level.stage > 0)
  );
}

/**
 * The Bot a run is for, from its standing role's id, for model routing only: a Claude plan's query
 * is named by it (`claudeThreadId`). Absent, every run of the thread still shares one name.
 */
function botIdOf(messages: readonly Message[]): string | undefined {
  const role = messages.find(
    (message) =>
      typeof message.id === "string" &&
      message.id.startsWith(STANDING_ROLE_PREFIX),
  );
  return role
    ? role.id.slice(STANDING_ROLE_PREFIX.length) || undefined
    : undefined;
}

/** Who serves the model and where it is dialled, for the sentence a failed run ends with. */
function failureContext(env: Env, run: RunModel) {
  const gateway = gatewayUrl(env);
  const via = gateway ? run.route?.via : undefined;
  if (via === "anthropic")
    return { provider: "Anthropic", baseUrl: `${gateway}/anthropic` };
  if (via === "openai")
    // The gateway can stand in front of any OpenAI-compatible provider: named by its model where
    // that says (Gemini, Grok), as for the sign-in proxy.
    return {
      provider: providerName({
        OPENAI_BASE_URL: `${gateway}/v1`,
        BOT_MODEL: run.model,
      }),
      baseUrl: `${gateway}/v1`,
    };
  if (via === "claude-plan")
    return { provider: "Claude", baseUrl: env.CLAUDE_PLAN_HARNESS_URL };
  if (via === "chatgpt-plan")
    return { provider: "ChatGPT", baseUrl: env.CHATGPT_PLAN_HARNESS_URL };
  try {
    return { provider: providerName(env), baseUrl: modelBaseUrl(env) };
  } catch {
    return { provider: "Your model provider" };
  }
}

/** The deployment's own model, for a run the server named none for; "" where none is configured. */
function deploymentModel(env: Env): string {
  try {
    return botSettings(env).model;
  } catch {
    return "";
  }
}

/**
 * Answer one run, emitting its AG-UI events in order. Never throws: a failure is the run's
 * RUN_ERROR, and the error itself goes to the log.
 */
export async function runAgent(
  input: RunAgentInput,
  options: RunOptions,
): Promise<void> {
  const env = options.env ?? process.env;
  const log = options.log ?? console;
  const props = (
    input.forwardedProps && typeof input.forwardedProps === "object"
      ? input.forwardedProps
      : {}
  ) as Record<string, unknown>;
  // The route and its token stay in this run's model: neither is logged or sent anywhere else.
  const chosen = runModel(props);
  const choice: RunModel = {
    ...chosen,
    // The built-in Bot's harness profile: the server's word, else this run's model's (models.ts).
    profile: runHarnessProfile(props, chosen.model || deploymentModel(env)),
    sendOnce: props.openbotSendOnce === true,
    botId: botIdOf(input.messages ?? []),
    route: runRoute(props),
    threadId: input.threadId,
    ...(runContextWindow(props)
      ? { contextWindow: runContextWindow(props) }
      : {}),
    ...(typeof props.openbotOrganization === "string" &&
    props.openbotOrganization
      ? { organization: props.openbotOrganization }
      : {}),
    signal: options.signal,
  };
  const emit = options.emit;
  emit({
    type: "RUN_STARTED",
    threadId: input.threadId,
    runId: input.runId,
  } as BaseEvent);
  // Every call's usage, said on the run's own end however it ends.
  const usage: TokenUsage[] = [];

  try {
    const model = (options.makeModel ?? chatModel)(choice, env);
    const offered = input.tools ?? [];
    // What earlier refusals taught about this model: its window and the answer budget it takes.
    const served = failureContext(env, choice);
    const named = (model as { model?: unknown }).model;
    const at: ModelAt = {
      where: served.baseUrl ?? served.provider,
      model:
        choice.model || (typeof named === "string" ? named : "") || "default",
      // The account a per-minute cap belongs to: the organization behind OpenBot's gateway (whose
      // run token is new every run), else the key this engine calls with.
      credential:
        choice.organization ??
        (env.OPENAI_API_KEY?.trim() || env.ANTHROPIC_API_KEY?.trim()),
    };
    const starting = startingFor(at, choice.contextWindow);
    // An operator's own cap, then never more than the provider said it takes (output-limit.ts).
    const budget = startingBudget(model, env, starting.outputBudget);
    const run: RunContext = {
      outputCapFixed: budget.fixed,
      at,
      // The caller's tools as it offered them (step-tools.ts). Which of them wait is OpenBot's to
      // mark, in each one's own schema.
      tools: [...offered],
      // The caller turned this step's tools off: kept, and turned off as the route says.
      ...(props.openbotToolsOff === true
        ? {
            toolsOff: toolsOffFor(props, {
              via:
                choice.route?.via ??
                (env.CHATGPT_PLAN_HARNESS_URL?.trim()
                  ? "chatgpt-plan"
                  : undefined),
              provider: botSettings(env).provider,
              baseUrl: modelBaseUrl(env),
              model: at.model,
            }),
          }
        : {}),
      model,
      emit,
      signal: options.signal,
      retries: !choice.sendOnce,
      mode: props.openbotUnattended === true ? "unattended" : "attended",
      brokeMidCall: false,
      usage,
      log,
      // The room in front of this Bot edited what it sent (models.ts `runModel`).
      serverEdited: editedBefore(choice.room, input.messages ?? []),
      threadId: input.threadId,
      progressUpdates: showsProgressUpdates(model),
      // Every step and turn of the thread under one key, where the address takes it.
      ...(input.threadId && keysPromptCache(model, choice.route, env)
        ? { cacheKey: promptCacheKey(input.threadId) }
        : {}),
    };
    // Each step's reasoning goes back to the model whose provider wrote it (reasoning.ts).
    const thread = modelMessages(
      input.messages ?? [],
      input.context ?? [],
      model,
    );
    const final = await graph.invoke(
      { messages: thread },
      {
        configurable: { openbot: run },
        signal: options.signal,
      },
    );
    // What the first call came to, for the host's count of the thread (step-history.ts).
    reportFirstCall(run);
    // No MESSAGES_SNAPSHOT: the step's events already built every message it added, in the
    // caller's thread (see the module comment). But for a step asked again after a try that broke
    // while it was writing a call: that call is in the caller's thread, half written, and only a
    // snapshot takes it out again (`reconnect`).
    const all = final.messages as BaseMessage[];
    if (run.brokeMidCall)
      emit({
        type: "MESSAGES_SNAPSHOT",
        messages: [
          ...(input.messages ?? []),
          ...all
            .slice(thread.length)
            .map((message) => asAgui(message, run.model))
            .filter((message): message is Message => !!message),
        ],
      } as BaseEvent);
    const pending = pendingCalls(all.slice(thread.length));
    emit({
      type: "RUN_FINISHED",
      threadId: input.threadId,
      runId: input.runId,
      ...(pending.length
        ? { outcome: { type: "success", pendingToolCallIds: pending } }
        : {}),
      ...runUsage(usage),
    } as BaseEvent);
  } catch (error) {
    if (options.signal?.aborted) return;
    const failure = runFailure(error, failureContext(env, choice));
    const retried = retryMetadataOf(error);
    // The failed call in the one shape the gateway and every engine log (shared/model-call-log.ts).
    if (failure.code)
      log.warn(
        modelCallFailureLine(
          modelCallFailureOf(error, {
            provider: failureContext(env, choice).provider,
            run: input.runId,
          }),
        ),
      );
    // Not a refusal: nobody said anything, and the error is what shows where it broke.
    if (droppedConnection(error) && failure.code === MODEL_REFUSED)
      log.warn("The connection to the model dropped part way", error);
    else if (failure.code)
      log.warn(`The model provider refused the run: ${failure.message}`);
    else log.error("The run failed before it finished", error);
    emit({
      type: "RUN_ERROR",
      message: failure.message,
      ...(failure.code ? { code: failure.code } : {}),
      ...(failure.category || failure.metadata || Object.keys(retried).length
        ? {
            metadata: {
              ...(failure.category ? { errorCategory: failure.category } : {}),
              ...failure.metadata,
              ...retried,
            },
          }
        : {}),
      // What the calls before the failure used, counted the same way.
      ...runUsage(usage),
    } as BaseEvent);
  }
}
