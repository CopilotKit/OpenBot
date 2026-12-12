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
 *  - The one tool answered here is the engine's own `recall_earlier_results` (`context-room.ts`),
 *    which reads back a result this engine cleared for room. A step mixing it with other calls
 *    answers the recall and hands back the rest; nothing else is ever run here. A caller that
 *    offers its own `recall_earlier_results` in `input.tools` answers it, like any of its tools:
 *    the thread it sent may hold results it cleared itself, which only it can read back.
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
 *  - Room in the conversation (`context-room.ts`): old tool results cleared from what each step
 *    sends, harder retries when a provider still says too long, and `recall_earlier_results` to read
 *    a cleared result back. Without it a long task outgrew the model's window and stopped.
 *  - A word now and then on a long job (`progress-reminder.ts`): after five tool steps in a row with
 *    nothing said to the person, the next model call is sent a short reminder to say a line. It is
 *    only in what the model is sent, never in the thread, the events or the snapshot.
 */
import { randomUUID } from "node:crypto";
import {
  aggregateTokenUsage,
  type BaseEvent,
  type Message,
  type RunAgentInput,
  type TokenUsage,
  type Tool,
  tokenUsageFromLangChainMetadata,
} from "@ag-ui/core";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import {
  AIMessage,
  type AIMessageChunk,
  type BaseMessage,
  HumanMessage,
  SystemMessage,
  ToolMessage,
} from "@langchain/core/messages";
import type { RunnableConfig } from "@langchain/core/runnables";
import { ChatGoogle } from "@langchain/google";
import {
  Annotation,
  END,
  messagesStateReducer,
  START,
  StateGraph,
} from "@langchain/langgraph";
import {
  roomAfter,
  smallerOutputBudget,
  UNDER_LIMIT_SHARE,
} from "../../shared/context-overflow.ts";
import { cachedSummary, transcriptOf } from "../../shared/context-summary.ts";
import { clearTriggerFor } from "../../shared/context-window.ts";
import {
  learnFrom,
  type ModelAt,
  startingFor,
} from "../../shared/learned-window.ts";
import {
  CHARS_PER_TOKEN,
  clearsOnServer,
  conversationTokens,
  earlierSaid,
  estimateTokens,
  harderTrigger,
  LAST_STAGE,
  needsEarlierMade,
  nextStage,
  RECALL,
  recall,
  refusesContextEditing,
  roomFor,
  runContextWindow,
  stopContextEditing,
  tooBig,
  withRecall,
} from "./context-room.ts";
import {
  declinedByGateway,
  droppedConnection,
  MessageTooLongError,
  MODEL_REFUSED,
  ModelDeclinedError,
  runFailure,
  WindowTooSmallError,
} from "./errors.ts";
import { forGemini, modelMessages, STANDING_ROLE_PREFIX } from "./history.ts";
import { reasoningOf } from "./reasoning.ts";
import {
  bindsThinking,
  refusesThinkingBinding,
  stopThinkingBinding,
} from "./thinking-binding.ts";
import {
  chatModel,
  type Env,
  gatewayUrl,
  modelBaseUrl,
  providerName,
  type RunModel,
  runModel,
  runRoute,
} from "./models.ts";
import {
  type ReminderForm,
  refusesSystemReminder,
  reminderForm,
  remindersFor,
  stopSystemReminders,
  withReminders,
} from "./progress-reminder.ts";
import {
  ProgressWords,
  progressWords,
  refusesProgressUpdates,
  showsProgressUpdates,
  stopProgressUpdates,
} from "./progress-updates.ts";
import {
  cachedTools,
  cachesPrompt,
  EPHEMERAL,
  refusesPromptCache,
  stopPromptCache,
  withCachedInstructions,
} from "./prompt-cache.ts";
import {
  keysPromptCache,
  promptCacheKey,
  refusesPromptCacheKey,
} from "./prompt-cache-key.ts";
import {
  CONTINUE,
  type FailureKind,
  passingFailure,
  pause,
  RECONNECTED,
  RECONNECTING,
  Retries,
  type RunMode,
} from "./retry.ts";
import {
  signatureOf,
  signatureOfDelta,
  signedSteps,
} from "./thought-signatures.ts";

export type Emit = (event: BaseEvent) => void;

/**
 * What one step has put on the person's screen so far, kept across its tries (`retry.ts`), so a try
 * after a broken answer carries on the same message instead of starting another.
 */
type Carry = {
  /** The step's message: its words, and the parent of its calls. */
  messageId: string;
  /** Whether its TEXT_MESSAGE_START was sent. */
  textOpen: boolean;
  /** The words it has said, across every try. */
  said: string;
  /** Calls a broken try started and never finished, to be closed before the next try. */
  unfinished: string[];
  /** A try is under way after a failure, and says `openbot.reconnected` once it answers. */
  reconnecting: boolean;
};

export type RunContext = {
  tools: readonly Tool[];
  model: BaseChatModel;
  emit: Emit;
  signal?: AbortSignal;
  /**
   * Whether this engine answers `recall_earlier_results` itself: it does when it added the tool,
   * and hands the call back when the caller offered its own.
   */
  answersRecall: boolean;
  /**
   * How hard this run clears what it sends (`STAGES` in context-room.ts). A stage that got a
   * too-long request through is where every later step starts, so it is not refused again first.
   */
  room: {
    stage: number;
    /**
     * Where every stage clears: late on the run's model's window, where the server said it, and
     * lowered by a refusal (`harderTrigger`).
     */
    trigger: number;
    /** The largest request of the turn the provider took, in tokens of conversation. */
    accepted: number;
  };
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
   * How the model is reminded to say a line after a stretch of silent steps (progress-reminder.ts),
   * or undefined where it is not.
   */
  reminder: ReminderForm | undefined;
  /**
   * The thread's key for OpenAI's prompt cache, sent on every call of the run (prompt-cache-key.ts),
   * or undefined where the model's address does not take it or refused it.
   */
  cacheKey?: string | undefined;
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
   */
  brokeMidCall: boolean;
  /**
   * What each of this run's model calls used, as the provider counted it (`usage_metadata`), for the
   * run's own RUN_FINISHED or RUN_ERROR (`runUsage`).
   */
  usage: TokenUsage[];
  log: Pick<Console, "warn" | "error">;
};

/**
 * The stage each thread's turn last had to be cleared to, so a turn carried on in run after run
 * (each step of a long task is a run of its own) starts there instead of being refused as too long
 * first, every step. FOUND ON A 300-STEP TURN: every run began at stage 0, and the provider refused
 * the first request of 293 of them. A new message from the person starts the thread at 0 again.
 * Held for the most recent threads only; a thread forgotten starts at 0, as every run once did.
 */
const stages = new Map<string, RunContext["room"]>();
const MOST_THREADS = 1_000;

/**
 * Where a run starts: the stage its thread's turn last needed, and the trigger that stage lowered
 * (`harderTrigger`), never above the run's own.
 */
function startingRoom(
  input: RunAgentInput,
  trigger: number,
): RunContext["room"] {
  const latest = input.messages?.at(-1);
  if (!input.threadId || !latest || latest.role === "user")
    return { stage: 0, trigger, accepted: 0 };
  const kept = stages.get(input.threadId);
  return kept
    ? { ...kept, trigger: Math.min(kept.trigger, trigger) }
    : { stage: 0, trigger, accepted: 0 };
}

function keepStage(threadId: string, room: RunContext["room"]): void {
  if (!threadId) return;
  stages.delete(threadId);
  if (room.stage > 0 || room.accepted > 0) stages.set(threadId, { ...room });
  if (stages.size > MOST_THREADS) {
    const oldest = stages.keys().next().value;
    if (oldest !== undefined) stages.delete(oldest);
  }
}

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

function runOf(config: RunnableConfig): RunContext {
  return (config.configurable as { openbot: RunContext }).openbot;
}

/** The step's tools as OpenAI-format function tools, which every LangChain chat model binds. */
function boundTools(tools: readonly Tool[]) {
  return tools.map((tool) => ({
    type: "function" as const,
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters ?? { type: "object", properties: {} },
    },
  }));
}

type Slot = {
  index: number;
  id?: string;
  name?: string;
  args: string;
  started: boolean;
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

  // On a run that asked for Claude's progress updates, each one is said as the step's words, where
  // it was written: before the call it introduces.
  const words = run.progressUpdates ? new ProgressWords() : undefined;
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
      .filter((slot) => slot.started && slot.id)
      .map((slot) => slot.id as string);
    // OpenBot's model gateway saying the model declined: a refusal, never a failure to ask again.
    throw declinedByGateway(error) ?? error;
  }
  answering();
  if (whole) counted(run, whole);
  if (carry.textOpen)
    run.emit({ type: "TEXT_MESSAGE_END", messageId } as BaseEvent);
  if (!whole) return new AIMessage({ id: messageId, content: before });
  return answered(whole);

  /** One chunk of the answer, said as it arrives. */
  function take(chunk: AIMessageChunk): void {
    const delta = words ? words.add(chunk.content) : chunk.text;
    if (delta) {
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
    for (const piece of callPieces(chunk)) {
      const slot = slotFor(piece);
      if (piece.id && !slot.id) slot.id = piece.id;
      if (piece.name && !slot.name) slot.name = piece.name;
      if (slot.started) {
        if (piece.args)
          run.emit({
            type: "TOOL_CALL_ARGS",
            toolCallId: slot.id,
            delta: piece.args,
          } as BaseEvent);
        slot.args += piece.args ?? "";
        continue;
      }
      slot.args += piece.args ?? "";
      if (slot.id && slot.name?.trim()) start(slot);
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
      if (!slot.started) start(slot);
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

    // The provider's own content is kept for the rest of this run (Anthropic's thinking and tool_use
    // blocks, progress updates among them, signed and unchanged; the Responses API's reasoning
    // items), so a tool step continues the way it began. All but a nameless call's own block, which
    // the provider would refuse on the next step of this run.
    const step = new AIMessage({
      id: messageId,
      content: carriedOn(
        before,
        withoutNamelessBlocks(whole.content, nameless),
      ) as never,
      tool_calls: calls,
      additional_kwargs: whole.additional_kwargs,
      response_metadata: whole.response_metadata,
      ...(whole.usage_metadata ? { usage_metadata: whole.usage_metadata } : {}),
    });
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

/** The model a chat model was built for, by its provider's name, where it has one. */
function modelName(model: BaseChatModel): string | undefined {
  const named =
    (model as { model?: unknown }).model ??
    (model as { modelName?: unknown }).modelName;
  return typeof named === "string" && named ? named : undefined;
}

/**
 * One model call's usage, kept for the run's end: the provider's own counts as LangChain gives them
 * (`usage_metadata`, which counts cache reads and writes inside the input, as AG-UI does), with the
 * provider and the model the answer named. A call whose provider said nothing adds nothing.
 */
function counted(run: RunContext, whole: AIMessageChunk): void {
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

/**
 * A run's `usage` for its RUN_FINISHED or RUN_ERROR, as AG-UI 1.0 defines it: one entry per provider
 * and model, summed over the run's calls (https://docs.ag-ui.com/spec/draft/events/lifecycle). None
 * where no call reported any, never zeros.
 */
function runUsage(usage: readonly TokenUsage[]): { usage?: TokenUsage[] } {
  return usage.length > 0 ? { usage: aggregateTokenUsage([...usage]) } : {};
}

/** Blocks a provider puts first in an answer, which a carried-on step's earlier words go after. */
const LEADING = new Set(["thinking", "redacted_thinking", "reasoning"]);

/**
 * A step's content, carried on from a try that broke after saying `before` (`retry.ts`): the words
 * said first, then what the try that answered said. Thinking stays first, where Anthropic asks for
 * it, and nothing else of the answer moves.
 */
function carriedOn(
  before: string,
  content: AIMessageChunk["content"],
): AIMessageChunk["content"] {
  if (!before) return content;
  if (typeof content === "string") return `${before}${content}`;
  const at = content.findIndex(
    (block) => !LEADING.has(String((block as { type?: unknown }).type)),
  );
  const split = at < 0 ? content.length : at;
  return [
    ...content.slice(0, split),
    { type: "text", text: before },
    ...content.slice(split),
  ] as AIMessageChunk["content"];
}

/** A step's content without the `tool_use` blocks of calls left out for having no name. */
function withoutNamelessBlocks(
  content: AIMessageChunk["content"],
  nameless: ReadonlySet<string>,
): AIMessageChunk["content"] {
  if (!Array.isArray(content)) return content;
  const kept = content.filter((block) => {
    const part = block as { type?: unknown; id?: unknown; name?: unknown };
    if (part.type !== "tool_use") return true;
    if (typeof part.id === "string" && nameless.has(part.id)) return false;
    return typeof part.name === "string" && part.name.trim().length > 0;
  });
  return kept.length === content.length ? content : kept;
}

/** Whether a step said a line to the person: its words, Claude's progress updates included. */
function saidLine(message: AIMessage, progressUpdates: boolean): boolean {
  const words = progressUpdates ? progressWords(message.content) : message.text;
  return words.trim() !== "";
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
  const offered = boundTools(run.tools);
  const toolChars = JSON.stringify(offered).length;
  // Read from the run's own thread, before anything is cleared for room: where a silent stretch
  // ends, the model is reminded to say a line, and where its plan has gone stale, to tick it
  // (progress-reminder.ts).
  const places = run.reminder
    ? remindersFor(state.messages, (message) =>
        saidLine(message, run.progressUpdates),
      )
    : new Map<number, string>();
  // This step's tries, and what it has put on the person's screen across them (`retry.ts`).
  const tries = new Retries(run.mode);
  const carry: Carry = {
    messageId: randomUUID(),
    textOpen: false,
    said: "",
    unfinished: [],
    reconnecting: false,
  };
  /*
   * On a model whose window a refusal named, a request that its stage's clearing leaves past that
   * window goes straight to a harder stage, summarized if need be, as Claude Code compacts at a
   * window it knows, rather than refused first. FOUND IN THE END-TO-END RUN: each run of a long
   * turn on a 62,000-token model was refused once before it was made to fit.
   */
  const knownWindow = startingFor(run.at, undefined).window;
  if (
    knownWindow !== undefined &&
    run.room.stage < LAST_STAGE &&
    !(run.room.stage === 0 && clearsOnServer(run.model)) &&
    conversationTokens(
      roomFor(state.messages, {
        stage: run.room.stage,
        clearsOnServer: false,
        extraChars: toolChars,
        trigger: run.room.trigger,
      }),
      toolChars,
    ) > knownWindow
  )
    run.room.stage = nextStage(
      state.messages,
      run.room.stage,
      run.room.trigger,
      toolChars,
      knownWindow,
    );
  for (;;) {
    // A hard stage gives up what was said before the person's latest message for its summary, made
    // by the run's own model once and then the same words on every later step (context-summary.ts).
    const summary = needsEarlierMade(state.messages, {
      stage: run.room.stage,
      trigger: run.room.trigger,
      extraChars: toolChars,
    })
      ? await summaryFor(state.messages, run)
      : undefined;
    // Only what this call sends is cleared: the run's own thread stays whole, for recall and for
    // the snapshot it hands back.
    const room = roomFor(state.messages, {
      stage: run.room.stage,
      clearsOnServer: clearsOnServer(run.model),
      extraChars: toolChars,
      trigger: run.room.trigger,
      ...(summary ? { summary } : {}),
    });
    const sent = run.reminder
      ? withReminders(room, places, run.reminder)
      : room;
    // On Claude, the tools, the instructions and the conversation so far are marked for Anthropic's
    // prompt cache, so each step reads back what the step before it wrote (prompt-cache.ts).
    const cached = cachesPrompt(run.model);
    const messages =
      run.model instanceof ChatGoogle
        ? signedSteps(forGemini(sent), run.model.model)
        : cached
          ? withCachedInstructions(sent)
          : sent;
    const model = cachesPrompt(run.model)
      ? offered.length
        ? run.model.bindTools(cachedTools(run.tools), {
            cache_control: EPHEMERAL,
          })
        : run.model.withConfig({ cache_control: EPHEMERAL })
      : offered.length && run.model.bindTools
        ? run.model.bindTools(offered)
        : run.model;
    // A try after an answer that broke part way carries on from its words (`CONTINUE`).
    const asked = carry.said.trim()
      ? [
          ...messages,
          new AIMessage({ content: carry.said }),
          new HumanMessage({ content: CONTINUE }),
        ]
      : messages;
    try {
      const message = await streamStep(model, asked, run, carry);
      // The provider took this request: its window is at least this big. Not on Anthropic's own
      // clearing, whose request goes whole and is cleared on Anthropic's side.
      if (!(run.room.stage === 0 && clearsOnServer(run.model)))
        run.room.accepted = Math.max(
          run.room.accepted,
          conversationTokens(room, toolChars),
        );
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
      // A passing failure (a dropped connection, a server error, an overload, a passing 429): the
      // step is asked again after a wait, and the person sees "Reconnecting…" meanwhile.
      /*
       * Not a try that broke while it was writing a call. Claude Code doesn't re-run a request once a
       * tool call has started; it keeps what was completed and continues the turn
       * (code.claude.com/docs/en/errors, "Automatic retries"), and so does the built-in Bot
       * (server `model-retry.ts`). The run ends here and the server carries it on from where it was,
       * once, with the call left out (`run-carry-on.ts`). Asked again here instead, a call that broke
       * the same way every time took ten tries and two and a half minutes before that carry-on: found
       * in the live provider-errors journey, 2026-12-10.
       */
      const writingCall = carry.unfinished.length > 0;
      const passing =
        run.retries && !writingCall ? passingFailure(error) : undefined;
      const next = passing ? tries.next(passing) : undefined;
      if (passing && next) {
        await reconnect(run, carry, passing.kind, next, error);
        continue;
      }
      if (passing && tries.count > 0)
        run.log.warn(
          JSON.stringify({
            type: "model-call-retries-used-up",
            kind: passing.kind,
            retries: tries.count,
          }),
        );
      // A proxy in front of Claude that does not take context editing: clear here instead.
      if (clearsOnServer(run.model) && refusesContextEditing(error)) {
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
      // One that does not take Claude's progress updates: asked as before, with no lines.
      if (run.progressUpdates && refusesProgressUpdates(error)) {
        stopProgressUpdates(run.model);
        run.progressUpdates = false;
        continue;
      }
      // One that does not take a system message mid-thread: reminded in the person's turn instead.
      if (
        run.reminder === "system" &&
        places.size > 0 &&
        refusesSystemReminder(error)
      ) {
        stopSystemReminders(run.model);
        run.reminder = "turn";
        continue;
      }
      const found = tooBig(error);
      if (found === undefined) throw error;
      const { words, overflow } = found;
      // The limit it named is this model's, for every later run on it too (learned-window.ts).
      learnFrom(run.at, overflow);
      // The answer's budget is what is over: asked again at once with a smaller one, as Claude
      // Code retries "with a reduced max_tokens" (context-overflow.ts).
      const budget = smallerOutputBudget(overflow, outputBudgetOf(run.model));
      if (budget !== undefined) {
        setOutputBudget(run.model, budget);
        run.log.warn(JSON.stringify({ type: "output-budget-lowered", budget }));
        continue;
      }
      // What every request carries, as the provider counted it against our count: past the limit,
      // no room made can fit it, and the run says so now instead of clearing harder three times.
      const sentCount = conversationTokens(room, toolChars);
      // Our count of the whole request, to read the provider's against; not where Anthropic
      // cleared the request on its side before it counted.
      const clearedThere = run.room.stage === 0 && clearsOnServer(run.model);
      const after = roomAfter(
        overflow,
        sentCount,
        toolChars / CHARS_PER_TOKEN,
        clearedThere ? undefined : estimateTokens(room, toolChars),
      );
      if (after && !after.fits) {
        run.log.warn(
          JSON.stringify({
            type: "context-cannot-fit",
            limit: after.window,
            fixed: after.fixed,
            perMinute: overflow.perMinute === true,
          }),
        );
        throw new WindowTooSmallError(words);
      }
      // Everything earlier is already cleared and summarized: what is too long is the latest message.
      if (run.room.stage >= LAST_STAGE) throw new MessageTooLongError(words);
      // Past the largest request taken (or a quarter of this one), held from here on
      // (context-room.ts); with the provider's numbers, under the room they leave, but never below
      // a request this turn has already had taken.
      const harder = harderTrigger(
        run.room.trigger,
        sentCount,
        run.room.accepted,
      );
      run.room.trigger =
        after?.conversation !== undefined
          ? Math.min(
              run.room.trigger,
              Math.max(
                Math.floor(after.conversation),
                run.room.accepted > 0 ? harder : 0,
              ),
            )
          : harder;
      // Straight to summarizing where clearing old tool results can't make it fit.
      run.room.stage = nextStage(
        state.messages,
        run.room.stage,
        run.room.trigger,
        toolChars,
        after?.conversation !== undefined
          ? after.conversation / UNDER_LIMIT_SHARE
          : undefined,
      );
      run.log.warn(
        JSON.stringify({
          type: "context-cleared-harder",
          stage: run.room.stage,
          trigger: run.room.trigger,
          ...(after ? { limit: after.window } : {}),
        }),
      );
    }
  }
}

/** The answer budget the model is asked with, where one is set. */
function outputBudgetOf(model: BaseChatModel): number | undefined {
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
function setOutputBudget(model: BaseChatModel, budget: number): void {
  if (model instanceof ChatGoogle) {
    const fields = model as unknown as { params?: Record<string, unknown> };
    if (fields.params) fields.params.maxOutputTokens = budget;
    return;
  }
  (model as { maxTokens?: number }).maxTokens = budget;
}

/**
 * The summary of what was said before the person's latest message, made by the run's own model, or
 * undefined where it couldn't be made: the stage then cuts each earlier message to its start, as
 * before. Its usage is the run's, like any of its calls.
 */
async function summaryFor(
  messages: readonly BaseMessage[],
  run: RunContext,
): Promise<string | undefined> {
  const transcript = transcriptOf(earlierSaid(messages));
  if (!transcript.trim()) return undefined;
  try {
    return await cachedSummary(
      transcript,
      async (instructions, text) => {
        // Streamed, as every step is: the way every provider and OpenBot's gateway answer this engine.
        let reply: AIMessageChunk | undefined;
        for await (const chunk of await run.model.stream(
          [
            new SystemMessage({ content: instructions }),
            new HumanMessage({ content: text }),
          ],
          { signal: run.signal },
        ))
          reply = reply ? reply.concat(chunk) : chunk;
        if (!reply) return "";
        counted(run, reply);
        const content = reply.content as unknown;
        return typeof content === "string"
          ? content
          : Array.isArray(content)
            ? content
                .map((part) =>
                  part && typeof part === "object" && "text" in part
                    ? String((part as { text?: unknown }).text ?? "")
                    : "",
                )
                .join("")
            : "";
      },
      // The summarizer is sent its instructions and the earlier part alone: the model's window is
      // its room, where a refusal or the server said it.
      startingFor(run.at, undefined).window ??
        Math.max(run.room.trigger, 25_000),
    );
  } catch (error) {
    if (run.signal?.aborted) throw error;
    const link = error as { name?: unknown };
    run.log.warn(
      JSON.stringify({
        type: "context-summary-failed",
        error: typeof link?.name === "string" ? link.name : typeof error,
      }),
    );
    return undefined;
  }
}

/** The calls of the step the run just took, or none. */
function lastCalls(state: StateType) {
  const last = [...state.messages]
    .reverse()
    .find((message) => message.getType() === "ai") as AIMessage | undefined;
  return last?.tool_calls ?? [];
}

/**
 * Where a step goes next: its recalls answered here, or the end of the run.
 *
 * Every other call, whatever its name, is the caller's: a tool OpenBot runs, a component the
 * browser draws, the computer, or a name nobody holds, which OpenBot refuses in words. The run ends
 * with those calls unanswered, and the next run brings their results. A recall is the caller's too
 * when the caller offered the tool itself.
 */
function nextStep(
  state: StateType,
  config: RunnableConfig,
): "tools" | typeof END {
  if (!runOf(config).answersRecall) return END;
  const calls = lastCalls(state);
  return calls.some((call) => call.name === RECALL) ? "tools" : END;
}

/** After the recalls: the next step, or the end of the run if the caller still owns a call. */
function afterRecall(state: StateType): "answer" | typeof END {
  return lastCalls(state).some((call) => call.name !== RECALL) ? END : "answer";
}

/** A recall, read from the whole thread this run holds rather than from what the model was sent. */
async function recalled(
  call: { id?: string; name: string; args: unknown },
  thread: readonly BaseMessage[],
): Promise<ToolMessage> {
  const args =
    call.args && typeof call.args === "object"
      ? (call.args as Record<string, unknown>)
      : {};
  return new ToolMessage({
    id: randomUUID(),
    content: recall(thread, args),
    tool_call_id: call.id ?? "",
    name: call.name,
    status: "success",
  });
}

/** Answer the step's recalls, and only those: every other call is the caller's to answer. */
async function tools(state: StateType, config: RunnableConfig) {
  const run = runOf(config);
  const results = await Promise.all(
    lastCalls(state)
      .filter((call) => call.name === RECALL)
      .map((call) => recalled(call, state.messages)),
  );
  for (const result of results) {
    run.emit({
      type: "TOOL_CALL_RESULT",
      messageId: result.id,
      toolCallId: result.tool_call_id,
      content:
        typeof result.content === "string"
          ? result.content
          : JSON.stringify(result.content),
      role: "tool",
    } as BaseEvent);
  }
  return { messages: results };
}

export const graph = new StateGraph(State)
  .addNode("answer", answer)
  .addNode("tools", tools)
  .addEdge(START, "answer")
  .addConditionalEdges("answer", nextStep, ["tools", END])
  .addConditionalEdges("tools", afterRecall, ["answer", END])
  .compile();

/**
 * A message the graph added, as AG-UI carries it, for the snapshot a run ends with after a try that
 * broke mid-call (`brokeMidCall`): its words as they streamed, Claude's progress updates included
 * where the run asked for them, so the snapshot keeps the lines the person saw.
 */
function asAgui(
  message: BaseMessage,
  progressUpdates: boolean,
  model: BaseChatModel,
): Message | undefined {
  const type = message.getType();
  if (type === "ai") {
    const ai = message as AIMessage;
    const calls = ai.tool_calls ?? [];
    // A snapshot restates a message whole: its reasoning with it, or the caller loses it (AG-UI).
    const reasoning = reasoningOf(ai, model);
    return {
      id: ai.id ?? randomUUID(),
      role: "assistant",
      ...(reasoning ? { encryptedValue: reasoning } : {}),
      content: progressUpdates ? progressWords(ai.content) : ai.text,
      ...(calls.length
        ? {
            toolCalls: calls.map((call) => {
              const sealed = signatureOf(call);
              return {
                id: call.id ?? "",
                type: "function" as const,
                function: {
                  name: call.name,
                  arguments: JSON.stringify(call.args ?? {}),
                },
                ...(sealed ? { encryptedValue: sealed } : {}),
              };
            }),
          }
        : {}),
    } as Message;
  }
  if (type === "tool") {
    const tool = message as ToolMessage;
    return {
      id: tool.id ?? randomUUID(),
      role: "tool",
      toolCallId: tool.tool_call_id,
      content:
        typeof tool.content === "string"
          ? tool.content
          : JSON.stringify(tool.content),
    } as Message;
  }
  return undefined;
}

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
  const choice: RunModel = {
    ...runModel(props),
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
    const asked = outputBudgetOf(model);
    if (
      starting.outputBudget !== undefined &&
      (asked === undefined || starting.outputBudget < asked)
    )
      setOutputBudget(model, starting.outputBudget);
    const run: RunContext = {
      at,
      // A Bot with tools can read back a result cleared to make room (context-room.ts).
      tools: withRecall(offered),
      model,
      emit,
      signal: options.signal,
      retries: !choice.sendOnce,
      mode: props.openbotUnattended === true ? "unattended" : "attended",
      brokeMidCall: false,
      usage,
      log,
      answersRecall: !offered.some((tool) => tool.name === RECALL),
      room: startingRoom(input, clearTriggerFor(starting.window)),
      progressUpdates: showsProgressUpdates(model),
      reminder: reminderForm(model),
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
        // A run is one step and any recalls answered here, however many the task needs: no count
        // ends it. LangGraph's default of 25 graph steps would end a run that recalls a dozen
        // times as a failure, so the bound is lifted and the caller's stop ends a run instead.
        recursionLimit: Number.POSITIVE_INFINITY,
        signal: options.signal,
      },
    );
    keepStage(input.threadId, run.room);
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
            .map((message) => asAgui(message, run.progressUpdates, run.model))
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
      ...(failure.category || failure.metadata
        ? {
            metadata: {
              ...(failure.category ? { errorCategory: failure.category } : {}),
              ...failure.metadata,
            },
          }
        : {}),
      // What the calls before the failure used, counted the same way.
      ...runUsage(usage),
    } as BaseEvent);
  }
}
