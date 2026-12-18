/**
 * What a built-in Bot on GPT is told beyond the GPT form (shared/harness-profile/gpt.ts), and that
 * nobody else is told it.
 *
 * Three kinds of miss on GPT-6.2 Sol, each a rule here: it held back a delivery the person had
 * cleared when one input was missing, and asked again; it stopped looking at the first answer on
 * research and gave a count without the items; and asked to fix what broke a rule, it rewrote lines
 * that broke none. The wording is what is under test: these are the lines the model reads.
 */
import { describe, expect, test } from "bun:test";
import { workingGuidance } from "../bot-prompt";
import { GPT_PROMPT_FORM, promptFormFor } from "../bot-prompt/prompt-form";
import { harnessProfile } from "../harness-profile/profiles";

const builtInOnGpt = workingGuidance({
  untrusted: "x",
  form: harnessProfile("gpt").prompt,
});

/** The body of one `<tag>` section of a rendered prompt, or undefined. */
function section(prompt: readonly string[], tag: string): string | undefined {
  const block = prompt.find((part) => part.startsWith(`<${tag}>\n`));
  return block?.slice(tag.length + 3, -(tag.length + 4)).replace(/\s+/g, " ");
}

const tags = (prompt: readonly string[]) =>
  prompt.map((part) => /^<([a-z_]+)>/.exec(part)?.[1]);

describe("a built-in Bot on GPT", () => {
  test("is told how to finish a job straight after how to gather context, before when to ask", () => {
    expect(tags(builtInOnGpt).slice(0, 4)).toEqual([
      "how_to_work",
      "context_gathering",
      "task_completion",
      "asking",
    ]);
  });

  test("carries a cleared step through, delivers with the gap named, and decides from its records", () => {
    const rules = section(builtInOnGpt, "task_completion");
    expect(rules).toContain(
      "Never end on a plan, an offer, or a question about a step you are already cleared to take: take it.",
    );
    expect(rules).toContain("do it, and do not ask them again whether to.");
    expect(rules).toContain("mark the result provisional where it lands");
    expect(rules).toContain("name what is missing and why");
    expect(rules).toContain(
      "Ask only for the smallest missing fact, and only when nothing can move without it.",
    );
    expect(rules).toContain(
      "Before you ask which item someone meant, check the records you hold",
    );
  });

  test("changes only what breaks the rule it was given, and leaves the rest as found", () => {
    expect(section(builtInOnGpt, "task_completion")).toContain(
      "change only what breaks that rule or what was asked, and leave every other line, word and value as you found it",
    );
  });

  test("stops at the top results only for a lookup, reads several sources for research, and names every item of a set", () => {
    const gathering = section(builtInOnGpt, "context_gathering") ?? "";
    // The GPT form's unscoped stop is gone: it stops early only on a fact, a status or one record.
    expect(gathering).not.toContain("stop looking as soon as you can answer");
    expect(gathering).toContain(
      "A fact, a status or one record in the person's own apps: read the top results, and stop as soon as they answer it.",
    );
    expect(gathering).toContain("read several independent sources");
    expect(gathering).toContain("say where the sources disagree");
    expect(gathering).toContain(
      "name each one in your answer with what puts it in the set",
    );
    expect(gathering).toContain("never only a count");
    // The less eager rules stay.
    expect(gathering).toContain(
      "Never look again only to reword, add examples or back a detail the answer does not need",
    );
    expect(gathering).toContain("do not open each record again to read it");
  });
});

describe("nobody else is told it", () => {
  test("a connected Bot on a GPT model this deployment chose is told the GPT form, as before", () => {
    const connected = workingGuidance({ untrusted: "x", model: "gpt-6.2-sol" });
    expect(promptFormFor("gpt-6.2-sol")).toBe(GPT_PROMPT_FORM);
    expect(tags(connected)).not.toContain("task_completion");
    expect(section(connected, "context_gathering")).toContain(
      "stop looking as soon as you can answer",
    );
  });

  test("Claude's profile and the shared one get no such section", () => {
    for (const name of ["claude", "default"] as const)
      expect(
        tags(
          workingGuidance({
            untrusted: "x",
            form: harnessProfile(name).prompt,
          }),
        ),
      ).not.toContain("task_completion");
  });
});
