/**
 * EVERY REQUEST TO CLAUDE KEEPS A PROVIDER-RUN TOOL'S CALL AND ITS RESULT TOGETHER, OR SENDS NEITHER.
 *
 * Anthropic's tool search (and web search, web fetch, code execution) runs inside the model's turn: a
 * `server_tool_use` and its `*_tool_result`, which ride on the step's reasoning value (reasoning.ts).
 * Called beside one of the Bot's own tools, the call comes in one response and its result opens the
 * next, and the pair is valid only as Anthropic laid it out (shared/server-tool-pairs.ts has the rule
 * and its sources). Everything this engine does to what a step sends can break that: the room leaves
 * a step out by its own calls (context-room.ts, and the server's room before it), a hard stage
 * summarizes the earlier part, a reminder joins the person's turn after the results
 * (progress-reminder.ts), a try that broke carries on after its words (`CONTINUE`). FOUND ON STAGING
 * (PX-57, 12 Dec 2026): the room left out the step that opened with the search's result and kept the
 * step that searched, and Claude refused every step after with a 400.
 *
 * So the last thing a step does before it asks Claude is to read its request as Anthropic will (the
 * person's and the tools' messages in a row are one user turn, as @langchain/anthropic sends them)
 * and leave out both halves of any pair it broke: what a model that never searched would have been
 * sent, which the next step can search again from. Each pair left out is told to the server the
 * AG-UI way (`openbot.reasoning-not-carried`, reason `server_tool_pair`), which counts it for the
 * agents' alert, so a new way of breaking pairs is seen the day it starts.
 */
import { ChatAnthropic } from "@langchain/anthropic";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { AIMessage, type BaseMessage } from "@langchain/core/messages";
import {
  isProviderCall,
  isProviderResult,
  serverToolPairsBroken,
  type WireMessage,
} from "../../shared/server-tool-pairs.ts";

type Block = Record<string, unknown>;

/**
 * The AG-UI `CUSTOM` event any Bot sends when it could not hand part of a step on to its next
 * request; OpenBot's server counts each by its `value.reason` for the agents' alert.
 */
export const REASONING_NOT_CARRIED_EVENT = "openbot.reasoning-not-carried";

/** The request as Anthropic reads it: roles and blocks, user turns in a row joined into one. */
function wireView(messages: readonly BaseMessage[]): WireMessage[] {
  const view: WireMessage[] = [];
  const user = (blocks: Block[]) => {
    const last = view.at(-1);
    if (last?.role === "user") (last.content as Block[]).push(...blocks);
    else view.push({ role: "user", content: [...blocks] });
  };
  for (const message of messages) {
    const type = message.getType();
    if (type === "system") {
      // The instructions at the start go as `system`; one later goes in place.
      if (view.length > 0) view.push({ role: "system", content: "" });
      continue;
    }
    if (type === "tool") {
      user([{ type: "tool_result" }]);
      continue;
    }
    if (type === "human") {
      user(
        Array.isArray(message.content)
          ? (message.content as Block[]).map((part) => ({
              type: String(part?.type ?? "text"),
            }))
          : [{ type: "text" }],
      );
      continue;
    }
    if (type !== "ai") continue;
    const ai = message as AIMessage;
    const blocks: Block[] = Array.isArray(ai.content)
      ? (ai.content as Block[]).filter(
          (block) => block && typeof block === "object",
        )
      : ai.content
        ? [{ type: "text" }]
        : [];
    // @langchain/anthropic adds a call the content doesn't hold, after it.
    const held = new Set(
      blocks
        .filter((block) => block.type === "tool_use")
        .map((block) => block.id),
    );
    for (const call of ai.tool_calls ?? [])
      if (!held.has(call.id)) blocks.push({ type: "tool_use", id: call.id });
    view.push({ role: "assistant", content: blocks });
  }
  return view;
}

/**
 * The step's request with every broken provider-run pair left out whole, and the ids left out. The
 * same array where nothing is broken, or the model is not Claude's own wire.
 */
export function withWholePairs(
  messages: BaseMessage[],
  model: BaseChatModel,
): { messages: BaseMessage[]; dropped: string[] } {
  if (!(model instanceof ChatAnthropic)) return { messages, dropped: [] };
  if (
    !messages.some(
      (message) =>
        message.getType() === "ai" &&
        Array.isArray(message.content) &&
        (message.content as Block[]).some(
          (block) => isProviderCall(block) || isProviderResult(block),
        ),
    )
  )
    return { messages, dropped: [] };
  const dropped = serverToolPairsBroken(wireView(messages));
  if (dropped.length === 0) return { messages, dropped };
  const gone = new Set(dropped);
  const out = messages.flatMap((message): BaseMessage[] => {
    if (message.getType() !== "ai" || !Array.isArray(message.content))
      return [message];
    const ai = message as AIMessage;
    const blocks = ai.content as Block[];
    const kept = blocks.filter(
      (block) =>
        !(
          (isProviderCall(block) && gone.has(String(block.id ?? ""))) ||
          (isProviderResult(block) && gone.has(String(block.tool_use_id ?? "")))
        ),
    );
    if (kept.length === blocks.length) return [message];
    if (kept.length === 0 && !ai.tool_calls?.length) return [];
    return [
      new AIMessage({
        ...(ai.id ? { id: ai.id } : {}),
        content: kept as never,
        tool_calls: ai.tool_calls ?? [],
        additional_kwargs: ai.additional_kwargs,
        response_metadata: ai.response_metadata,
        ...(ai.usage_metadata ? { usage_metadata: ai.usage_metadata } : {}),
      }),
    ];
  });
  return { messages: out, dropped };
}
