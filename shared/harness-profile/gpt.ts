/**
 * GPT's profile: a built-in Bot on a GPT model, wherever it is served. Owned by the GPT builder.
 *
 * Starts as today's harness: the working rules in their GPT form (bot-prompt/forms/gpt.ts). A
 * GPT-only change overrides a field here (`{ ...GPT_PROMPT_FORM, howMuchToLookUp: [...] }`), never in
 * the form itself, which a connected Bot on a GPT model this deployment chose is told too.
 */

import { GPT_PROMPT_FORM } from "../bot-prompt/prompt-form";
import type { HarnessProfile } from "./types";

export const GPT_PROFILE: HarnessProfile = {
  name: "gpt",
  prompt: GPT_PROMPT_FORM,
};
