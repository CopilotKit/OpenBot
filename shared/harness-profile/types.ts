import type { PromptForm } from "../bot-prompt/prompt-form";
import type { HarnessProfileName } from "./index";

/**
 * One harness profile: what a built-in Bot on it is told and how it runs, where that differs by
 * model. Each profile is one object in its own file (claude.ts, gpt.ts, default.ts), so the Claude
 * and GPT builders never edit the same file.
 *
 * What lives elsewhere, split the same way, one file per profile: the server's own per-model choices
 * (the default effort, progress updates, tool loading), and the LangGraph engine's model setup
 * (agent-langgraph-ts/src/models/{anthropic,openai,google}.ts), which reads the run's profile
 * (`RunModel.profile`). The model gateway reads only `HARNESS_PROFILE_HEADER`.
 *
 * Shared by every profile, and never a profile's to change: the provider table
 * (shared/model-call-policy.json), the gateway pipeline, the host room, a connected Bot's prompt,
 * retries and fallbacks.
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
