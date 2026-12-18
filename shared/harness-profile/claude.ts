/**
 * Claude's profile: a built-in Bot on a Claude model, wherever it is served. Owned by the Claude
 * builder.
 *
 * Starts as today's harness: the working rules in the default form, which were written against
 * Claude. A Claude-only change overrides a field here (`{ ...DEFAULT_PROMPT_FORM, exploreBroadly:
 * [...] }`), so Gemini, Grok and connected Bots keep theirs.
 */

import { DEFAULT_PROMPT_FORM } from "../bot-prompt/prompt-form";
import type { HarnessProfile } from "./types";

export const CLAUDE_PROFILE: HarnessProfile = {
  name: "claude",
  prompt: DEFAULT_PROMPT_FORM,
};
