/**
 * The shared profile: Gemini, Grok, every other model, and a built-in Bot whose model nobody named.
 * Today's harness, unchanged. Not Claude's or GPT's to change: a tweak for one of them goes in its own
 * file (claude.ts, gpt.ts).
 */

import { DEFAULT_PROMPT_FORM } from "../bot-prompt/prompt-form";
import type { HarnessProfile } from "./types";

export const DEFAULT_PROFILE: HarnessProfile = {
  name: "default",
  prompt: DEFAULT_PROMPT_FORM,
};
