import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type ModelTaking, modelControlFor } from "@/lib/models/connections";
import type { ModelCatalogue, ModelOption } from "@/lib/models/queries";

/**
 * ONE RULE FOR A MESSAGE BOX'S MODEL CONTROL, in every box: Home, a new conversation, a subthread's
 * draft, and a conversation (a main chat or a subthread).
 *
 * FOUND IN THE END-TO-END RUN (1 Jan 2027): in the new design the General Assistant's main chat and
 * its subthreads had no model control while Home showed one for it. Each box carried its own copy of
 * the rule, and the conversation's hid the control for a Bot that hands work out (which the server
 * makes of a built-in Bot nobody set, in the new design) while Home's asked only whether the Bot runs
 * on OpenBot's model. home-model-picker.test.tsx holds it through the real conversation box and Home.
 *
 * THEN (1 Jan 2027): a Bot that hands work out said Auto, held on, in every main chat, as the server
 * dropped the pick on the orchestrator's own turn. The server now uses it (as Claude Code's /model
 * sets the main conversation's model), so such a Bot takes the pick like any other: there is no
 * "hands work out" way of taking a model left in the rule.
 */

const SONNET: ModelOption = {
  id: "claude-sonnet-5-5",
  label: "Claude Sonnet 5.5",
  vendor: "anthropic",
  efforts: [],
};
const OPUS: ModelOption = {
  ...SONNET,
  id: "claude-opus-5-5",
  label: "Claude Opus 5.5",
};

/** The catalogue as the server answers it: `choosable` only with two models or more. */
const catalogue = (models: ModelOption[]): ModelCatalogue => ({
  provider: "anthropic",
  source: "anthropic",
  exposure: "all",
  default: SONNET.id,
  models,
  choosable: models.length > 1,
});
const ONE = catalogue([SONNET]);
const SEVERAL = catalogue([SONNET, OPUS]);

test("the rule: what each Bot's box draws, with one model and with several, in each design", () => {
  const drawn = (taking: ModelTaking) =>
    [
      modelControlFor(ONE, true, taking),
      modelControlFor(SEVERAL, true, taking),
      modelControlFor(ONE, false, taking),
      modelControlFor(SEVERAL, false, taking),
    ] as const;
  // A Bot that picks, one that hands work out among them, or one picked when the message is sent.
  expect(drawn("pick")).toEqual(["auto", "pick", null, "pick"]);
  // A Bot on a model of its own: nothing here reaches it, in either design.
  expect(drawn("own")).toEqual([null, null, null, null]);
  // Still on its way: nothing yet, so no control shows for a moment and goes.
  expect(drawn("pending")).toEqual([null, null, null, null]);
  // No list read: nothing to draw.
  expect(modelControlFor(undefined, true, "pick")).toBeNull();
});

/** Every box that draws a model control, and what decides it there. */
const BOXES = [
  "src/routes/_authed/_app/index.tsx",
  "src/routes/_authed/_app/channel/new.tsx",
  "src/routes/_authed/_app/new-subthread.tsx",
  "src/components/channels/channel-chat.tsx",
];

test("every box decides its model control through the one rule, never a copy of its own", () => {
  const app = join(import.meta.dir, "..");
  for (const box of BOXES) {
    const source = readFileSync(join(app, box), "utf8");
    expect({ box, shared: source.includes("useBoxModelControl(") }).toEqual({
      box,
      shared: true,
    });
    // The pieces a copy of the rule is made of.
    expect({
      box,
      copies: [
        "useBotTakesModelChoice(",
        "offersModelControl(",
        "autoAlone(",
        "canChoose(",
      ].filter((piece) => source.includes(piece)),
    }).toEqual({ box, copies: [] });
    // Each of its model pickers is handed what the rule decided.
    const pickers = source.split("<ModelPicker").length - 1;
    const decided = source.split("autoOnly={modelControl.autoOnly}").length - 1;
    expect({ box, pickers }).toEqual({ box, pickers: decided });
  }
});
