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
 * WHY THIS ENGINE ISN'T YET APPEND-ONLY, which is what Anthropic recommends first: a tool found by
 * search changes `tools`, and the harder stages of making room (context-room.ts) cut old results in
 * what is sent. Each such change would make the thinking after it invalid. So this engine sets the
 * documented control instead, `thinking.block_binding.prefix_mismatch_behavior: "drop_block"` with
 * the beta `thinking-binding-controls-2026-08-01`: a block whose prefix changed is dropped and the
 * request goes on, never refused. The rest stay, and so does the cache up to the first change. When
 * every request is append-only (frozen tool lists, held boundaries) this can go.
 *
 * A proxy in front of Claude that refuses the beta or the field is remembered for the life of the
 * process, as one that refuses context editing is, and asked as before.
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
 * and 5.2, Opus 5.5, Sonnet 5.5 and Haiku 5.5. Matched by id after a `provider:` or `anthropic/`
 * prefix, in a gateway's dotted spelling, with a date or version after it, but never a later minor
 * version.
 */
const PRESERVES_THINKING =
  /(?:^|[^a-z0-9])claude-(?:fable-5-[12]|mythos-5-[12]|opus-5-5|sonnet-5-5|haiku-5-5)(?!-\d{1,2}(?:\D|$))(?![a-z0-9.])/;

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

function addressOf(model: ChatAnthropic): string {
  return model.apiUrl?.trim() || "https://api.anthropic.com";
}

type Thinking = { type?: string; block_binding?: unknown };

/**
 * A Claude model with preserved thinking, asked to drop a thinking block whose prefix changed rather
 * than refuse the request: the control on its thinking (whatever else that says, `display`
 * included) and the beta beside any others, unless its address has refused them. Thinking that is
 * off takes no control: Anthropic refuses it there.
 */
export function withThinkingBinding(model: ChatAnthropic): ChatAnthropic {
  if (!preservesThinking(model.model)) return model;
  if (bindingRefused.has(addressOf(model))) return model;
  const thinking = model.thinking as Thinking | undefined;
  if (thinking?.type !== "adaptive") return model;
  model.thinking = {
    ...thinking,
    block_binding: BLOCK_BINDING,
  } as unknown as ChatAnthropic["thinking"];
  if (!(model.betas ?? []).includes(THINKING_BINDING_BETA))
    model.betas = [...(model.betas ?? []), THINKING_BINDING_BETA];
  return model;
}

/** Whether a run's model is asked with the binding control. */
export function bindsThinking(model: BaseChatModel): boolean {
  if (!(model instanceof ChatAnthropic)) return false;
  return (model.thinking as Thinking | undefined)?.block_binding !== undefined;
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
  const { block_binding: _dropped, ...thinking } = (model.thinking ??
    {}) as Thinking;
  model.thinking = thinking as unknown as ChatAnthropic["thinking"];
  model.betas = (model.betas ?? []).filter(
    (beta) => beta !== THINKING_BINDING_BETA,
  );
}
