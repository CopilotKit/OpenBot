import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { EXAMPLE_DASHBOARD } from "../artifacts/examples";
import { parseArtifactContent } from "../artifacts/kinds";
import { PAGE_API_GUIDE } from "../artifacts/page-api-guide";
import {
  ARTIFACT_TOOL_DESCRIPTIONS,
  ARTIFACT_TOOL_PARAMETERS,
  ARTIFACT_TOOLS,
} from "../artifacts/tools";
import {
  artifactsGuidance,
  COMPONENT_GUIDANCE,
  computerGuidance,
  workingGuidance,
} from "../bot-prompt";
import { readGuide } from "../bot-guides";

/** One sentence can span a source line break, which is not a fact about what the Bot is told. */
const flat = (text: string) => text.toLowerCase().replace(/\s+/g, " ");

const ARTIFACT_RUN = ARTIFACT_TOOLS.map((name) => ({ name }));
const COMPUTER_RUN = [
  { name: "computer_run_command" },
  { name: "computer_send_file" },
];
const COMPUTER_SEND_ONLY = [{ name: "computer_send_file" }];

/**
 * What a run that holds the artifact tools is told: its section in every call, and the artifacts
 * guide it reads with `read_guide` before it makes or changes one (bot-guides.ts), which carries
 * word for word what used to ride in every call.
 */
function told(tools: readonly { name: string }[]): string {
  const section = artifactsGuidance(tools).join(" ");
  if (!tools.some((tool) => tool.name === "artifact_create")) return section;
  const computer = tools.some((tool) => tool.name === "computer_run_command");
  return `${section} ${readGuide("artifacts", { computer }).text}`;
}

describe("artifacts first", () => {
  test("where an answer goes rides in every call; how to make one is read when it is made", () => {
    const section = flat(artifactsGuidance(ARTIFACT_RUN).join(" "));
    expect(section).toContain("decide where an answer goes");
    expect(section).toContain("read_guide('artifacts')");
    expect(section).not.toContain("prefer a typed kind");
    expect(section).not.toContain("window.openbot");
    expect(flat(readGuide("artifacts", { computer: false }).text)).toContain(
      "prefer a typed kind",
    );
  });

  test("a run that holds the artifact tools is told where an answer goes", () => {
    const said = flat(told(ARTIFACT_RUN));
    expect(said).toStartWith("<artifacts>");
    expect(said).toContain("decide where an answer goes");
    expect(said).toContain("artifact_create");
    /*
     * Claude's rule (David, 12 Dec 2026, decision D-3): what the person wanted found out or worked
     * out, research and analysis included, is answered here, once, however long; "keep this" makes
     * it an artifact (support.claude.com/en/articles/9487310: significant and self-contained, likely
     * to be edited, reused or referred back to).
     */
    expect(said).toContain(
      "answer here in the conversation, once: a question, something they ask you to plan or work out, and what you found out or worked out for them, such as research, an analysis or a summary across many sources, however long it is",
    );
    // Planning is worked out here and drawn; a plan they ask you to write is a document (14 Dec
    // 2026: "plan the launch ... over the next four weeks" became a document on three models).
    expect(said).toContain("'write me a launch plan' is a document");
    expect(said).toContain(
      "'plan our launch' asks you to work it out, so answer it here and draw it",
    );
    // Drawn when it has a shape, as the rule about components says (14 Dec 2026).
    expect(said).toContain(
      "draw it when it has a shape, as the rule above says, and keep to text what is only words",
    );
    expect(said).toContain(
      "ask you to keep, save or share something you answered here, make it an artifact",
    );
    // An artifact only when asked to keep, save or share, for an asked-for document or website, or
    // for something significant and self-contained they ask for.
    expect(said).toContain(
      "make an artifact with artifact_create only when they ask to keep, save or share something, ask for a kind of artifact by name (a document, deck, dashboard, sheet, diagram or website), or ask you to write or make something significant and self-contained",
    );
    expect(said).toContain("never give the same answer twice");
    // Sam's larger-work default is gone.
    expect(said).not.toContain("larger or more complex");
    expect(said).not.toContain("analysis across many figures");
    // Writing they ask for is a document, however detailed the ask: a launch plan with three
    // launches, owners and goals fits one table, and went into the chat.
    expect(said).toContain(
      "writing they ask for, to keep, use or pass on, is a document, however short or detailed the ask, even when it fits in one table",
    );
    // Unclear where something to make or build goes: ask, with the two choices. Never for writing
    // they asked for: told only "make or build something they could keep", GPT-5.5 asked "here or
    // as a document?" of a launch plan it was asked to write (13 Dec 2026).
    expect(said).toContain(
      "ask only when neither rule above settles it: you are asked to make or build something they could use here or keep, it is not writing or a kind of artifact they named, and their words do not say where",
    );
    // Nor a kind of artifact they named: "Build me a dashboard of our sales pipeline" was asked about
    // on Opus and Sol when only "a document or a website" was named (14 Dec 2026).
    expect(said).toContain(
      "never ask where writing they asked for, or a kind of artifact they named, goes: make it",
    );
    expect(said).not.toContain(
      "when you are asked to make or build something they could use here or keep, and their words do not say where, ask them",
    );
    expect(said).toContain(
      "two choices: here in the conversation, or as an artifact",
    );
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
    // A look chosen for the subject, as Claude does (16 Dec 2026, David), the person's when they
    // name one; OpenBot's house style only when asked for. It said "artifacts look like OpenBot by
    // default", and every Bot's deck came out in the one house style.
    expect(said).not.toContain("look like openbot by default");
    expect(said).toContain(
      "give every artifact a look chosen for its subject, as a designer would, never one house style for everything",
    );
    expect(said).toContain(
      "when it is about a known brand or the person's own company, that brand's colours",
    );
    expect(said).toContain("use theirs instead of your own choice");
    expect(said).toContain(
      "set that look as its theme every time you make one",
    );
    expect(said).toContain("never light on light or dark on dark");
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
    const said = told(ARTIFACT_RUN);
    expect(said).toContain(PAGE_API_GUIDE);
    expect(said).toContain("window.openbot.use(name)");
    // A run that only sends files makes no pages, and is told none of it.
    expect(told(COMPUTER_SEND_ONLY)).not.toContain("window.openbot");
  });

  test("a run with no computer is never told to build a file on one", () => {
    const said = flat(told(ARTIFACT_RUN));
    expect(said).not.toContain("on your computer");
    expect(said).not.toContain("computer_send_file");
    const withComputer = flat(told([...ARTIFACT_RUN, ...COMPUTER_RUN]));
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
        tools: [...ARTIFACT_RUN, { name: "run_subagent" }],
      });
      expect(sections.map((section) => /^<(\w+)>/.exec(section)?.[1])).toEqual([
        "how_to_work",
        "asking",
        "grounding",
        "sources",
        "answer_format",
        "artifacts",
        "dates_and_state",
        "replies",
        "documents",
        "subagents",
        "untrusted_content",
      ]);
      // Said once.
      expect(
        flat(sections.join(" ")).split("decide where an answer goes").length -
          1,
      ).toBe(1);
    }
  });

  /*
   * MARK'S OMAKASE PLANNER. Asked to "plan an omakase dinner for eight ... Make me an interactive
   * dinner planner", a Bot made a page artifact on three models, four runs of four, because these
   * rules named a plan as an artifact, said "when unsure, make an artifact", and said a page was for
   * "something interactive", while the native generative UI guidance said an interactive answer is
   * drawn. Every place a Bot reads about artifacts now draws one line, and none of them names a kind
   * of work as a trigger.
   */
  test("no rule about artifacts reads a word in the request as an order for one", () => {
    const rules = flat(told(ARTIFACT_RUN)).replace(flat(PAGE_API_GUIDE), "");
    const create = flat(ARTIFACT_TOOL_DESCRIPTIONS.artifact_create);
    const kind = flat(
      String(
        (
          z.toJSONSchema(ARTIFACT_TOOL_PARAMETERS.artifact_create) as {
            properties: { kind: { description: string } };
          }
        ).properties.kind.description,
      ),
    );
    for (const said of [rules, create, kind]) {
      expect(said).not.toContain("interactive");
      expect(said).not.toContain("plan,");
      expect(said).not.toContain("when unsure");
      expect(said).not.toContain("twenty lines");
    }
    // A page is for what the typed kinds can't hold, wherever it is said.
    expect(rules).toContain("make a page only for what none of them can hold");
    expect(kind).toContain("use page only for what the typed kinds can't");
    // The tool itself says when not to use it.
    expect(create).toContain(
      "not for an answer to what they wanted found out or worked out, research and analysis included, however long",
    );
    expect(create).toContain("asks to keep, save or share something");
    expect(create).not.toContain("larger or more complex");
    // The native guidance's half of this, deferring to these rules, is app/tests/native-ui-guidance.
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
    expect(said).toStartWith("draw an answer that has a shape");
  });
});

/*
 * A BOT CAN ONLY SET THE LOOK IT IS TOLD THE SHAPE OF (16 Dec 2026). Before, the content's
 * description said only `"theme"?: {...}` and `"colors"?: {...}`, and never named a slide's
 * background, so a Bot that wanted a violet deck guessed keys, and a deck it themed lost the ink title
 * and the coloured section slides the default draws. Live, on Opus 5.5 and GPT-6.2 Sol, four decks
 * of six set a theme with no slide background at all. So the tool names every theme key and slide
 * background the guide tells a Bot to set, and each is one the server's own parse takes.
 */
describe("a look chosen for the subject", () => {
  const content = String(
    (
      z.toJSONSchema(ARTIFACT_TOOL_PARAMETERS.artifact_create) as {
        properties: { content: { description: string } };
      }
    ).properties.content.description,
  );
  const guide = readGuide("artifacts", { computer: false }).text;
  const KEYS = [
    "primary",
    "accent",
    "background",
    "card",
    "muted",
    "foreground",
    "chart",
  ] as const;
  const BACKGROUNDS = ["default", "muted", "primary", "inverse"] as const;

  test("the tool names every theme key and slide background the guide asks for", () => {
    for (const key of KEYS) {
      expect(content).toContain(`"${key}"?`);
      expect(guide).toContain(key);
    }
    expect(content).toContain(`"dark"?`);
    expect(content).toContain(
      `"background"?: ${BACKGROUNDS.map((value) => `"${value}"`).join(" | ")}`,
    );
  });

  test("a deck set the way the guide says saves: every key and background is one the server takes", () => {
    const colors = {
      primary: "#5b3fd3",
      accent: "#0f9d8a",
      background: "#f8f7fc",
      card: "#ffffff",
      muted: "#ece9f8",
      foreground: "#1e1a33",
      chart: ["#5b3fd3", "#0f9d8a", "#f59e0b"],
    } satisfies Record<(typeof KEYS)[number], unknown>;
    const deck = {
      theme: { colors, dark: { ...colors, background: "#15121f" } },
      slides: BACKGROUNDS.map((background) => ({
        layout: "title",
        background,
        blocks: [{ type: "title", text: background }],
      })),
    };
    const saved = parseArtifactContent("slides", deck);
    expect(saved.ok).toBe(true);
    for (const kind of ["dashboard", "document"] as const) {
      const themed =
        kind === "dashboard"
          ? { ...EXAMPLE_DASHBOARD, theme: deck.theme }
          : { markdown: "# Plan", theme: deck.theme };
      expect(parseArtifactContent(kind, themed).ok).toBe(true);
    }
  });
});

/*
 * A DECK IS DESIGNED, NOT A WALL OF BULLETS (16 Dec 2026, David). With colours chosen for the
 * subject, OpenBot's decks were still bullets, tables and bare colour blocks, where Claude's first
 * deck for the same ask drew nine slides of ten as something to look at (icon cards with tags, steps,
 * a raised option in a comparison, rings, stat callouts, a title visual). A Bot can only use a layout
 * it is told about and the server takes: so the guide names which content takes which layout, the
 * tool names each new block's shape, and a deck written that way saves. An icon outside the list is
 * refused with the names it could use, as every other enum is.
 */
describe("a deck designed like a leader's first shot", () => {
  const content = String(
    (
      z.toJSONSchema(ARTIFACT_TOOL_PARAMETERS.artifact_create) as {
        properties: { content: { description: string } };
      }
    ).properties.content.description,
  );
  const guide = flat(readGuide("artifacts", { computer: false }).text);

  const DESIGNED = {
    slides: [
      {
        layout: "title",
        background: "inverse",
        blocks: [{ type: "title", text: "OpenBot's GTM", subtitle: "Plan" }],
      },
      {
        layout: "section",
        background: "primary",
        blocks: [
          { type: "title", text: "Where we stand", subtitle: "The market" },
        ],
      },
      {
        layout: "title-body",
        background: "muted",
        blocks: [
          { type: "title", text: "Tactics" },
          {
            type: "cards",
            items: [
              { icon: "chat", title: "Socials", text: "Reddit", tag: "Both" },
              { icon: "code", title: "Docs", tag: "Builders" },
              { icon: "shield", title: "Analysts", tag: "Buyers" },
            ],
          },
          { type: "bullets", style: "chips", items: ["Docs", "Email"] },
        ],
      },
      {
        layout: "title-body",
        blocks: [
          { type: "title", text: "How it spreads" },
          {
            type: "cards",
            style: "steps",
            items: [
              { title: "Build" },
              { title: "Bring", icon: "home" },
              { title: "Buy", highlight: true },
            ],
          },
        ],
      },
      {
        layout: "title-body",
        blocks: [
          { type: "title", text: "Where we sit" },
          {
            type: "cards",
            style: "compare",
            items: [
              { title: "Hacker tools" },
              { title: "OpenBot", highlight: true },
              { title: "Suites" },
            ],
          },
        ],
      },
      {
        layout: "two-column",
        blocks: [
          { type: "title", text: "Audiences" },
          {
            type: "diagram",
            style: "rings",
            column: "left",
            items: [{ label: "Buying" }, { label: "Spreading" }],
          },
          {
            type: "diagram",
            style: "funnel",
            column: "right",
            items: [{ label: "Try", text: "Sign up" }, { label: "Buy" }],
          },
        ],
      },
    ],
  };

  test("the guide says which content takes which designed layout, and names the icons", () => {
    for (const words of [
      "never a wall of bullets",
      "a cards block, each card with an icon",
      "cards with style steps",
      "cards with style compare",
      "the big-number layout",
      "a diagram with style rings",
      "a diagram with style funnel",
      "bullets with style chips",
      "a short subtitle",
    ])
      expect(guide).toContain(words);
    for (const icon of ["rocket", "users", "cake", "chart-bar", "money"])
      expect(guide).toContain(icon);
  });

  test("the tool names the shape of every designed block", () => {
    for (const shape of [
      '"cards"',
      '"diagram"',
      '"style"?: "grid" | "steps" | "compare"',
      '"style": "rings" | "funnel"',
      '"highlight"?',
      '"tag"?',
      '"icon"?',
      '"style"?: "list" | "chips"',
    ])
      expect(content).toContain(shape);
  });

  test("a deck written the way the guide says saves", () => {
    const saved = parseArtifactContent("slides", DESIGNED);
    expect(saved.ok ? "" : saved.message).toBe("");
  });

  test("an icon outside the list is refused, naming the icons it could use", () => {
    const deck = structuredClone(DESIGNED);
    const cards = deck.slides[2]?.blocks[1] as
      | { items: { icon?: string; title?: string }[] }
      | undefined;
    if (!cards) throw new Error("the deck's cards block moved");
    cards.items[0] = { icon: "unicorn", title: "Socials" };
    const saved = parseArtifactContent("slides", deck);
    expect(saved.ok).toBe(false);
    if (saved.ok) return;
    const issue = saved.issues.find((entry) => entry.path.endsWith(".icon"));
    expect(issue?.path).toBe("slides[2].blocks[1].items[0].icon");
    expect(issue?.message).toContain('"rocket"');
  });
});
