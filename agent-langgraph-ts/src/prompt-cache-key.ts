/**
 * OpenAI's prompt cache key, for this engine's OpenAI runs.
 *
 * OpenAI caches a prompt's prefix by itself, but reads it back only on the machine that wrote it,
 * and it picks that machine by a hash of the prefix's start plus `prompt_cache_key` where a request
 * sends one. OpenAI's guide asks for a key that stays the same for requests that share a prefix
 * (https://developers.openai.com/api/docs/guides/prompt-caching), and the coding agents send one per
 * conversation: Codex its thread's id (`PromptCacheKey::SessionDerived`, codex-rs), Pi its session's
 * id (pi-ai, on Responses and on OpenAI's own Chat Completions). FOUND ON OPENBOT CLOUD, 8 DEC 2026:
 * no call of this engine carried a key, and a Bot on GPT-6.2 Sol through a ChatGPT plan read 12% of
 * its input from the cache.
 *
 * Every step of a turn is a run of its own here, so the key is the thread's, not the run's: every
 * step and every turn of one conversation carries the same key, and no two conversations share one.
 * A hash of the thread's id, so the id itself is never sent, inside the 64 characters OpenAI takes.
 * The same key OpenBot's built-in Bots send for a thread (`@openbot/toolkit` prompt-cache-key.ts).
 *
 * WHERE IT IS SENT: OpenAI's own API (no base URL, or `api.openai.com`), a provider's own address
 * whose row in shared/model-call-policy.json reads the key and never refuses it (xAI's, with its
 * `x-grok-conv-id` header beside it, models.ts `sessionHeadersFetch`), and OpenBot's model gateway,
 * which hands it on to OpenAI, a ChatGPT plan and xAI and leaves it out for any other address.
 * Never to another OpenAI-compatible address (Gemini's, a local model server, a router), which may
 * refuse a field it does not know. A gateway or proxy that refuses it anyway (a server not yet on the
 * gateway that leaves it out) has the step asked again without it, for the rest of the run.
 */
import { createHash } from "node:crypto";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { BaseChatOpenAI } from "@langchain/openai";
import { openAIWireRoute } from "../../shared/openai-api.ts";
import { links, providerWords, statusOf } from "./errors.ts";
import type { ModelRoute } from "./models.ts";

type Env = Record<string, string | undefined>;

/** The key a thread's calls carry: a hash of its id, the same on every step and turn. */
export function promptCacheKey(threadId: string): string {
  return `openbot-${createHash("sha256").update(threadId).digest("hex").slice(0, 32)}`;
}

/** OpenAI's own API, the address known to take `prompt_cache_key`. */
const OPENAI_API_HOST = "api.openai.com";

/**
 * Whether a run's calls carry the key: an OpenAI model (Responses or Chat Completions) reached on
 * OpenAI's own API or through OpenBot's model gateway (the run's `openai` route).
 */
export function keysPromptCache(
  model: BaseChatModel,
  route: ModelRoute | undefined,
  env: Env,
): boolean {
  if (!(model instanceof BaseChatOpenAI)) return false;
  if (route?.via === "openai") return true;
  const base = env.OPENAI_BASE_URL?.trim();
  if (!base) return true;
  try {
    if (new URL(base).host === OPENAI_API_HOST) return true;
  } catch {
    return false;
  }
  // A provider whose own row reads the key and never refuses it (xAI on its own host).
  const policy = openAIWireRoute({ baseUrl: base, model: model.model });
  return (
    policy.cache.key_field === "prompt_cache_key" && !policy.cache.key_refusable
  );
}

/** An address that does not take the key: a 4xx naming it. */
export function refusesPromptCacheKey(error: unknown): boolean {
  return links(error).some((link) => {
    const status = statusOf(link);
    return (
      status !== undefined &&
      status < 500 &&
      /prompt_cache_key/i.test(
        `${providerWords(link)} ${String(link.message ?? "")}`,
      )
    );
  });
}
