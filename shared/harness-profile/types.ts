import type { PromptForm } from "../bot-prompt/prompt-form";
import type { HarnessProfileName } from "./index";

/**
 * One harness profile: what a built-in Bot on it is told and how it runs, where that differs by
 * model. Each profile is one object in its own file (claude.ts, gpt.ts, default.ts), so the Claude
 * and GPT builders never edit the same file.
 *
 * What lives elsewhere, by layer, each split the same way:
 *  - the server's built-in agent: server/src/agents/harness-profile/{claude,gpt,default}.ts (effort
 *    default, progress updates, reminder form, tool loading, its `wrap` slot);
 *  - the LangGraph engine: agent-langgraph-ts/src/models/{anthropic,openai,google}.ts, which read the
 *    run's profile (`RunModel.profile`);
 *  - the model gateway: one hook keyed on `HARNESS_PROFILE_HEADER` (model-gateway/profile-hints.ts).
 *
 * Shared by every profile, and never a profile's to change: the provider table
 * (shared/model-call-policy.json), the gateway pipeline, the toolkit's host room, a connected Bot's
 * prompt, retries and fallbacks.
 */
export type HarnessProfile = {
  readonly name: HarnessProfileName;
  /**
   * The working rules' per-model lines (`PromptForm`, bot-prompt/prompt-form.ts). A profile that
   * says a line differently spreads the form it starts from and overrides that field here, never in
   * bot-prompt/forms, which a connected Bot is told.
   */
  readonly prompt: PromptForm;
};
