/**
 * Google's own wire, for a deployment whose engine holds a Gemini key (`BOT_PROVIDER=google`).
 * Gemini on the shared profile: neither the Claude nor the GPT builder's to change.
 */
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { ChatGoogle } from "@langchain/google";
import type { Env, RunModel } from "./shared.ts";

/** `reasoningEffort` in @langchain/google. */
export const GOOGLE_EFFORTS = new Set(["minimal", "low", "medium", "high"]);

/** `GOOGLE_GENERATIVE_AI_BASE_URL` may end in its API version, as the AI SDK takes it. */
function googleEndpoint(env: Env): { endpoint?: string; apiVersion?: string } {
  const raw = env.GOOGLE_GENERATIVE_AI_BASE_URL?.trim();
  if (!raw) return {};
  const match = /^(.*?)\/(v\d+(?:alpha|beta)?\d*)\/?$/.exec(raw);
  return match
    ? { endpoint: match[1], apiVersion: match[2] }
    : { endpoint: raw.replace(/\/$/, "") };
}

export function googleModel(
  model: string,
  run: RunModel,
  env: Env,
): BaseChatModel {
  return new ChatGoogle({
    model,
    apiKey:
      env.GOOGLE_API_KEY?.trim() || env.GEMINI_API_KEY?.trim() || undefined,
    platformType: "gai",
    maxRetries: 0,
    ...googleEndpoint(env),
    ...(GOOGLE_EFFORTS.has(run.effort)
      ? { reasoningEffort: run.effort as never }
      : {}),
  });
}
