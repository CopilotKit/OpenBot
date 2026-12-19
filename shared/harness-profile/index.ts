/**
 * Which harness profile a built-in Bot runs on: Claude's, GPT's, or the shared one every other model
 * keeps.
 *
 * WHY PROFILES. The leaders tune their harness per model and load the model's own when it is picked:
 * Cursor ("continually improving agent harness", cursor.com/blog), and LangChain's Deep Agents
 * "harness profiles", a declarative override layer for the prompt, tools and middleware per model
 * (langchain.com/blog/tuning-deep-agents-different-models), both read 17 Dec 2026. OpenBot's built-in
 * Bots on Claude and on GPT each get their own path, tuned on its own; every other model, and every
 * Bot a person connects, keeps the shared harness exactly as it is.
 *
 * WHERE IT IS CHOSEN. Only where a built-in Bot is built: the server's built-in agent and the
 * built-in branch of its remote path, which sends it to the LangGraph engine beside the model
 * (`HARNESS_PROFILE_PROP`). The engine resolves it itself from the run's model when a server from
 * before sends none. Never for a Bot a person connects, and never inside the model gateway, which
 * reads only a header a built-in caller sends (`HARNESS_PROFILE_HEADER`).
 *
 * The profiles themselves (what each one says and does) are in claude.ts, gpt.ts and default.ts
 * beside this file, each owned by its own builder. This file is the rule alone, with nothing but the
 * provider table under it, so the engine can load it without the prompt.
 */

import { familyOf } from "../model-call-policy";

export const HARNESS_PROFILES = ["claude", "gpt", "default"] as const;
export type HarnessProfileName = (typeof HARNESS_PROFILES)[number];

/** The forwarded prop the server names a built-in Bot's profile in, for the LangGraph engine. */
export const HARNESS_PROFILE_PROP = "openbotHarnessProfile";

/**
 * The header a built-in caller names its profile in, for a gateway step a profile needs
 * (model-gateway/profile-hints.ts). No caller sends it yet: no profile needs a gateway step.
 */
export const HARNESS_PROFILE_HEADER = "x-openbot-harness-profile";

/**
 * The profile a built-in Bot on `model` runs on, by the model's family in the provider table
 * (`familyOf`, shared/model-call-policy.json): Claude wherever it is served (Anthropic, Bedrock, a
 * router), GPT the same, and the shared default for Gemini, Grok, every other model and none.
 */
export function harnessProfileFor(
  model: string | undefined,
): HarnessProfileName {
  const family = familyOf(model);
  if (family === "claude") return "claude";
  if (family === "gpt") return "gpt";
  return "default";
}

/** A profile name as sent, or undefined for anything else. */
export function harnessProfileNamed(
  value: unknown,
): HarnessProfileName | undefined {
  return typeof value === "string" &&
    (HARNESS_PROFILES as readonly string[]).includes(value)
    ? (value as HarnessProfileName)
    : undefined;
}
