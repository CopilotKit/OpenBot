/**
 * The conversation each step of a run sends the model, and what a step keeps of its answer.
 *
 * The thread is read once per run from what the caller sent (`modelMessages`, history.ts). Each step
 * then sends it rebuilt for the model it goes to:
 *  - As it came: no room is made here. Clearing is the host's, compaction the model gateway's
 *    (context-room.ts), so a request is never cut by two layers.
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
import type { BaseEvent, Message } from "@ag-ui/core";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import {
  AIMessage,
  type AIMessageChunk,
  type BaseMessage,
  HumanMessage,
  type ToolMessage,
} from "@langchain/core/messages";
import { ChatGoogle } from "@langchain/google";
import { appNoteMessage } from "./app-notes.ts";
import { firstCallReport } from "./context-room.ts";
import { forGemini } from "./history.ts";
import { progressWords } from "./progress-updates.ts";
import { cachesPrompt, withCachedInstructions } from "./prompt-cache.ts";
import { reasoningOf } from "./reasoning.ts";
import { CONTINUE } from "./retry.ts";
import type { Carry, RunContext } from "./run-context.ts";
import {
  REASONING_NOT_CARRIED_EVENT,
  withWholePairs,
} from "./server-tool-pairs.ts";
import { bindThinking, needsThinkingBinding } from "./thinking-binding.ts";
import { signatureOf, signedSteps } from "./thought-signatures.ts";

/**
 * What a run hands back about the conversation's size: what its first model call came to, in the
 * provider's own count, as the CUSTOM `openbot.context_room` event the host keeps the thread by.
 */
export function reportFirstCall(run: RunContext): void {
  const report = firstCallReport(run.firstCallTokens);
  if (report) run.emit(report as BaseEvent);
}

/**
 * What one try of a step sends: the conversation as it came, in the provider's form, with what an
 * earlier try of the step carried. No room is made here (context-room.ts).
 */
export function stepMessages(
  messages: BaseMessage[],
  run: RunContext,
  step: { carry: Carry },
): BaseMessage[] {
  const { carry } = step;
  // On Claude, the tools, the instructions and the conversation so far are marked for Anthropic's
  // prompt cache, so each step reads back what the step before it wrote (prompt-cache.ts).
  const shaped =
    run.model instanceof ChatGoogle
      ? signedSteps(forGemini(messages), run.model.model)
      : cachesPrompt(run.model)
        ? withCachedInstructions(messages)
        : messages;
  // A try after an answer that broke part way carries on from its words (`CONTINUE`), and one after
  // an answer that reached its output limit with the carry-on note (`carry.note`, output-limit.ts).
  const carried = carry.said.trim()
    ? [
        ...shaped,
        new AIMessage({ content: carry.said }),
        appNoteMessage({
          kind: carry.note ? "output-limit" : "continue",
          text: carry.note ?? CONTINUE,
        }),
      ]
    : carry.note
      ? [...shaped, appNoteMessage({ kind: "output-limit", text: carry.note })]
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
  // Claude's thinking binding control only where what is sent is not what an earlier request was
  // sent: the room in front of this Bot cleared harder after a refusal (`serverEdited`). Otherwise
  // the request is append-only and goes with none (thinking-binding.ts); a block refused as bound
  // elsewhere still recovers with the control (run.ts).
  bindThinking(
    run.model,
    needsThinkingBinding(run.model, run.serverEdited === true, run.threadId),
  );
  return asked;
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
