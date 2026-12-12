/**
 * Anthropic's prompt cache, for this engine's Claude runs.
 *
 * Every step of a turn is a run of its own, and each sends the same tools, the same instructions and
 * a conversation that only grows. Anthropic reads a prompt's prefix back from its cache, at a tenth
 * of the input price, only where the request marks where the prefix ends (`cache_control`); nothing
 * on the way adds a mark (OpenBot's model gateway passes the body through as it came). MEASURED ON
 * ANTHROPIC'S API before this: a two-step tool turn with a built-in Bot's size of instructions sent
 * 18,796 and 18,864 input tokens and read none of them from a cache (test/prompt-cache-anthropic.test.ts
 * replays Anthropic's answers to the same turn, recorded with the marks, which read it back).
 *
 * WHERE THE MARKS GO, as Anthropic lays them out for an agent loop
 * (https://platform.claude.com/docs/en/build-with-claude/prompt-caching):
 *  - The last tool. Tools lead the prefix and are the same on every step of a turn.
 *  - The system prompt, which is OpenBot's instructions and nothing that changes from run to run
 *    (`modelMessages` in history.ts). With the tools before it, this holds across turns and threads
 *    of the same Bot.
 *  - The conversation, by the request's own top-level `cache_control`: Anthropic marks the last block
 *    it can and moves the mark on as the conversation grows, so each step reads what the step before
 *    it wrote. Three of the four marks a request may carry. The progress reminder
 *    (progress-reminder.ts) lands in the same place on every call, so it never moves the prefix.
 *
 * Five minutes, the default: the steps of a turn start well inside that, and a longer life costs
 * twice the input price to write.
 *
 * Clearing old tool results (context-room.ts) changes the prefix, which is why it clears down to a
 * low watermark and then holds the boundary still: the cache is broken once per clearing, not once
 * per step.
 *
 * A proxy in front of Claude that refuses the field is remembered for the life of the process, as
 * one that refuses context editing is, and asked again without it: for that connection alone, its
 * address and its credential. Until 11 Dec 2026 it was remembered for the address, and every Claude
 * route through OpenBot's model gateway shares one (`${gateway}/anthropic`), so one refusal switched
 * caching off for every Bot and every organization on this engine until it restarted. Through the
 * gateway each run's credential is its own pass, and the gateway asks a refusing endpoint again
 * without the mark itself, remembering it per connection there.
 */
import { createHash } from "node:crypto";
import type { Tool } from "@ag-ui/core";
import { ChatAnthropic } from "@langchain/anthropic";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { type BaseMessage, SystemMessage } from "@langchain/core/messages";
import { links, providerWords, statusOf } from "./errors.ts";

/** A five-minute cache entry, Anthropic's default. */
export const EPHEMERAL = { type: "ephemeral" } as const;

/** The connections (address and credential) that refused a cache mark, kept for the life of the process. */
const cacheRefused = new Set<string>();
/** The models whose requests carry the marks. */
const caching = new WeakSet<ChatAnthropic>();

/** A model's connection: its address and a hash of its credential, never the credential itself. */
function connectionOf(model: ChatAnthropic): string {
  const address = model.apiUrl?.trim() || "https://api.anthropic.com";
  const credential = createHash("sha256")
    .update(model.apiKey ?? model.anthropicApiKey ?? "")
    .digest("hex")
    .slice(0, 32);
  return `${address}|${credential}`;
}

/** A Claude model whose requests carry the cache marks, unless its connection has refused them. */
export function withPromptCache(model: ChatAnthropic): ChatAnthropic {
  if (!cacheRefused.has(connectionOf(model))) caching.add(model);
  return model;
}

/** Whether this model's requests are sent with the cache marks. */
export function cachesPrompt(model: BaseChatModel): model is ChatAnthropic {
  return model instanceof ChatAnthropic && caching.has(model);
}

/** Send this model, and every later one on its connection, without the marks. */
export function stopPromptCache(model: BaseChatModel): void {
  if (!(model instanceof ChatAnthropic)) return;
  cacheRefused.add(connectionOf(model));
  caching.delete(model);
}

/** A proxy in front of Claude that does not take a cache mark: a 4xx naming it. */
export function refusesPromptCache(error: unknown): boolean {
  return links(error).some((link) => {
    const status = statusOf(link);
    return (
      status !== undefined &&
      status < 500 &&
      /cache[_-]control/i.test(
        `${providerWords(link)} ${String(link.message ?? "")}`,
      )
    );
  });
}

/** The step's tools in Anthropic's own shape, the last one marked as the end of the tools. */
export function cachedTools(tools: readonly Tool[]) {
  return tools.map((tool, index) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.parameters ?? { type: "object", properties: {} },
    ...(index === tools.length - 1 ? { cache_control: EPHEMERAL } : {}),
  }));
}

/**
 * The messages with the system prompt that leads them marked as the end of the instructions.
 * Everything else is the same object; an empty prompt can't carry the mark (the API refuses it).
 */
export function withCachedInstructions(
  messages: readonly BaseMessage[],
): BaseMessage[] {
  const first = messages[0];
  if (first?.getType() !== "system") return [...messages];
  const text = typeof first.content === "string" ? first.content : undefined;
  if (!text?.trim()) return [...messages];
  return [
    new SystemMessage({
      ...(first.id ? { id: first.id } : {}),
      content: [{ type: "text", text, cache_control: EPHEMERAL }] as never,
    }),
    ...messages.slice(1),
  ];
}
