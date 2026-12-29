/**
 * The Anthropic wire's model setup: Claude, on Anthropic's own API, through the gateway, or behind a
 * proxy. Owned by the Claude builder. Everything it reaches is a Claude model, and a Claude-only
 * change reads the run's profile (`run.profile === "claude"`) where it should not reach a built-in
 * Bot that resolves another (a model the provider table does not name as Claude).
 */
import { ChatAnthropic } from "@langchain/anthropic";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { startingOutputCap } from "../../../shared/output-limit.ts";
import { anthropicRoute, withKeptThinking } from "../context-room.ts";
import { withProgressUpdates } from "../progress-updates.ts";
import { withPromptCache } from "../prompt-cache.ts";
import { onRoute } from "../reasoning.ts";
import { withThinkingBinding } from "../thinking-binding.ts";
import { type Env, type RunModel, routeAt } from "./shared.ts";

/** `outputConfig.effort` in @langchain/anthropic. */
export const ANTHROPIC_EFFORTS = new Set([
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

/**
 * Whether a Claude model thinks adaptively when a request leaves `thinking` out: every Claude of
 * the fifth generation on (Opus, Sonnet, Haiku, Fable, Mythos), as Anthropic documents them.
 * Earlier ones (Opus 4.7 and 4.8 included) run without thinking when it is left out.
 */
function thinksByDefault(model: string): boolean {
  const generation = /^claude-[a-z]+-(\d+)/.exec(model.trim().toLowerCase());
  return !!generation && Number(generation[1]) >= 5;
}

export function anthropicModel(
  model: string,
  run: RunModel,
  env: Env,
  fetch?: typeof globalThis.fetch,
): BaseChatModel {
  const baseUrl = env.ANTHROPIC_BASE_URL?.trim() || undefined;
  // Never Anthropic's clearing of old tool results: Claude Code sends none, and clearing is the
  // host's (context-room.ts). A model that writes progress updates between tool calls is asked for
  // their text, so a long job shows its lines (progress-updates.ts), and each step reads the prefix
  // the step before it wrote from Anthropic's prompt cache (prompt-cache.ts); each unless a proxy at
  // this address has already refused it.
  // And, on a route whose thinking is bound to the history before it (the provider table's
  // `history_before_must_be_unchanged`), each block sent back whose prefix changed is dropped, not
  // refused (thinking-binding.ts).
  const route = routeAt("anthropic", model, baseUrl, env);
  const bound = route.reasoning.history_before_must_be_unchanged
    ? withThinkingBinding
    : (claude: ChatAnthropic) => claude;
  // Every earlier thought kept, Claude Code's one edit on every request, whether or not Anthropic
  // clears anything (context-room.ts `withKeptThinking`).
  const thinkingKept = (claude: ChatAnthropic) =>
    withKeptThinking(
      claude,
      anthropicRoute(
        claude,
        run.route?.via === "claude-plan" ? "claude" : undefined,
      ),
    );
  return onRoute(
    withPromptCache(
      thinkingKept(
        bound(
          withProgressUpdates(
            new ChatAnthropic({
              model,
              apiKey: env.ANTHROPIC_API_KEY?.trim() || undefined,
              maxRetries: 0,
              // The model's own largest answer, as Claude Code asks for, not the library's default
              // (16,384 with the model's thinking inside it): shared/output-limit.ts.
              maxTokens: startingOutputCap(model),
              ...(baseUrl ? { anthropicApiUrl: baseUrl } : {}),
              ...(fetch ? { clientOptions: { fetch } } : {}),
              ...(ANTHROPIC_EFFORTS.has(run.effort)
                ? { outputConfig: { effort: run.effort as never } }
                : {}),
              // Said outright for a model that thinks adaptively anyway, so the request is the same. Left
              // out, @langchain/anthropic checks its own default (`disabled`, which it never sends) against
              // Opus 5's rule that disabled thinking can't run at xhigh or max, and throws before asking:
              // a person who picked Opus 5.5 at Extra high got "The Bot stopped" and no answer.
              ...(thinksByDefault(model)
                ? { thinking: { type: "adaptive" } }
                : {}),
            }),
          ),
        ),
      ),
    ),
    route,
  );
}
