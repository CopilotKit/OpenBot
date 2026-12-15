/**
 * The conversation each step of a run sends the model, and what a step keeps of its answer.
 *
 * The thread is read once per run from what the caller sent (`modelMessages`, history.ts). Each step
 * then sends it rebuilt for the model it goes to:
 *  - Room (context-room.ts): old tool results cleared from what the step sends, harder stages
 *    (cut, then summarized) after a provider says too long, and the stage a thread's turn last needed
 *    kept between its runs (`startingRoom`, `keepStage`). Only what is sent is cleared; the run's own
 *    thread stays whole, for recall and for the snapshot it hands back.
 *  - The progress reminder after a silent stretch (progress-reminder.ts).
 *  - Each provider's own form: Gemini's thought signatures (thought-signatures.ts), Claude's prompt
 *    cache marks on the instructions (prompt-cache.ts).
 *  - A try after an answer that broke part way carries on from its words (`CONTINUE`, retry.ts).
 *
 * What a step keeps (`keptStep`): the provider's own content, for the rest of this run, so a tool
 * step continues the way it began (Anthropic's signed thinking, the Responses API's reasoning items).
 * The run hands its messages back as AG-UI carries them (`asAgui`).
 *
 * run.ts runs the steps; step-tools.ts says which tools each is bound with.
 */
import { randomUUID } from "node:crypto";
import type { BaseEvent, Message, RunAgentInput } from "@ag-ui/core";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import {
  AIMessage,
  type AIMessageChunk,
  type BaseMessage,
  HumanMessage,
  SystemMessage,
  type ToolMessage,
} from "@langchain/core/messages";
import { ChatGoogle } from "@langchain/google";
import {
  type Overflow,
  roomAfter,
  UNDER_LIMIT_SHARE,
} from "../../shared/context-overflow.ts";
import { refusedFrom } from "../../shared/context-room.ts";
import {
  cachedSummary,
  MOST_FAILED_SUMMARIES,
  transcriptOf,
} from "../../shared/context-summary.ts";
import { startingFor } from "../../shared/learned-window.ts";
import { charsPerTokenOf } from "../../shared/model-call-policy.ts";
import {
  clearsOnServer,
  conversationTokens,
  earlierSaid,
  estimateTokens,
  harderTrigger,
  keepLatestStep,
  keepLevel,
  LAST_STAGE,
  needsEarlierMade,
  nextStage,
  RECALL,
  roomFor,
  roomReport,
  runReport,
  startingLevel,
} from "./context-room.ts";
import { MessageTooLongError, WindowTooSmallError } from "./errors.ts";
import { forGemini } from "./history.ts";
import { remindersFor, withReminders } from "./progress-reminder.ts";
import { progressWords } from "./progress-updates.ts";
import { cachesPrompt, withCachedInstructions } from "./prompt-cache.ts";
import { reasoningOf } from "./reasoning.ts";
import { CONTINUE } from "./retry.ts";
import {
  REASONING_NOT_CARRIED_EVENT,
  withWholePairs,
} from "./server-tool-pairs.ts";
import { type Carry, counted, type RunContext } from "./run-context.ts";
import { bindThinking, needsThinkingBinding } from "./thinking-binding.ts";
import { signatureOf, signedSteps } from "./thought-signatures.ts";

/** Where each run's room started, by the room it holds, for what the run hands back. */
const started = new WeakMap<RunContext["room"], RunContext["room"]>();

/**
 * Where a run starts: the stage its thread's turn last needed, and the trigger that stage lowered
 * (`harderTrigger`), never above the run's own. Kept by the server with the thread and forwarded
 * (`forwardedProps.openbotContextRoom`), else in this process (`startingLevel`, context-room.ts).
 */
export function startingRoom(
  input: RunAgentInput,
  trigger: number,
): RunContext["room"] {
  const room = startingLevel(input, trigger);
  started.set(room, { ...room });
  return room;
}

/**
 * The room a run hands back for its thread: the level the turn ended at, where it moved, and what
 * its first model call came to, as the CUSTOM `openbot.context_room` event the server keeps; kept in
 * this process too where no server keeps it.
 */
export function keepStage(input: RunAgentInput, run: RunContext): void {
  keepLevel(input, run.room);
  const report = runReport(
    started.get(run.room) ?? run.room,
    run.room,
    run.firstCallTokens,
  );
  if (report) run.emit(roomReport(report) as BaseEvent);
}

/** Whether a step said a line to the person: its words, Claude's progress updates included. */
function saidLine(message: AIMessage, progressUpdates: boolean): boolean {
  const words = progressUpdates ? progressWords(message.content) : message.text;
  return words.trim() !== "";
}

/**
 * Read from the run's own thread, before anything is cleared for room: where a silent stretch ends,
 * the model is reminded to say a line, and where its plan has gone stale, to tick it
 * (progress-reminder.ts).
 */
export function reminderPlaces(
  messages: readonly BaseMessage[],
  run: RunContext,
): Map<number, string> {
  return run.reminder
    ? remindersFor(messages as BaseMessage[], (message) =>
        saidLine(message, run.progressUpdates),
      )
    : new Map<number, string>();
}

/*
 * On a model whose window a refusal named, a request that its stage's clearing leaves past that
 * window goes straight to a harder stage, summarized if need be, as Claude Code compacts at a
 * window it knows, rather than refused first. FOUND IN THE END-TO-END RUN: each run of a long
 * turn on a 62,000-token model was refused once before it was made to fit.
 */
export function fitKnownWindow(
  messages: BaseMessage[],
  run: RunContext,
  toolChars: number,
): void {
  const knownWindow = startingFor(run.at, undefined).window;
  if (
    knownWindow !== undefined &&
    run.room.stage < LAST_STAGE &&
    !(run.room.stage === 0 && clearsOnServer(run.model)) &&
    conversationTokens(
      roomFor(messages, {
        stage: run.room.stage,
        clearsOnServer: false,
        serverMadeRoom: run.serverMadeRoom,
        extraChars: toolChars,
        trigger: run.room.trigger,
        ...(run.roomRule ? { base: run.roomRule } : {}),
      }),
      toolChars,
      run.roomRule,
    ) > knownWindow
  )
    run.room.stage = nextStage(
      messages,
      run.room.stage,
      run.room.trigger,
      toolChars,
      run.roomRule,
      knownWindow,
    );
}

/**
 * What one try of a step sends: `room`, the conversation as cleared for room (what the provider's
 * count of a refused request is read against), and `messages`, the whole request as the model is
 * sent it.
 */
export async function stepMessages(
  messages: BaseMessage[],
  run: RunContext,
  step: { places: Map<number, string>; toolChars: number; carry: Carry },
): Promise<{ room: BaseMessage[]; messages: BaseMessage[] }> {
  const { places, toolChars, carry } = step;
  // A hard stage gives up what was said before the person's latest message for its summary, made
  // by the run's own model once and then the same words on every later step (context-summary.ts).
  const summary = needsEarlierMade(messages, {
    stage: run.room.stage,
    trigger: run.room.trigger,
    extraChars: toolChars,
    ...(run.roomRule ? { base: run.roomRule } : {}),
  })
    ? await summaryFor(messages, run)
    : undefined;
  // Only what this call sends is cleared: the run's own thread stays whole, for recall and for
  // the snapshot it hands back.
  // Anthropic's clearing never clears this step's own results (context-room.ts).
  keepLatestStep(run.model, messages);
  const room = roomFor(messages, {
    stage: run.room.stage,
    clearsOnServer: clearsOnServer(run.model),
    serverMadeRoom: run.serverMadeRoom,
    recall: run.tools.some((tool) => tool.name === RECALL),
    extraChars: toolChars,
    trigger: run.room.trigger,
    ...(summary ? { summary } : {}),
    ...(run.roomRule ? { base: run.roomRule } : {}),
  });
  const sent = run.reminder ? withReminders(room, places, run.reminder) : room;
  // On Claude, the tools, the instructions and the conversation so far are marked for Anthropic's
  // prompt cache, so each step reads back what the step before it wrote (prompt-cache.ts).
  const shaped =
    run.model instanceof ChatGoogle
      ? signedSteps(forGemini(sent), run.model.model)
      : cachesPrompt(run.model)
        ? withCachedInstructions(sent)
        : sent;
  // A try after an answer that broke part way carries on from its words (`CONTINUE`), and one after
  // an answer that reached its output limit with the carry-on note (`carry.note`, output-limit.ts).
  const carried = carry.said.trim()
    ? [
        ...shaped,
        new AIMessage({ content: carry.said }),
        new HumanMessage({ content: carry.note ?? CONTINUE }),
      ]
    : carry.note
      ? [...shaped, new HumanMessage({ content: carry.note })]
      : shaped;
  // Last: a provider-run tool's call and its result go together or not at all (server-tool-pairs.ts).
  const { messages: asked, dropped } = withWholePairs(carried, run.model);
  if (dropped.length > 0) {
    run.log.warn(
      JSON.stringify({
        type: "server-tool-pair-dropped",
        count: dropped.length,
      }),
    );
    run.emit({
      type: "CUSTOM",
      name: REASONING_NOT_CARRIED_EVENT,
      value: { reason: "server_tool_pair" },
    } as BaseEvent);
  }
  // Claude's thinking binding control only where what is sent was edited: a harder stage cut or
  // summarized earlier messages, the room cleared a result or left a step out here, or the server's
  // room did before it reached here. Otherwise the request is append-only and goes with none
  // (thinking-binding.ts). FOUND WITH CLAUDE CODE'S RULE ON EVERY CLAUDE ROUTE: with no Anthropic
  // clearing taken, "cleared here" was read as every request, and each went with the control.
  const edited =
    run.room.stage > 0 ||
    run.serverEdited === true ||
    room.length !== messages.length ||
    room.some((message, at) => message !== messages[at]);
  bindThinking(
    run.model,
    needsThinkingBinding(run.model, edited, run.threadId),
  );
  return { room, messages: asked };
}

/**
 * The provider took this request: its window is at least this big. Not on Anthropic's own
 * clearing, whose request goes whole and is cleared on Anthropic's side.
 */
export function tookRequest(
  run: RunContext,
  room: BaseMessage[],
  toolChars: number,
): void {
  if (!(run.room.stage === 0 && clearsOnServer(run.model)))
    run.room.accepted = Math.max(
      run.room.accepted,
      conversationTokens(room, toolChars, run.roomRule),
    );
}

/**
 * After a provider said a request was too long and a smaller answer budget can't help: the run says
 * so now where no room made can fit it (`WindowTooSmallError`) or where everything earlier is already
 * cleared and summarized (`MessageTooLongError`); otherwise it clears harder from here on.
 */
export function clearHarder(
  messages: BaseMessage[],
  run: RunContext,
  room: BaseMessage[],
  toolChars: number,
  found: { words: string; overflow: Overflow },
): void {
  const { words, overflow } = found;
  // What every request carries, as the provider counted it against our count: past the limit,
  // no room made can fit it, and the run says so now instead of clearing harder three times.
  // Counted at the rate of the rule the room clears by, so the trigger lowered below is in the unit
  // the clearing measures in. FOUND WHEN GPT TOOK CODEX'S RULE ON EVERY HOST: counted at the table's
  // 3.0 and cleared by Codex's rule at 4, the harder tries cleared nothing and the run ended too long.
  const sentCount = conversationTokens(room, toolChars, run.roomRule);
  // Our count of the whole request, to read the provider's against; not where Anthropic
  // cleared the request on its side before it counted.
  const clearedThere = run.room.stage === 0 && clearsOnServer(run.model);
  const after = roomAfter(
    overflow,
    sentCount,
    toolChars / charsPerTokenOf(run.roomRule),
    clearedThere ? undefined : estimateTokens(room, toolChars, run.roomRule),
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
  // a request this turn has already had taken. On a compact route, from the clear rule's trigger,
  // not the compaction point (`refusedFrom`): the same harder tries every route had.
  const from = refusedFrom(run.roomRule, run.room.trigger);
  const harder = harderTrigger(from, sentCount, run.room.accepted);
  run.room.trigger =
    after?.conversation !== undefined
      ? Math.min(
          from,
          Math.max(
            Math.floor(after.conversation),
            run.room.accepted > 0 ? harder : 0,
          ),
        )
      : harder;
  // Straight to summarizing where clearing old tool results can't make it fit.
  run.room.stage = nextStage(
    messages,
    run.room.stage,
    run.room.trigger,
    toolChars,
    run.roomRule,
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
  // Handed back at once, so the server keeps it for the turn even if the run then fails.
  run.emit(roomReport({ level: { ...run.room } }) as BaseEvent);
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
      async (instructions, text, signal) => {
        // Streamed, as every step is: the way every provider and OpenBot's gateway answer this engine.
        // One try within the attempt's bound (`signal`): the model asks nothing again (maxRetries 0),
        // and the gateway passes its answer through (`x-openbot-retries: own`).
        let reply: AIMessageChunk | undefined;
        for await (const chunk of await run.model.stream(
          [
            new SystemMessage({ content: instructions }),
            new HumanMessage({ content: text }),
          ],
          { signal },
        ))
          reply = reply ? reply.concat(chunk) : chunk;
        if (!reply) return "";
        counted(run, reply, false);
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
      {
        ...(run.threadId ? { conversation: run.threadId } : {}),
        ...(run.signal ? { signal: run.signal } : {}),
        onStopped: () =>
          run.log.warn(
            JSON.stringify({
              type: "context-summary-stopped",
              failures: MOST_FAILED_SUMMARIES,
            }),
          ),
      },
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

/**
 * The step as the run's thread keeps it, once its answer is whole. The provider's own content is
 * kept for the rest of this run (Anthropic's thinking and tool_use blocks, progress updates among
 * them, signed and unchanged; the Responses API's reasoning items), so a tool step continues the way
 * it began. All but a nameless call's own block, which the provider would refuse on the next step
 * of this run.
 */
export function keptStep(
  whole: AIMessageChunk,
  step: {
    messageId: string;
    /** What earlier tries of the step said (`retry.ts`). */
    before: string;
    calls: NonNullable<AIMessage["tool_calls"]>;
    nameless: ReadonlySet<string>;
  },
): AIMessage {
  return new AIMessage({
    id: step.messageId,
    content: carriedOn(
      step.before,
      withoutNamelessBlocks(whole.content, step.nameless),
    ) as never,
    tool_calls: step.calls,
    additional_kwargs: whole.additional_kwargs,
    response_metadata: whole.response_metadata,
    ...(whole.usage_metadata ? { usage_metadata: whole.usage_metadata } : {}),
  });
}

/**
 * A message the graph added, as AG-UI carries it, for the snapshot a run ends with after a try that
 * broke mid-call (`brokeMidCall`): its words as they streamed, Claude's progress updates included
 * where the run asked for them, so the snapshot keeps the lines the person saw.
 */
export function asAgui(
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
