/**
 * Where an answer goes, as every Bot is told it: one rule in every text the model reads about it.
 *
 * THE RULE (12 Dec 2026, David's choice, decision D-3 of the Claude Code parity plan). An answer to
 * what the person asked, research and analysis included, is given in the conversation, once, however
 * long. An artifact is made when they ask to keep, save or share something, ask for a document or a
 * website, or ask for something significant and self-contained to be written or made: Claude's own
 * rule (support.claude.com/en/articles/9487310, read 12 Dec 2026). ChatGPT's canvas is trained to
 * open for writing and code and not to "over-trigger" for general questions
 * (openai.com/index/introducing-canvas, help.openai.com/en/articles/9930697, read 12 Dec 2026). The
 * side canvas is a place to draw, not a default: it is used when the person asks for the answer on
 * the side, or the Bot's own instructions say to.
 *
 * WHY THIS TEST. D-3 changed the artifacts section and artifact_create's description, but the canvas
 * target's description still said "Every data analysis goes here" and the native UI guidance still
 * sent "an analysis or dashboard with several views" there. Both travel to every Bot over AG-UI (the
 * guide in the run's context, and the `target` parameter of `render_ui`), so on staging candidate 5
 * PX-53 ("what's behind on the roadmap?") went to a canvas nobody asked for, on GPT and on Claude, and
 * drawing it took about four of the Claude run's seven minutes. One section was fixed and a sibling
 * text kept the old rule. This reads every text the model is given about where an answer goes, and
 * fails when any of them sends research or a larger answer to an artifact or the canvas by default.
 *
 * NOT HERE: a Bot template's own instructions (`shared/bot-templates/`). A Bot made from the business
 * intelligence or status template is one the person chose for its canvas dashboard; its
 * instructions are the person's ask, as Claude follows a project's instructions over its defaults.
 */
import { describe, expect, test } from "bun:test";
import {
  ARTIFACT_CREATE_TOOL,
  ARTIFACT_TOOL_DESCRIPTIONS,
} from "../artifacts/tools";
import { GUIDE_TOPICS, GUIDES, READ_GUIDE_DESCRIPTION } from "../bot-guides";
import * as botPrompt from "../bot-prompt";
import { artifactsGuidance, workingGuidance } from "../bot-prompt";
import * as nativeUi from "../native-ui-guidance";
import { SEND_FILE_TOOL } from "../send-file";

const ALL_TOOLS = [
  ARTIFACT_CREATE_TOOL,
  SEND_FILE_TOOL,
  "computer_run_command",
  "mcp__openbot-settings__update_my_settings",
].map((name) => ({ name }));

/** Every text the model reads that can say where an answer goes, by name. */
function modelTexts(): [string, string][] {
  const texts: [string, string][] = [];
  for (const [name, value] of Object.entries(botPrompt))
    if (typeof value === "string") texts.push([`bot prompt ${name}`, value]);
  texts.push(["artifacts section", artifactsGuidance(ALL_TOOLS)]);
  for (const brought of [false, true])
    texts.push([
      `working rules, ${brought ? "connected" : "built-in"} Bot`,
      workingGuidance({ brought, untrusted: "", tools: ALL_TOOLS }),
    ]);
  for (const [name, description] of Object.entries(ARTIFACT_TOOL_DESCRIPTIONS))
    texts.push([`tool ${name}`, description]);
  texts.push(["tool read_guide", READ_GUIDE_DESCRIPTION]);
  for (const topic of GUIDE_TOPICS)
    for (const computer of [false, true])
      texts.push([`guide ${topic}`, GUIDES[topic].text({ computer })]);
  for (const [name, value] of Object.entries(nativeUi))
    if (typeof value === "string") texts.push([`native UI ${name}`, value]);
  return texts;
}

/**
 * The ways a text has sent research or a larger answer somewhere other than the conversation by
 * default. Each one is a wording that shipped: Sam's "larger or more complex" rule, the canvas's
 * "Every data analysis goes here", and "several views" pointed at the canvas or an artifact.
 */
const DEFAULT_ELSEWHERE: RegExp[] = [
  /every (data )?analysis goes/i,
  /larger or more complex/i,
  /make one by default/i,
  /several views[^.]{0,100}(canvas|artifact|drawn there)/i,
  /(an analysis|analyses|research|a dashboard)[^.]{0,40}\b(goes|go|is drawn|are drawn|belongs)\s+(there|in (the|an|a) (side )?(canvas|artifact))/i,
  /(an analysis|research)[^.]{0,30}\bis an artifact/i,
];

describe("where an answer goes, in everything the model reads", () => {
  test("no text sends research or a larger answer to an artifact or the canvas by default", () => {
    const found = modelTexts().flatMap(([name, text]) =>
      DEFAULT_ELSEWHERE.flatMap((pattern) => {
        const hit = pattern.exec(text);
        return hit ? [`${name}: "${hit[0]}"`] : [];
      }),
    );
    expect(found).toEqual([]);
  });

  test("the canvas is used only when the person asks for it or the Bot's instructions say to", () => {
    const canvas = nativeUi.CANVAS_DESCRIPTION;
    expect(canvas).toContain("only when the person asks");
    expect(canvas).toContain("research and analysis included");
    expect(canvas).toContain('goes in "chat"');
  });

  test("the guidance every run carries draws research here, and sends the canvas to its description", () => {
    const when = nativeUi.NATIVE_UI_WHEN;
    expect(when).toContain(
      "Draw an answer here in this conversation, research and analysis included",
    );
    expect(when).toContain("only when the person asks");
  });

  /*
   * DRAWING IS THE DEFAULT FOR AN ANSWER WITH A SHAPE (14 Dec 2026, David). Three texts say when to
   * draw: the rule about components every Bot gets, the artifacts section's quick line, and the
   * native catalog's guidance that rides over AG-UI. When one said "draw when clearer, otherwise
   * text" and another "draw whenever a component fits", models took the text default. Each says the
   * flip now, and no text the model reads keeps the old default.
   */
  test("every text that says when to draw makes drawing the default for an answer with a shape", () => {
    const said = [
      botPrompt.COMPONENT_GUIDANCE,
      artifactsGuidance(ALL_TOOLS).join("\n"),
      nativeUi.NATIVE_UI_WHEN,
    ];
    for (const text of said) expect(text).toMatch(/\bhas a shape\b/);
    const TEXT_DEFAULT = [
      /clearer or more useful than text/i,
      /otherwise answer in text/i,
      /whenever an interface helps/i,
      /choose the presentation that makes the answer clearer/i,
      /whenever a component or interface from your tools fits/i,
    ];
    const found = modelTexts().flatMap(([name, text]) =>
      TEXT_DEFAULT.flatMap((pattern) => {
        const hit = pattern.exec(text);
        return hit ? [`${name}: "${hit[0]}"`] : [];
      }),
    );
    expect(found).toEqual([]);
  });

  test("artifact_create says research is answered in the conversation", () => {
    expect(ARTIFACT_TOOL_DESCRIPTIONS[ARTIFACT_CREATE_TOOL]).toContain(
      "research and analysis included, however long: give that in the conversation, once",
    );
  });
});
