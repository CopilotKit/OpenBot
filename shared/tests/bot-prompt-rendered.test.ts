/**
 * Every text the Bot prompt module can produce, for every combination it supports, pinned word for
 * word in a snapshot (`__snapshots__/bot-prompt-rendered.test.ts.snap`).
 *
 * WHY. The prompt is split into one file per section (`shared/bot-prompt/`) so separate pieces of
 * work can each change their own sections. A change meant for one section must not move a byte of
 * another, and a refactor must not move a byte at all. This renders every exported piece across the
 * inputs that change it (a built-in Bot and a connected one, the tools a run holds, a helper run
 * without the subagent tool, each run mode, each edition, with and without a search tool) and
 * compares with what main produced. A pull request that changes prompt text shows exactly which
 * section changed, for which kinds of run, in the snapshot's diff.
 *
 * HOW. Each distinct section is stored once, named by its tag and the first case that produced it,
 * and each case is stored as the ordered list of the sections it holds. The two together fix every
 * output byte for byte. After an intended prompt change: `bun test shared/tests/bot-prompt-rendered.test.ts
 * --update-snapshots`, and read the diff. In CI Bun never writes a snapshot, so a missing or changed
 * one fails.
 */
import { describe, expect, test } from "bun:test";
import { ARTIFACT_CREATE_TOOL } from "../artifacts/tools";
import * as botPrompt from "../bot-prompt";
import {
  artifactsGuidance,
  type ComputerGuidance,
  type ComputerHolding,
  computerGuidance,
  delegatingGuidance,
  frameworkGuidance,
  modelGuidance,
  personGuidance,
  promptSection,
  type RunMode,
  runModeGuidance,
  subagentsGuidance,
  textAnswersGuidance,
  todayGuidance,
  workingGuidance,
} from "../bot-prompt";
import * as nativeUi from "../native-ui-guidance";
import { DELEGATE_TOOL } from "../orchestration";
import { SEND_FILE_CONTENTS_TOOL, SEND_FILE_TOOL } from "../send-file";
import { SUBAGENT_TOOL } from "../subagent";

const UNTRUSTED = "<the server's untrusted-content line>";

/** Every tool whose presence changes what a run is told. */
const TOOLS = [
  ARTIFACT_CREATE_TOOL,
  SEND_FILE_TOOL,
  SEND_FILE_CONTENTS_TOOL,
  "computer_run_command",
  SUBAGENT_TOOL,
  DELEGATE_TOOL,
] as const;

/** OpenBot settings' tool that changes the person's own instructions, as a run holds it. */
const SETTINGS_TOOL = "mcp__openbot-settings__update_my_settings";

/** Every subset of `TOOLS`, in a fixed order. */
const toolSets: string[][] = Array.from(
  { length: 2 ** TOOLS.length },
  (_, mask) => TOOLS.filter((_, bit) => mask & (1 << bit)),
);

const named = (tools: readonly string[]) => tools.map((name) => ({ name }));
const label = (tools: readonly string[]) =>
  tools.length ? tools.join("+") : "no tools";

const HOLDINGS: [string, ComputerHolding][] = [];
for (const search of [true, false])
  for (const personal of [undefined, true])
    for (const installed of [undefined, "Node.js, Bun, curl and unzip"])
      HOLDINGS.push([
        `search ${search}, ${personal ? "personal edition" : "team edition"}, ${installed ? "installed list" : "no installed list"}`,
        {
          search,
          ...(personal ? { personal } : {}),
          ...(installed ? { installed } : {}),
        },
      ]);
// A run that holds OpenBot's plain page read (`openbot_web_fetch`) is told to read pages with it.
for (const search of [true, false])
  HOLDINGS.push([
    `search ${search}, holds the web fetch, team edition, no installed list`,
    { search, fetch: true },
  ]);

const RUN_MODES: RunMode[] = ["attended", "routine", "check-in"];

const NOW = [
  new Date("2026-12-11T23:36:00Z"),
  new Date("2026-03-08T10:05:00Z"),
  new Date("2026-06-30T23:59:59Z"),
];
const ZONES = [
  undefined,
  "UTC",
  "America/Los_Angeles",
  "Europe/London",
  "Asia/Kolkata",
  "Not/AZone",
];

/** Every case: a name and the list of texts it produces, in order. */
function cases(): [string, string[]][] {
  const all: [string, string[]][] = [];
  const add = (name: string, out: string | string[]) =>
    all.push([name, Array.isArray(out) ? out : [out]]);

  // The working rules: a connected Bot's standing role (one text for every run, no tools known),
  // and each run of a built-in or connected Bot by the tools it holds. A helper run is one without
  // the subagent tool; a check-in or a task thread holds none of these.
  for (const brought of [false, true]) {
    const who = brought ? "connected Bot" : "built-in Bot";
    add(
      `workingGuidance, ${who}, standing role`,
      workingGuidance({ brought, untrusted: UNTRUSTED }),
    );
    for (const tools of toolSets)
      add(
        `workingGuidance, ${who}, ${label(tools)}`,
        workingGuidance({ brought, untrusted: UNTRUSTED, tools: named(tools) }),
      );
  }
  // Per route: a run whose model this deployment chose. GPT, wherever it is served, is told the
  // rules in their GPT form (`gathersOnce`); Claude and every other model the default form, the same
  // sections as a run with no model named.
  for (const brought of [false, true]) {
    const who = brought ? "connected Bot" : "built-in Bot";
    for (const model of [
      "gpt-6.1-sol",
      "openai/gpt-6.1-sol",
      "global.openai.gpt-6-luna-v1:0",
      "claude-opus-5-5",
      "gemini-3.8-flash",
      "grok-5",
    ])
      for (const tools of [[], [...TOOLS]])
        add(
          `workingGuidance, ${who}, ${model}, ${label(tools)}`,
          workingGuidance({
            brought,
            untrusted: UNTRUSTED,
            tools: named(tools),
            model,
          }),
        );
  }
  // Saving "answer in text" for always, for a run that holds the settings tool, by either name it is
  // held by; and the working rules of a run that holds it beside everything else. Not one of `TOOLS`,
  // which would double every combination above for one section.
  for (const tools of [[], [SETTINGS_TOOL], ["update_my_settings"]])
    add(
      `textAnswersGuidance, ${label(tools)}`,
      textAnswersGuidance(named(tools)),
    );
  for (const brought of [false, true])
    add(
      `workingGuidance, ${brought ? "connected Bot" : "built-in Bot"}, ${SETTINGS_TOOL}+all`,
      workingGuidance({
        brought,
        untrusted: UNTRUSTED,
        tools: named([SETTINGS_TOOL, ...TOOLS]),
      }),
    );
  for (const tools of toolSets) {
    add(`artifactsGuidance, ${label(tools)}`, artifactsGuidance(named(tools)));
    add(`subagentsGuidance, ${label(tools)}`, subagentsGuidance(named(tools)));
    add(
      `delegatingGuidance, ${label(tools)}`,
      delegatingGuidance(named(tools)),
    );
  }

  for (const [name, holding] of HOLDINGS)
    add(`computerGuidance, ${name}`, computerGuidance(holding));
  // The type a deployment hands its computer wording through.
  const viaType: ComputerGuidance = computerGuidance;
  add("computerGuidance via ComputerGuidance", viaType({ search: true }));

  for (const mode of RUN_MODES)
    add(`runModeGuidance, ${mode}`, runModeGuidance(mode));

  for (const [name, args] of [
    ["name and email", ["Ada Lovelace", "ada@example.com"]],
    ["name only", ["Ada Lovelace", null]],
    ["email only", [undefined, "ada@example.com"]],
    ["neither", [null, null]],
    ["blank", ["   ", ""]],
    ["tags in both", ["<b>Ada</b>", " <ada@example.com> "]],
  ] as const)
    add(`personGuidance, ${name}`, personGuidance(...args));

  for (const now of NOW)
    for (const zone of ZONES)
      add(
        `todayGuidance, ${now.toISOString()}, ${zone ?? "no zone"}`,
        todayGuidance(now, zone),
      );

  add("modelGuidance", modelGuidance("GPT-6.1 Sol"));
  add("frameworkGuidance", frameworkGuidance("LangChain (LangGraph)"));
  add("promptSection, body", promptSection("tag", "  body \n"));
  add("promptSection, blank", promptSection("tag", " \n "));
  add("promptSection, null", promptSection("tag", null));
  add("promptSection, undefined", promptSection("tag", undefined));

  // Every exported text, by name, so a constant nobody renders above is still pinned.
  for (const [name, value] of Object.entries(botPrompt).sort(([a], [b]) =>
    a.localeCompare(b),
  ))
    if (typeof value === "string") add(`export ${name}`, value);

  // The generative UI rules every run offered the catalog carries over AG-UI, and the canvas
  // target's description: they say where an answer goes too, so they are pinned with the prompt.
  for (const [name, value] of Object.entries(nativeUi).sort(([a], [b]) =>
    a.localeCompare(b),
  ))
    if (typeof value === "string") add(`native UI ${name}`, value);

  return all;
}

/** A section's tag, for a text wrapped in one. */
const tagOf = (text: string) => /^<([a-z_]+)>\n/.exec(text)?.[1];

const ALL = cases();

/** Each distinct text once, keyed by its tag (or its case) and the first case that produced it. */
const sections = new Map<string, string>();
const keyOf = new Map<string, string>();
const layout: Record<string, string[]> = {};
for (const [name, texts] of ALL) {
  layout[name] = texts.map((text) => {
    let key = keyOf.get(text);
    if (!key) {
      key = `${tagOf(text) ?? name.split(",")[0]} | first in: ${name}`;
      keyOf.set(text, key);
      sections.set(key, text);
    }
    return key;
  });
}

describe("the Bot prompt, as rendered for every combination", () => {
  test("names every case once", () => {
    expect(new Set(ALL.map(([name]) => name)).size).toBe(ALL.length);
  });

  test("keeps every export, by name and kind", () => {
    expect(
      Object.fromEntries(
        Object.entries(botPrompt)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([name, value]) => [name, typeof value]),
      ),
    ).toMatchSnapshot();
  });

  test("puts the same sections in the same order for each case", () => {
    expect(layout).toMatchSnapshot();
  });

  for (const [key, text] of sections)
    test(`section: ${key}`, () => {
      expect(text).toMatchSnapshot();
    });
});
