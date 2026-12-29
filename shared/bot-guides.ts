/**
 * GUIDES A BOT READS WHEN IT NEEDS THEM, instead of carrying them in every call.
 *
 * Each is a part of the Bot prompt that only some tasks use: how to act on a web page, how to make
 * and change an artifact, what a document or spreadsheet looks like. They rode in every call of every
 * run; now a run carries one line saying where each is, and `read_guide` answers with it, word for
 * word what it was. This is the leaders' progressive disclosure:
 * - Anthropic Agent Skills: a skill's name and description are "always loaded" (about 100 tokens),
 *   its body loads "when triggered" (platform.claude.com/docs/en/agents-and-tools/agent-skills/overview).
 * - ChatGPT and Codex skills start from each skill's name and description and load the instructions
 *   when used (help.openai.com/en/articles/20001066-skills-in-chatgpt); Gemini CLI loads a skill with
 *   `activate_skill` (geminicli.com/docs/tools/activate-skill).
 * Read 11-12 Dec 2026.
 *
 * EVERY BOT GETS THEM: the server answers `read_guide` for a built-in Bot, a Bot on an engine and a
 * Bot connected over AG-UI alike, as it answers every OpenBot tool.
 */
import { ARTIFACT_MAKING_LINES, fileLines } from "./bot-prompt/artifacts";
import { ACTING_LINES } from "./bot-prompt/computer";
import { DOCUMENT_LINES } from "./bot-prompt/documents";
import { asParagraphs } from "./bot-prompt/format";
import { PAGE_API_GUIDE } from "./artifacts/page-api-guide";
import { HTML_DESIGN_GUIDE } from "./html-design-guide";
import { READ_GUIDE_TOOL } from "./read-guide";

export { READ_GUIDE_TOOL };

export type GuideTopic = "computer" | "artifacts" | "documents" | "html";

/** One guide: what the tool's description says it is for, and its text. */
type Guide = { when: string; text: (run: { computer: boolean }) => string };

export const GUIDES: Readonly<Record<GuideTopic, Guide>> = Object.freeze({
  computer: {
    // Not for files or commands: their tools say how (`ACTING_POINTER_LINES` in bot-prompt/computer.ts).
    when: "before you fill in, click or type on a web page in your computer's browser, sign someone in, or hand your browser to the person; not for opening or reading a page, running a command or using your workspace files",
    text: () => asParagraphs(ACTING_LINES),
  },
  artifacts: {
    when: "before you make or change an artifact (a document, deck, sheet, dashboard, diagram or page), or export one as a file",
    text: (run) =>
      [
        asParagraphs([
          ...ARTIFACT_MAKING_LINES,
          "",
          ...fileLines(run.computer),
        ]),
        PAGE_API_GUIDE,
      ].join("\n\n"),
  },
  documents: {
    when: "before you build or change a document, deck or spreadsheet, in an app, as an artifact or on your computer",
    text: () => asParagraphs(DOCUMENT_LINES),
  },
  html: {
    when: "before you draw an interface as sandboxed HTML (generateSandboxedUi or HtmlView), never for render_ui",
    text: () => HTML_DESIGN_GUIDE,
  },
});

export const GUIDE_TOPICS = Object.keys(GUIDES) as GuideTopic[];

/** The tool's description: what each guide is for, one line each. */
export const READ_GUIDE_DESCRIPTION = [
  "Read one of OpenBot's guides on how to do a kind of work, when you are about to do it. Read each at most once per conversation, then follow it. The guides:",
  ...GUIDE_TOPICS.map((topic) => `- ${topic}: ${GUIDES[topic].when}.`),
].join("\n");

/**
 * The guide's text for a topic, or the refusal that names the topics there are: the valid values in
 * the error, not in the prompt (Ben Taylor's Onboarding finding, and a tool error any model reads).
 */
export function readGuide(
  topic: unknown,
  run: { computer: boolean },
): { text: string; isError: boolean } {
  if (typeof topic === "string" && Object.hasOwn(GUIDES, topic))
    return { text: GUIDES[topic as GuideTopic].text(run), isError: false };
  return {
    text: `There is no guide called "${String(topic)}". The guides are: ${GUIDE_TOPICS.join(", ")}.`,
    isError: true,
  };
}
