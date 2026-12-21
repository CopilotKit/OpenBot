/**
 * Claude's thinking blocks, sent back on the models that check each one against what came before.
 *
 * THE RULE (https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks):
 * on Claude Fable 5.1 and 5.2, Mythos 5.1 and 5.2, Opus 5.5, Sonnet 5.5 and Haiku 5.5 each thinking
 * block is bound to everything before it: `system`, `tools` and every earlier message. A request
 * that sends one back after any of those changed fails the block's prefix check, and the request
 * may be refused with a 400 ("The block is bound to a different conversation") or the block read
 * anyway, depending on the model, and on Amazon Bedrock refused for every account that first used
 * Claude there from 31 August 2026.
 *
 * APPEND-ONLY, AS ANTHROPIC RECOMMENDS: "Send each assistant turn back exactly as the API returned
 * it", "Build `system` and `tools` once for each conversation", "Put every update in a new message at
 * the end, and leave it there". This engine's requests are: the tool list is frozen per conversation
 * (found tools are called through `call_found_tool`), Anthropic's own clearing edits only what
 * Claude reads, never what is sent, and each step's reasoning goes back as Claude gave it
 * (reasoning.ts). test/append-only.test.ts holds the recorded conversation to that. So a request is
 * sent with no control at all.
 *
 * THE CONTROL ONLY WHERE WHAT IS SENT WAS EDITED, and as Anthropic says to recover:
 * `thinking.block_binding.prefix_mismatch_behavior: "drop_block"` with the beta
 * `thinking-binding-controls-2026-08-01`, so a block whose prefix changed is dropped rather than the
 * request refused.
 *  - Where the host's room cleared, left out or cut harder what it sent this run (its forwarded room
 *    says so, run.ts `editedBefore`): this engine edits nothing of its own (context-room.ts).
 *  - After a 400 that names a block "bound to a different conversation", for that conversation's
 *    later requests ("After a 400 error, send "drop_block" on that conversation's later requests to
 *    recover"), remembered for the most recent conversations.
 * A proxy in front of Claude that refuses the beta or the field is remembered for the life of the
 * process and asked as before.
 */
import { ChatAnthropic } from "@langchain/anthropic";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { links, providerWords, statusOf } from "./errors.ts";

/** The beta that adds `thinking.block_binding`. */
export const THINKING_BINDING_BETA = "thinking-binding-controls-2026-08-01";

/** What a block whose prefix changed does: dropped, the request still answered. */
export const BLOCK_BINDING = {
  prefix_mismatch_behavior: "drop_block",
} as const;

/**
 * The Claude models with preserved thinking, as Anthropic lists them: Fable 5.1 and 5.2, Mythos 5.1
 * and 5.2, Opus 5.5 and 5.6, Sonnet 5.5 and 5.6, and Haiku 5.5 (Opus and Sonnet 5.6: "Editing
 * earlier turns returns an error by default", platform.claude.com/docs/en/models/opus-5-6/whats-new-
 * opus-5-6, read 2026-12-21). Matched by id after a `provider:` or `anthropic/` prefix, in a
 * gateway's dotted spelling, with a date or version after it, but never a later minor version.
 */
const PRESERVES_THINKING =
  /(?:^|[^a-z0-9])claude-(?:fable-5-[12]|mythos-5-[12]|opus-5-[56]|sonnet-5-[56]|haiku-5-5)(?!-\d{1,2}(?:\D|$))(?![a-z0-9.])/;

/** Whether this Claude model checks each thinking block sent back against what came before it. */
export function preservesThinking(model: string): boolean {
  const id = model
    .trim()
    .toLowerCase()
    .replace(/(\d)\.(\d)/g, "$1-$2");
  return PRESERVES_THINKING.test(id);
}

/** The addresses that refused the binding control, kept for the life of the process. */
const bindingRefused = new Set<string>();

/** The models on a route whose thinking is bound to the history before it (models.ts). */
const bindable = new WeakSet<BaseChatModel>();

/** Conversations whose thinking was refused as bound elsewhere: they recover with the control. */
const recovering = new Set<string>();
const MOST_RECOVERING = 1_000;

function addressOf(model: ChatAnthropic): string {
  return model.apiUrl?.trim() || "https://api.anthropic.com";
}

type Thinking = { type?: string; block_binding?: unknown };

/**
 * A Claude model on a route whose thinking is bound to the history before it (the provider table's
 * `history_before_must_be_unchanged`), with preserved thinking: one a request may be sent the
 * control for, where this engine edits what it sends. Sent with none otherwise.
 */
export function withThinkingBinding(model: ChatAnthropic): ChatAnthropic {
  if (preservesThinking(model.model)) bindable.add(model);
  return model;
}

/**
 * Whether this request needs the control: the model can take it, and this engine edited what it
 * sends (`edited`), or the conversation is recovering from a block refused as bound elsewhere.
 */
export function needsThinkingBinding(
  model: BaseChatModel,
  edited: boolean,
  threadId: string | undefined,
): boolean {
  if (!(model instanceof ChatAnthropic) || !bindable.has(model)) return false;
  if (bindingRefused.has(addressOf(model))) return false;
  if ((model.thinking as Thinking | undefined)?.type !== "adaptive")
    return false;
  return edited || (!!threadId && recovering.has(threadId));
}

/** The control on this model's next request, or off it. Thinking that is off takes none. */
export function bindThinking(model: BaseChatModel, on: boolean): void {
  if (!(model instanceof ChatAnthropic)) return;
  const { block_binding: _was, ...thinking } = (model.thinking ??
    {}) as Thinking;
  model.thinking = (on
    ? { ...thinking, block_binding: BLOCK_BINDING }
    : thinking) as unknown as ChatAnthropic["thinking"];
  const betas = (model.betas ?? []).filter(
    (beta) => beta !== THINKING_BINDING_BETA,
  );
  model.betas = on ? [...betas, THINKING_BINDING_BETA] : betas;
}

/** Whether a run's model is being asked with the binding control. */
export function bindsThinking(model: BaseChatModel): boolean {
  if (!(model instanceof ChatAnthropic)) return false;
  return (model.thinking as Thinking | undefined)?.block_binding !== undefined;
}

/** A 400 naming a thinking block bound to a different conversation (its prefix changed). */
export function boundElsewhere(error: unknown): boolean {
  return links(error).some((link) => {
    const status = statusOf(link);
    const words = `${providerWords(link)} ${String(link.message ?? "")}`;
    return status === 400 && /bound to a different conversation/i.test(words);
  });
}

/** The conversation recovers with the control on its later requests, as Anthropic says to. */
export function recoverThinking(threadId: string | undefined): void {
  if (!threadId) return;
  recovering.delete(threadId);
  recovering.add(threadId);
  if (recovering.size > MOST_RECOVERING) {
    const oldest = recovering.values().next().value;
    if (oldest !== undefined) recovering.delete(oldest);
  }
}

/** A proxy in front of Claude that does not take the beta or the field: a 4xx naming either. */
export function refusesThinkingBinding(error: unknown): boolean {
  return links(error).some((link) => {
    const status = statusOf(link);
    const words = `${providerWords(link)} ${String(link.message ?? "")}`;
    return (
      status !== undefined &&
      status < 500 &&
      /thinking-binding-controls|block_binding|prefix_mismatch_behavior/i.test(
        words,
      )
    );
  });
}

/** Ask this model, and every later one at its address, as before: no control, no beta. */
export function stopThinkingBinding(model: BaseChatModel): void {
  if (!(model instanceof ChatAnthropic)) return;
  bindingRefused.add(addressOf(model));
  bindThinking(model, false);
}
