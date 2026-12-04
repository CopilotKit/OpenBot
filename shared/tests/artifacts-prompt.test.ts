import { describe, expect, test } from "bun:test";
import { PAGE_API_GUIDE } from "../artifacts/page-api-guide";
import { ARTIFACT_TOOLS } from "../artifacts/tools";
import {
  artifactsGuidance,
  COMPONENT_GUIDANCE,
  computerGuidance,
  workingGuidance,
} from "../bot-prompt";

/** One sentence can span a source line break, which is not a fact about what the Bot is told. */
const flat = (text: string) => text.toLowerCase().replace(/\s+/g, " ");

const ARTIFACT_RUN = ARTIFACT_TOOLS.map((name) => ({ name }));
const COMPUTER_RUN = [
  { name: "computer_run_command" },
  { name: "computer_send_file" },
];
const COMPUTER_SEND_ONLY = [{ name: "computer_send_file" }];

describe("artifacts first", () => {
  test("a run that holds the artifact tools is told to deliver substantial work as an artifact", () => {
    const said = flat(artifactsGuidance(ARTIFACT_RUN).join(" "));
    expect(said).toStartWith("<artifacts>");
    expect(said).toContain("deliver substantial work as an artifact");
    expect(said).toContain("artifact_create");
    // Short answers stay in the reply, with the tie-breaker.
    expect(said).toContain("short answers stay in your reply");
    expect(said).toContain("want to keep it or pass it on");
    // Typed kinds first, one artifact per piece of work, changed in place, small changes by edit.
    expect(said).toContain("prefer a typed kind");
    expect(said).toContain("one artifact per piece of work");
    expect(said).toContain("never make a second one for the same work");
    expect(said).toContain("use artifact_edit for a small change");
    expect(said).toContain("artifact_patch");
    expect(said).toContain("artifact_rewrite only when most of it changes");
    expect(said).toContain(
      "read it again and make your change on the current version",
    );
    // OpenBot's design by default, the person's when they name one.
    expect(said).toContain("look like openbot by default");
    expect(said).toContain("shadcn");
    expect(said).toContain("openbot's own icons");
    expect(said).toContain("imported from @openbot/ui");
    expect(said).not.toContain("tabler");
    expect(said).toContain("use theirs instead");
    // A real file only when asked for, through export.
    expect(said).toContain(
      "make a real file, such as a .pptx, .docx, .xlsx or .pdf, only when the person asks for a file",
    );
    expect(said).toContain("artifact_export");
  });

  test("a run that holds the artifact tools is told what a page can ask its viewer for, word for word", () => {
    const said = artifactsGuidance(ARTIFACT_RUN).join(" ");
    expect(said).toContain(PAGE_API_GUIDE);
    expect(said).toContain("window.openbot.use(name)");
    // A run that only sends files makes no pages, and is told none of it.
    expect(artifactsGuidance(COMPUTER_SEND_ONLY).join(" ")).not.toContain(
      "window.openbot",
    );
  });

  test("a run with no computer is never told to build a file on one", () => {
    const said = flat(artifactsGuidance(ARTIFACT_RUN).join(" "));
    expect(said).not.toContain("on your computer");
    expect(said).not.toContain("computer_send_file");
    const withComputer = flat(
      artifactsGuidance([...ARTIFACT_RUN, ...COMPUTER_RUN]).join(" "),
    );
    expect(withComputer).toContain(
      "build what an export can't make on your computer",
    );
  });

  test("a run that holds neither tool is told nothing", () => {
    expect(artifactsGuidance([])).toEqual([]);
    expect(artifactsGuidance([{ name: "search_web" }])).toEqual([]);
  });

  /*
   * THE PARITY FIX. Sending a file made on the computer was said only in the computer section, which
   * only a built-in Bot is given, so a connected Bot holding the same `computer_send_file` never
   * heard it. It is said now wherever the tool is held, and no longer in the computer section.
   */
  test("sending a file from the computer is told to every Bot that holds the tool, not only a built-in one", () => {
    const sendOnly = flat(
      artifactsGuidance([{ name: "computer_send_file" }]).join(" "),
    );
    expect(sendOnly).toContain("call computer_send_file with its path");
    expect(sendOnly).not.toContain("artifact_create");
    for (const search of [true, false])
      expect(flat(computerGuidance({ search }))).not.toContain(
        "computer_send_file",
      );
  });

  /*
   * A customer's connected Bot works on its own machine, with no OpenBot computer. It made a report
   * there and told the person to pick it up from a path. Every Bot holds `send_file`, and every Bot
   * that holds it is told to send a file it made with its contents, never to point at a path.
   */
  test("a Bot with no OpenBot computer is told to send what it made with send_file, never to point at a path", () => {
    const said = flat(artifactsGuidance([{ name: "send_file" }]).join(" "));
    expect(said).toStartWith("<artifacts>");
    expect(said).toContain("call send_file with its name and contents");
    expect(said).toContain("never tell them to pick a file up from a path");
    expect(said).not.toContain("computer_send_file");
    // With the computer too, both are said: the path for its workspace, the contents for the rest.
    const both = flat(
      artifactsGuidance([
        { name: "computer_send_file" },
        { name: "send_file" },
      ]).join(" "),
    );
    expect(both).toContain("call computer_send_file with its path");
    expect(both).toContain("call send_file with its name and contents");
  });

  test("the working rules carry the section after how to answer, for the run's tools", () => {
    for (const brought of [false, true]) {
      const sections = workingGuidance({
        brought,
        untrusted: "Untrusted.",
        tools: ARTIFACT_RUN,
      });
      expect(sections.map((section) => /^<(\w+)>/.exec(section)?.[1])).toEqual([
        "how_to_work",
        "asking",
        "sources",
        "answer_format",
        "artifacts",
        "replies",
        "documents",
        "subagents",
        "untrusted_content",
      ]);
      // Said once.
      expect(
        flat(sections.join(" ")).split(
          "deliver substantial work as an artifact",
        ).length - 1,
      ).toBe(1);
    }
  });

  /*
   * THE MARKDOWN LINE. "When in doubt, answer in Markdown" sat beside the artifact rule and read as
   * the opposite of it. It is about components, and says so: it now says only when a component
   * helps, and nothing about Markdown at all.
   */
  test("the rule about components no longer reads as a rule against artifacts", () => {
    const said = flat(COMPONENT_GUIDANCE);
    expect(said).not.toContain("markdown");
    expect(said).not.toContain("artifact");
    expect(said).toStartWith(
      "when a component or an interface from your tools",
    );
  });
});
