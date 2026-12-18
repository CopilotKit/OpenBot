/**
 * Which harness profile a built-in Bot runs on, and that each profile starts as today's harness.
 *
 * The profiles (shared/harness-profile) began as a pure move: a built-in Bot on Claude, on GPT, and
 * on every other model is told exactly the working rules its model was told before profiles existed.
 * `bot-prompt-rendered.test.ts` pins those rules word for word by model; this holds each profile's
 * rules to them, so a profile's text moving shows here, named by the model it moved for.
 */
import { describe, expect, test } from "bun:test";
import { workingGuidance } from "../bot-prompt";
import {
  DEFAULT_PROMPT_FORM,
  GPT_PROMPT_FORM,
} from "../bot-prompt/prompt-form";
import {
  HARNESS_PROFILES,
  harnessProfileFor,
  harnessProfileNamed,
} from "../harness-profile/index";
import { harnessProfile } from "../harness-profile/profiles";

/** Models as the server sends them, by the profile each runs on. */
const MODELS: [string | undefined, string][] = [
  ["claude-opus-5-5", "claude"],
  ["claude-sonnet-5-5", "claude"],
  ["us.anthropic.claude-opus-5-5-v1:0", "claude"],
  ["gpt-6.2-sol", "gpt"],
  ["openai/gpt-6.1-sol", "gpt"],
  ["global.openai.gpt-6-luna-v1:0", "gpt"],
  ["gemini-3.1-pro", "default"],
  ["grok-4.3", "default"],
  ["acme-large-1", "default"],
  [undefined, "default"],
];

const TOOLS = [{ name: "delegate" }, { name: "subagent" }];

describe("the profile a built-in Bot runs on", () => {
  test("is Claude's or GPT's by the model's family, and the shared one for every other model", () => {
    for (const [model, profile] of MODELS)
      expect([model, harnessProfileFor(model)]).toEqual([model, profile]);
  });

  test("is read from what a server sends only when it names one", () => {
    for (const name of HARNESS_PROFILES)
      expect(harnessProfileNamed(name)).toBe(name);
    for (const other of ["", "Claude", "fast", 1, null, undefined])
      expect(harnessProfileNamed(other)).toBeUndefined();
  });
});

describe("each profile starts as today's harness", () => {
  test("a built-in Bot is told the working rules its model was told before profiles", () => {
    // GPT's profile says some of them its own way (harness-profile-gpt.test.ts holds what it adds).
    for (const [model, profile] of MODELS)
      for (const tools of profile === "gpt" ? [] : [undefined, TOOLS]) {
        const form = harnessProfile(harnessProfileFor(model)).prompt;
        expect(
          workingGuidance({
            untrusted: "x",
            form,
            ...(tools ? { tools } : {}),
          }),
        ).toEqual(
          workingGuidance({
            untrusted: "x",
            ...(model ? { model } : {}),
            ...(tools ? { tools } : {}),
          }),
        );
      }
  });

  test("GPT's profile says the rules in their GPT form, Claude's and the shared one in the default form", () => {
    // GPT's overrides only the sections said after how to work; every other line is the GPT form's.
    expect({
      ...harnessProfile("gpt").prompt,
      afterHowToWork: GPT_PROMPT_FORM.afterHowToWork,
    }).toEqual(GPT_PROMPT_FORM);
    expect(harnessProfile("claude").prompt).toEqual(DEFAULT_PROMPT_FORM);
    expect(harnessProfile("default").prompt).toEqual(DEFAULT_PROMPT_FORM);
    for (const name of HARNESS_PROFILES)
      expect(harnessProfile(name).name).toBe(name);
  });
});
