/**
 * Claude's profile: a built-in Bot on a Claude model, wherever it is served. Owned by the Claude
 * builder.
 *
 * The working rules in Claude's own words for how to work, asking, grounding, sources and replies
 * (claude-rules.ts, which says what Anthropic publishes and why): shorter, with no instruction to
 * deliberate or re-check that Claude Opus 5.5 does by default, the early stops named, one closing
 * that links what it made, the reading of an ambiguous word (or the group of an item that fits two)
 * said, and what only the person decides asked for once before a draft, never left as a blank in
 * it. Every other section, and every
 * other model and connected Bot, keeps the shared text.
 */

import type { HarnessProfile } from "./types";
import { CLAUDE_PROMPT_FORM } from "./claude-rules";

export const CLAUDE_PROFILE: HarnessProfile = {
  name: "claude",
  prompt: CLAUDE_PROMPT_FORM,
};
