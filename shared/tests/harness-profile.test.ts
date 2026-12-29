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
  type PromptForm,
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
  test("a built-in Bot on any model but Claude or GPT is told the working rules its model was told before profiles", () => {
    // GPT's profile says some of them its own way (harness-profile-gpt.test.ts holds what it adds);
    // Claude's says its own sections in its own words (pinned below).
    for (const [model] of MODELS.filter(([, name]) => name === "default"))
      for (const tools of [undefined, TOOLS]) {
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

  test("GPT's profile says the rules in their GPT form, the shared one in the default form", () => {
    // GPT's says its own sections (harness-profile-gpt.test.ts holds them); every other line is the
    // GPT form's.
    const { sections: _own, ...gpt } = harnessProfile("gpt").prompt;
    expect({
      ...gpt,
      afterHowToWork: GPT_PROMPT_FORM.afterHowToWork,
    }).toEqual(GPT_PROMPT_FORM);
    expect(harnessProfile("default").prompt).toEqual(DEFAULT_PROMPT_FORM);
    for (const name of HARNESS_PROFILES)
      expect(harnessProfile(name).name).toBe(name);
  });
});

/**
 * CLAUDE'S OWN WORDS (harness-profile/claude-rules.ts). A built-in Bot on Claude is told how to work,
 * asking, grounding, sources and replies in Claude's own words, leaner, with what Anthropic says
 * Claude Opus 5.5 does by default left out; every other section, and every other model and connected
 * Bot, keeps the shared text. Pinned word for word, as the shared rules are (bot-prompt-rendered).
 */
describe("Claude's profile", () => {
  const claude = harnessProfile("claude").prompt;
  const rules = (form?: PromptForm, brought = false) =>
    workingGuidance({
      untrusted: "x",
      tools: TOOLS,
      brought,
      ...(form ? { form } : {}),
    });
  const tagOf = (text: string) => /^<([a-z_]+)>/.exec(text)?.[1];

  test("says only its own sections differently, in the same order as the shared rules", () => {
    const shared = rules();
    const own = rules(claude);
    expect(own.map(tagOf)).toEqual(shared.map(tagOf));
    const differ = own
      .filter((text, at) => text !== shared[at])
      .map((text) => tagOf(text));
    expect(differ).toEqual(Object.keys(claude.sections ?? {}));
  });

  test("never reaches a connected Bot: the shared text with no form, and a brought Bot's own asking", () => {
    for (const model of ["claude-opus-5-5", "claude-sonnet-5-5"])
      expect(workingGuidance({ untrusted: "x", tools: TOOLS, model })).toEqual(
        rules(),
      );
    const asking = (texts: string[]) =>
      texts.find((text) => tagOf(text) === "asking");
    expect(asking(rules(claude, true))).toBe(asking(rules(undefined, true)));
  });

  /*
   * Anthropic: "If your prompt contains explicit verification instructions ... remove them"; "Avoid
   * instructing re-checks it already performs"; remove "instructions that tell Claude to think
   * carefully before answering" (Prompting Claude Opus 5 and 5.5, read 18 Dec 2026).
   */
  test("asks for no deliberation or re-check Claude does by default", () => {
    const text = rules(claude).join("\n\n");
    for (const line of [
      /note what you need and what you already hold/i,
      /read every result before answering/i,
      /read it once against your sources/i,
      /read your last paragraph/i,
      /double-check|re-verify|think carefully/i,
    ])
      expect([line.source, line.test(text)]).toEqual([line.source, false]);
  });

  /*
   * What only the person knows or decides (a salary, a start date) is asked for once, before the
   * draft, never left as a blank in it: Opus 5 "completes full tasks rather than leaving stubs or
   * placeholders" and Anthropic's guidance is "Never use placeholders or guess missing parameters"
   * (Prompting Claude Opus 5; Prompting best practices; read 18 Dec 2026). The shared text told
   * Claude to leave a marked gap in a draft, and Claude drafted offer letters full of them.
   */
  test("never tells Claude to stand a placeholder in for what only the person can say", () => {
    const text = rules(claude).join("\n\n");
    for (const line of [/leave a placeholder/i, /as a marked gap/i])
      expect([line.source, line.test(text)]).toEqual([line.source, false]);
  });

  test("is at least a sixth shorter than the shared rules", () => {
    const size = (texts: string[]) => texts.join("\n\n").length;
    expect(size(rules(claude))).toBeLessThan(size(rules()) * (5 / 6));
  });

  test("says each of its sections word for word", () => {
    expect(claude.sections).toMatchSnapshot();
  });
});
