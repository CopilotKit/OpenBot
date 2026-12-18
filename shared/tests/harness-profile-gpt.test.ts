/**
 * What a built-in Bot on GPT is told beyond the GPT form (shared/harness-profile/gpt-rules.ts), that
 * no two of its sections say opposite things, and that nobody else is told it.
 *
 * Round 1: three kinds of miss on GPT-6.2 Sol, each a rule here: it held back a delivery the person
 * had cleared when one input was missing, and asked again; it stopped looking at the first answer on
 * research and gave a count without the items; and asked to fix what broke a rule, it rewrote lines
 * that broke none.
 *
 * Round 2: those rules reached the model, but shared sections said later told it the opposite (still
 * ask, call it "unconfirmed", the chat carries on by itself after a connect card), and GPT follows the
 * later instruction. Round 1's test only looked for its own new lines, so it passed with the
 * contradictions in place. The subject test below reads every section of the rendered rules and
 * fails when a rule on one subject shows up anywhere but that subject's one owner. Run against round
 * 1's rules, it fails on five of the six subjects. The sixth, the connect card, was contradicted from
 * outside the rules (the card's own answer says the conversation carries on by itself), so its owner
 * now says what that means, held by the line test below.
 *
 * The wording is what is under test: these are the lines the model reads.
 */
import { describe, expect, test } from "bun:test";
import { workingGuidance } from "../bot-prompt";
import { GPT_PROMPT_FORM, promptFormFor } from "../bot-prompt/prompt-form";
import { GPT_RULE_SUBJECTS } from "../harness-profile/gpt-rules";
import { harnessProfile } from "../harness-profile/profiles";

/** Every tool that turns on a section said per run, so every section a GPT Bot can be told is here. */
const EVERY_SECTION_TOOLS = [
  { name: "artifact_create" },
  { name: "send_file" },
  { name: "computer_send_file" },
  { name: "run_subagent" },
  { name: "update_my_settings" },
];

const builtInOnGpt = workingGuidance({
  untrusted: "x",
  form: harnessProfile("gpt").prompt,
  tools: EVERY_SECTION_TOOLS,
});

const tagOf = (part: string) => /^<([a-z_]+)>/.exec(part)?.[1];

/** The body of one `<tag>` section of a rendered prompt, or undefined. */
function section(prompt: readonly string[], tag: string): string | undefined {
  const block = prompt.find((part) => tagOf(part) === tag);
  return block?.slice(tag.length + 3, -(tag.length + 4)).replace(/\s+/g, " ");
}

/** Each section of `prompt` that carries a marker of `subject`, with the words it matched. */
function sectionsSpeakingTo(
  prompt: readonly string[],
  markers: readonly RegExp[],
): string[] {
  const found: string[] = [];
  for (const part of prompt) {
    const text = part.replace(/\s+/g, " ");
    for (const marker of markers) {
      const match = marker.exec(text);
      if (match) found.push(`${tagOf(part)}: "${match[0]}"`);
    }
  }
  return found;
}

describe("a built-in Bot on GPT is told each rule once", () => {
  test("every subject is said in its one owner section, and no other section speaks to it", () => {
    // Every subject is read before failing, so a red run names each one that breaks.
    const found = GPT_RULE_SUBJECTS.map(({ subject, owner, markers }) => {
      const speaking = sectionsSpeakingTo(builtInOnGpt, markers);
      const elsewhere = speaking.filter((hit) => !hit.startsWith(`${owner}:`));
      return { subject, elsewhere, saidByOwner: speaking.length > 0 };
    });
    expect(found).toEqual(
      GPT_RULE_SUBJECTS.map(({ subject }) => ({
        subject,
        elsewhere: [],
        saidByOwner: true,
      })),
    );
  });

  test("the owners are sections it is told, in the order a later one cannot undo", () => {
    const tags = builtInOnGpt.map(tagOf);
    expect(tags.slice(0, 4)).toEqual([
      "how_to_work",
      "context_gathering",
      "task_completion",
      "asking",
    ]);
    for (const { owner } of GPT_RULE_SUBJECTS) expect(tags).toContain(owner);
  });
});

describe("what each owner says", () => {
  test("asking: what was asked for or said yes to is cleared, taken with its gap named, and never asked about again", () => {
    const asking = section(builtInOnGpt, "asking");
    expect(asking).toContain(
      "What the person asks for is cleared by their asking",
    );
    expect(asking).toContain("post it anyway");
    expect(asking).toContain(
      "Take a cleared step, with any gap named in it, and never ask about it again.",
    );
    expect(asking).toContain("check your records first");
    // The shared text's "a change that reaches other people is still asked" is gone.
    expect(asking).not.toMatch(/reaches other people/);
  });

  test("task completion: a gap is marked provisional and named, never held back; the whole thing is delivered", () => {
    const rules = section(builtInOnGpt, "task_completion");
    expect(rules).toContain(
      "never end on a plan, an offer or a question about a step you are cleared to take",
    );
    expect(rules).toContain(
      "never stop at a first copy, an outline or a sample to check in",
    );
    expect(rules).toContain("is a gap, never a reason to hold the work back");
    expect(rules).toContain("mark the result provisional where it lands");
    expect(rules).toContain("name what is missing and why");
    expect(rules).toContain(
      "change only what breaks it or was asked, and leave every other line, word and value as you found it",
    );
  });

  /*
   * OpenAI's GPT-6.2 guide: "Before ending a turn or calling your work complete, check that your
   * work fully satisfies what the user asked for"; its prompting guide: "Inspect layout, clipping,
   * spacing, missing content" (read 18 Dec 2026).
   */
  test("task completion: the deliverable is checked against the request before the final message", () => {
    const rules = section(builtInOnGpt, "task_completion") ?? "";
    expect(rules).toContain(
      "Before your final message, check what you hand over against the request",
    );
    expect(rules).toContain(
      "tick off each part the request names, one by one (each section, each period of 'for each month', each item of a set)",
    );
    expect(rules).toContain("nothing is cut off");
    expect(rules).toContain("formatting renders where it lands");
    expect(rules).toContain("read it back from the app to check");
  });

  test("replies: a set is answered with every item named, never a count alone", () => {
    const replies = section(builtInOnGpt, "replies");
    expect(replies).toContain(
      "is answered with every item in it named, with what puts it there, and the count",
    );
    expect(replies).toContain("Never a count or a stat tile alone");
  });

  /*
   * Beyond the leaders. Asked which tasks were behind on a tracker whose own status said "Past due"
   * on 12 rows, GPT-6.2 Sol listed them, then gave "7 are behind" on its own reading of a revised date
   * (3 of 3 live runs); asked to sort, it placed items that fit two groups without a word (3 of 3);
   * asked for an offer letter with the salary and start date nowhere in the person's apps, it saved
   * one full of blanks (3 of 3). OpenAI's GPT-6.2 guide: "Make sure that you have accounted for every
   * part of the user's request"; its 5.6 guide: "label inference separately from directly supported
   * facts" and "ask for the smallest missing field"; Anthropic: "Never use placeholders or guess
   * missing parameters" (read 18 Dec 2026).
   */
  test("replies: the verdict names the set its evidence holds, a view of its own goes beside it, and an item fitting two groups is named", () => {
    const replies = section(builtInOnGpt, "replies");
    expect(replies).toContain(
      "Their word, and the status the source itself records, say what is in the set, never a category of your own",
    );
    expect(replies).toContain(
      "your verdict names exactly the items your evidence put there, never a smaller or different set ('these are carryover, not behind')",
    );
    expect(replies).toContain("a view of your own goes in a note after it");
    expect(replies).toContain(
      "Asked to sort or group items, end with a line naming each item that fits two groups, where you put it and the other it fits.",
    );
  });

  test("replies: a finished job ends without a question nothing waits on", () => {
    expect(section(builtInOnGpt, "replies")).toContain(
      "offer more work, or end on a question nothing waits on",
    );
  });

  test("task completion: what only the person can say is no gap, asked for once, all together, before the draft, never a placeholder", () => {
    const rules = section(builtInOnGpt, "task_completion");
    expect(rules).toContain(
      "A value only they can say that a draft or a step needs (a salary, a start date",
    );
    expect(rules).toContain(
      "is no gap. Look for it in their apps; if it is still missing, ask for all such values in one short message and end your turn there, before you write or act: never a draft with them left out, blank, a placeholder or a guess.",
    );
    expect(rules).toContain(
      "If they said to just draft it, draft, and list in your reply each value left out.",
    );
    // The gap rule is about a source it could not reach, never such a value.
    expect(rules).toContain(
      "A source you could not find or read (a file, a record, a page)",
    );
    // And asking's best-fit rule for a draft picks a source, never stands in for such a value.
    expect(section(builtInOnGpt, "asking")).toContain(
      "That is for a source or a reading, never for a value the work needs from them.",
    );
  });

  test("how to work: a connect card never ends the turn; the rest of the job is finished beside it", () => {
    const work = section(builtInOnGpt, "how_to_work");
    expect(work).toContain("The card never ends your turn");
    expect(work).toContain(
      "finish every part of the job that does not need that app, and name the part that waits on it",
    );
  });

  test("sources: never its own earlier output as evidence", () => {
    const sources = section(builtInOnGpt, "sources");
    expect(sources).toContain("never cite something you made yourself");
    expect(sources).toContain("unless the person asked about that very thing");
    expect(sources).toContain("say where");
  });

  test("context gathering: stops early only on a lookup, reads several sources for research and a whole set", () => {
    const gathering = section(builtInOnGpt, "context_gathering") ?? "";
    expect(gathering).not.toContain("stop looking as soon as you can answer");
    expect(gathering).toContain(
      "For a fact, a status or one record of theirs, stop as soon as the top results answer it.",
    );
    expect(gathering).toContain("read several independent sources");
    expect(gathering).toContain("read the whole set");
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
    expect(connected.map(tagOf)).not.toContain("task_completion");
    expect(section(connected, "context_gathering")).toContain(
      "stop looking as soon as you can answer",
    );
  });

  test("a connected Bot's own asking stays the shared one", () => {
    const brought = (form?: typeof GPT_PROMPT_FORM) =>
      section(
        workingGuidance({
          untrusted: "x",
          brought: true,
          ...(form ? { form } : {}),
        }),
        "asking",
      );
    expect(brought(harnessProfile("gpt").prompt)).toBe(brought());
  });

  test("Claude's profile and the shared one get none of GPT's sections", () => {
    for (const name of ["claude", "default"] as const) {
      const rules = workingGuidance({
        untrusted: "x",
        form: harnessProfile(name).prompt,
      }).join("\n");
      expect(rules).not.toContain("<task_completion>");
      expect(rules).not.toContain("never cite something you made yourself");
    }
  });
});
