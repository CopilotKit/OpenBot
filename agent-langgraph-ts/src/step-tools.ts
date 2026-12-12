/**
 * The tools each step of a run is bound with, and the one tool the engine answers itself.
 *
 * The caller's tools are the run's (`input.tools`): whatever it offers this run, a tool it found by
 * search on an earlier step included, is what every step of this run is sent. To them the engine
 * adds `recall_earlier_results` (context-room.ts), unless the caller offered its own, and answers
 * that one here; every other call is handed back to the caller (run.ts).
 *
 * run.ts takes from here what the model is bound with on each step; step-history.ts makes the
 * conversation it is sent with them.
 */
import { randomUUID } from "node:crypto";
import type { BaseEvent, Tool } from "@ag-ui/core";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import {
  type AIMessage,
  type BaseMessage,
  ToolMessage,
} from "@langchain/core/messages";
import type { RunnableConfig } from "@langchain/core/runnables";
import { END } from "@langchain/langgraph";
import { RECALL, recall, withRecall } from "./context-room.ts";
import { cachedTools, cachesPrompt, EPHEMERAL } from "./prompt-cache.ts";
import { type RunContext, runOf } from "./run-context.ts";

type StepState = { messages: BaseMessage[] };

/**
 * A run's tools from the ones its caller offered: a Bot with tools can read back a result cleared
 * to make room (context-room.ts), answered here unless the caller offered its own.
 *
 * `leftOut` are tools waiting behind `search_tools` that this run's model can't be sent marked
 * deferred (deferred-tools.ts): a key on this engine or a plan's harness. They are left out, the
 * same on every step, and a search's finds are called through `call_found_tool`.
 */
export function runTools(
  offered: readonly Tool[],
  leftOut: ReadonlySet<string> = new Set(),
): Pick<RunContext, "tools" | "answersRecall"> {
  const kept =
    leftOut.size > 0
      ? offered.filter((tool) => !leftOut.has(tool.name))
      : offered;
  return {
    tools: withRecall(kept),
    answersRecall: !kept.some((tool) => tool.name === RECALL),
  };
}

/** The step's tools as OpenAI-format function tools, which every LangChain chat model binds. */
export function boundTools(tools: readonly Tool[]) {
  return tools.map((tool) => ({
    type: "function" as const,
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters ?? { type: "object", properties: {} },
    },
  }));
}

/**
 * The tools one step offers, and the size in characters of those the model holds, which every
 * request carries beside the conversation (the room made for it counts them, step-history.ts).
 *
 * Not the ones sent marked deferred (`run.deferred`): the provider keeps those out of the model's
 * context until a search loads one, Anthropic "excludes deferred tools from the system-prompt
 * prefix" (platform.claude.com, tool search, read 12 Dec 2026). FOUND ON CANDIDATE 3: counted whole,
 * hundreds of waiting tools pushed a short conversation past the trigger, and the room cleared an
 * earlier result every couple of steps, writing the provider's cache again from there.
 */
export function stepTools(run: RunContext): {
  offered: ReturnType<typeof boundTools>;
  chars: number;
} {
  const offered = boundTools(run.tools);
  const deferred = run.deferred;
  const held =
    deferred && deferred.size > 0
      ? offered.filter((tool) => !deferred.has(tool.function.name))
      : offered;
  return { offered, chars: JSON.stringify(held).length };
}

/**
 * The run's model bound with the step's tools. On Claude, the last tool is marked for Anthropic's
 * prompt cache, and the request itself where there are no tools (prompt-cache.ts).
 */
export function boundModel(
  run: RunContext,
  offered: ReturnType<typeof boundTools>,
): BaseChatModel | ReturnType<NonNullable<BaseChatModel["bindTools"]>> {
  return cachesPrompt(run.model)
    ? offered.length
      ? run.model.bindTools(cachedTools(run.tools), {
          cache_control: EPHEMERAL,
        })
      : run.model.withConfig({ cache_control: EPHEMERAL })
    : offered.length && run.model.bindTools
      ? run.model.bindTools(offered)
      : run.model;
}

/** The calls of the step the run just took, or none. */
function lastCalls(state: StepState) {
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
export function nextStep(
  state: StepState,
  config: RunnableConfig,
): "tools" | typeof END {
  if (!runOf(config).answersRecall) return END;
  const calls = lastCalls(state);
  return calls.some((call) => call.name === RECALL) ? "tools" : END;
}

/** After the recalls: the next step, or the end of the run if the caller still owns a call. */
export function afterRecall(state: StepState): "answer" | typeof END {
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
export async function answerRecalls(state: StepState, config: RunnableConfig) {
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
