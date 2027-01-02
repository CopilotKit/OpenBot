import { describe, expect, test } from "bun:test";
import type { ModelOption } from "@/lib/models/queries";
import {
  effortForSize,
  modelRank,
  type SizeLadder,
  sizeLadder,
  sizeNamed,
  sizeOf,
  stopFor,
} from "@/lib/models/sizes";

/*
 * Simple mode's sizes (lib/models/sizes.ts): each provider's models sorted into lines by the words in
 * their ids, the newest of each line standing for it, and four sizes spread over the lines with the
 * effort rising. The catalogues below are OpenBot Cloud's as it listed them on 2026-12-02, newest
 * first, as the server sends them.
 */

const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const model = (
  id: string,
  vendor: string,
  efforts: string[] = EFFORTS,
  defaultEffort?: string,
): ModelOption => ({
  id,
  label: id,
  vendor,
  efforts,
  ...(defaultEffort ? { defaultEffort } : {}),
});

const OPENAI = [
  "gpt-6.2-astra",
  "gpt-6.2-sol",
  "gpt-6.1-terra",
  "gpt-6.1-sol",
  "gpt-6-luna",
  "gpt-6-sol",
  "gpt-6-astra",
  "gpt-5.6-luna",
].map((id) => model(id, "openai", EFFORTS, "low"));

const ANTHROPIC = [
  model("claude-fable-5-2", "anthropic"),
  model("claude-haiku-5-5", "anthropic"),
  model("claude-sonnet-5-5", "anthropic"),
  model("claude-opus-5-5", "anthropic"),
  model("claude-fable-5-1", "anthropic"),
  model("claude-opus-5", "anthropic"),
  model("claude-sonnet-5", "anthropic"),
  model("claude-opus-4-8", "anthropic"),
  model("claude-sonnet-4-6", "anthropic", ["low", "medium", "high", "max"]),
  model("claude-haiku-4-5-20251001", "anthropic", []),
];

const XAI = [
  model("grok-4.7", "xai", ["low", "medium", "high", "xhigh"], "high"),
  model("grok-4.6", "xai", ["low", "medium", "high", "xhigh"], "high"),
  model("grok-4.5", "xai", ["low", "medium", "high", "xhigh"], "high"),
  model("grok-4.3", "xai", ["none", "low", "medium", "high", "xhigh"], "low"),
  model("grok-4.20-0309-non-reasoning", "xai", []),
  model("grok-4.20-0309-reasoning", "xai", []),
];

/** The ladder as `size: model · effort`, to read at a glance. */
const read = (ladder: SizeLadder | undefined) =>
  ladder?.steps.map(
    (step) => `${step.size}: ${step.model.id} · ${step.effort ?? "-"}`,
  );

describe("the sizes of the providers OpenBot Cloud offers", () => {
  test("OpenAI: Luna, Terra, Sol and Astra, the newest of each, Luna thinking harder for Small", () => {
    expect(read(sizeLadder(OPENAI, "gpt-6.1-terra"))).toEqual([
      "xsmall: gpt-6-luna · low",
      "small: gpt-6-luna · medium",
      "medium: gpt-6.1-terra · medium",
      "large: gpt-6.2-sol · high",
      "xlarge: gpt-6.2-astra · xhigh",
    ]);
  });

  // GPT-6.3 Astra, released 2026-12-11 and listed newest first, is Extra large once it's offered.
  test("OpenAI: a new Astra takes Extra large the day it is listed", () => {
    const listed = [
      model("gpt-6.3-astra", "openai", EFFORTS, "low"),
      ...OPENAI,
    ];
    expect(read(sizeLadder(listed, "gpt-6.1-terra"))?.at(-1)).toBe(
      "xlarge: gpt-6.3-astra · xhigh",
    );
  });

  test("Anthropic: Haiku, Sonnet, Opus and Fable, the newest of each", () => {
    expect(read(sizeLadder(ANTHROPIC, "claude-sonnet-5-5"))).toEqual([
      "xsmall: claude-haiku-5-5 · low",
      "small: claude-haiku-5-5 · medium",
      "medium: claude-sonnet-5-5 · medium",
      "large: claude-opus-5-5 · high",
      "xlarge: claude-fable-5-2 · xhigh",
    ]);
  });

  test("Google's Gemini 4: Hydrogen, Carbon and Argon, Argon thinking harder for Extra large", () => {
    const gemini = ["gemini-4-argon", "gemini-4-carbon", "gemini-4-hydrogen"]
      .map((id) => model(id, "google"))
      .concat(model("gemini-3.8-flash", "google"));
    expect(read(sizeLadder(gemini, "gemini-4-carbon"))).toEqual([
      "xsmall: gemini-4-hydrogen · low",
      "small: gemini-4-hydrogen · medium",
      "medium: gemini-4-carbon · medium",
      "large: gemini-4-argon · high",
      "xlarge: gemini-4-argon · xhigh",
    ]);
  });

  test("Google's Gemini 3: Flash-Lite is smaller than Flash, whose name it carries", () => {
    const gemini = [
      "gemini-3.1-pro-preview",
      "gemini-3.8-flash",
      "gemini-3.5-flash-lite",
    ].map((id) => model(id, "google"));
    expect(read(sizeLadder(gemini, "gemini-3.8-flash"))).toEqual([
      "xsmall: gemini-3.5-flash-lite · low",
      "small: gemini-3.5-flash-lite · medium",
      "medium: gemini-3.8-flash · medium",
      "large: gemini-3.1-pro-preview · high",
      "xlarge: gemini-3.1-pro-preview · xhigh",
    ]);
  });

  test("xAI: its price list's two tiers, Grok 4.3 and Grok 4.7, and never 4.5 or 4.6", () => {
    const ladder = sizeLadder(XAI, "grok-4.7");
    expect(read(ladder)).toEqual([
      "xsmall: grok-4.3 · none",
      "small: grok-4.3 · low",
      "medium: grok-4.7 · medium",
      "large: grok-4.7 · high",
      "xlarge: grok-4.7 · xhigh",
    ]);
    // Older releases at 4.7's price are no smaller size.
    expect(
      ladder?.steps.some((step) => /grok-4\.[56]$/.test(step.model.id)),
    ).toBe(false);
  });

  test("where its ids say nothing of size and the table knows none of them, the default model at its efforts", () => {
    const grok = [
      model("grok-5", "xai", ["low", "medium", "high", "xhigh"], "high"),
      model("grok-5-preview", "xai", []),
    ];
    // Small would repeat Extra small, and thinking harder would repeat Medium: it isn't offered.
    expect(read(sizeLadder(grok, "grok-5"))).toEqual([
      "xsmall: grok-5 · low",
      "medium: grok-5 · medium",
      "large: grok-5 · high",
      "xlarge: grok-5 · xhigh",
    ]);
  });
});

describe("models nobody has told it about", () => {
  test("a new version of a line takes the line's place by being newest", () => {
    const next = [model("claude-opus-6", "anthropic"), ...ANTHROPIC];
    expect(read(sizeLadder(next, "claude-sonnet-5-5"))?.[3]).toBe(
      "large: claude-opus-6 · high",
    );
  });

  test("an id with no size word is never a size, and stays in Hacker mode", () => {
    const withNova = [model("gpt-7-nova", "openai"), ...OPENAI];
    const ladder = sizeLadder(withNova, "gpt-6.1-terra");
    expect(ladder?.steps.some((step) => step.model.id === "gpt-7-nova")).toBe(
      false,
    );
    expect(modelRank(withNova[0])).toBeUndefined();
  });

  test("the words any maker uses, and an open model's parameter count", () => {
    expect(modelRank(model("mistral-small-3", "mistral"))).toBe(1);
    expect(modelRank(model("mistral-large-2", "mistral"))).toBe(3);
    expect(modelRank(model("gpt-5-nano", "openai"))).toBe(0);
    expect(modelRank(model("llama-3.1-8b-instruct", "meta"))).toBe(1);
    expect(modelRank(model("llama-3.1-70b-instruct", "meta"))).toBe(2);
    expect(modelRank(model("llama-3.1-405b-instruct", "meta"))).toBe(4);
    // A mixture's active parameters (`a22b`) are not its size.
    expect(modelRank(model("qwen3-235b-a22b", "qwen"))).toBe(3);
  });

  test("the plain model of a line its siblings name sits between them", () => {
    const line = ["gpt-5.5-pro", "gpt-5.5", "gpt-5.5-mini", "gpt-5.5-nano"].map(
      (id) => model(id, "openai"),
    );
    expect(read(sizeLadder(line, "gpt-5.5"))).toEqual([
      "xsmall: gpt-5.5-nano · low",
      "small: gpt-5.5-nano · medium",
      "medium: gpt-5.5-mini · medium",
      "large: gpt-5.5 · high",
      "xlarge: gpt-5.5-pro · xhigh",
    ]);
  });

  test("a gateway serving several makers keeps to its default's maker", () => {
    const gateway = [
      model("gpt-6-luna", "openai"),
      model("claude-haiku-5-5", "anthropic"),
      model("claude-sonnet-5-5", "anthropic"),
      model("claude-opus-5-5", "anthropic"),
    ];
    const ladder = sizeLadder(gateway, "claude-sonnet-5-5");
    expect(
      ladder?.steps.every((step) => step.model.vendor === "anthropic"),
    ).toBe(true);
  });

  test("a server of your own with one model that takes no effort has one size", () => {
    const ladder = sizeLadder([model("my-model", "custom", [])], "my-model");
    expect(ladder?.oneSize).toBe(true);
    expect(read(ladder)).toEqual(["xsmall: my-model · -"]);
  });

  test("a model no maker names is never a size, whatever words its name has", () => {
    // A server of your own, or a gateway's alias: its operator chose the name, and "small" in it is
    // theirs, not a size (seen in real use: `stand-in-b-small` was called Extra small).
    const own = ["stand-in-b-large", "stand-in-b-small", "fast"].map(
      (id): ModelOption => ({ id, label: id }),
    );
    for (const one of own) expect(modelRank(one, own)).toBeUndefined();
    const ladder = sizeLadder(own, "stand-in-b-large") as SizeLadder;
    expect(read(ladder)).toEqual(["xsmall: stand-in-b-large · -"]);
    expect(ladder.oneSize).toBe(true);
    // Its one size names nothing: the picker calls the pick by the model's own name.
    expect(
      sizeNamed(ladder, { model: "stand-in-b-small", effort: null }, own),
    ).toBeUndefined();
    expect(
      sizeNamed(ladder, { model: "stand-in-b-large", effort: null }, own),
    ).toBeUndefined();
  });

  test("no models, no sizes", () => {
    expect(sizeLadder([], undefined)).toBeUndefined();
  });
});

describe("no two sizes run the same", () => {
  test("Extra small takes no thinking where the model offers none", () => {
    const grok = [
      model(
        "grok-4.3",
        "xai",
        ["none", "low", "medium", "high", "xhigh"],
        "low",
      ),
    ];
    expect(read(sizeLadder(grok, "grok-4.3"))).toEqual([
      "xsmall: grok-4.3 · none",
      "small: grok-4.3 · low",
      "medium: grok-4.3 · medium",
      "large: grok-4.3 · high",
      "xlarge: grok-4.3 · xhigh",
    ]);
  });

  test("a largest line that thinks only low or high has no Extra large", () => {
    const gemini = [
      model("gemini-3.1-pro-preview", "google", ["low", "high"]),
      model("gemini-3.8-flash", "google"),
      model("gemini-3.5-flash-lite", "google"),
    ];
    expect(read(sizeLadder(gemini, "gemini-3.8-flash"))).toEqual([
      "xsmall: gemini-3.5-flash-lite · low",
      "small: gemini-3.5-flash-lite · medium",
      "medium: gemini-3.8-flash · medium",
      "large: gemini-3.1-pro-preview · high",
    ]);
  });

  test("every ladder of the catalogue's providers runs a different model or effort at each stop", () => {
    for (const [models, fallback] of [
      [OPENAI, "gpt-6.1-terra"],
      [ANTHROPIC, "claude-sonnet-5-5"],
      [XAI, "grok-4.7"],
    ] as const) {
      const runs = (sizeLadder(models, fallback) as SizeLadder).steps.map(
        (step) => `${step.model.id}/${step.effort}`,
      );
      expect(new Set(runs).size).toBe(runs.length);
    }
  });

  test("a size a ladder doesn't offer sits at the nearest it does, the smaller on a tie", () => {
    const grok = sizeLadder(
      [model("grok-5", "xai", ["low", "medium", "high", "xhigh"])],
      "grok-5",
    ) as SizeLadder;
    expect(grok.steps[stopFor(grok, "small")]?.size).toBe("xsmall");
    expect(grok.steps[stopFor(grok, "large")]?.size).toBe("large");
  });
});

describe("the effort a size asks for", () => {
  test("its own word where the model takes it", () => {
    expect(effortForSize(OPENAI[0], "xlarge")).toBe("xhigh");
  });

  test("else the nearest the model takes, the lesser on a tie", () => {
    // Sonnet 4.6 has no xhigh: high and max are as near, and high costs less.
    expect(effortForSize(ANTHROPIC[8], "xlarge")).toBe("high");
  });

  test("none for a model that takes no effort", () => {
    expect(effortForSize(ANTHROPIC[9], "small")).toBeNull();
  });

  test("Extra small asks for the least the model takes", () => {
    expect(effortForSize(OPENAI[0], "xsmall")).toBe("low");
  });
});

describe("the size a pick reads as", () => {
  const ladder = sizeLadder(ANTHROPIC, "claude-sonnet-5-5") as SizeLadder;

  test("a step's own model and effort is that step", () => {
    expect(
      sizeOf(ladder, { model: "claude-opus-5-5", effort: "high" }, ANTHROPIC),
    ).toBe("large");
  });

  test("a step's model at another effort is that step", () => {
    expect(
      sizeOf(ladder, { model: "claude-haiku-5-5", effort: "max" }, ANTHROPIC),
    ).toBe("small");
    expect(
      sizeOf(ladder, { model: "claude-haiku-5-5", effort: "low" }, ANTHROPIC),
    ).toBe("xsmall");
  });

  test("a model no step runs reads as the step nearest its size", () => {
    expect(
      sizeOf(ladder, { model: "claude-opus-4-8", effort: "max" }, ANTHROPIC),
    ).toBe("large");
    expect(
      sizeOf(ladder, { model: "claude-sonnet-4-6", effort: null }, ANTHROPIC),
    ).toBe("medium");
  });

  test("a size names only a model a size runs: any other model is called by its name, though the slider sits nearest", () => {
    // Opus 4.8 sits at Large on the slider, but Large runs Opus 5.5: it is never called Large.
    const opus48 = { model: "claude-opus-4-8", effort: "max" };
    expect(sizeOf(ladder, opus48, ANTHROPIC)).toBe("large");
    expect(sizeNamed(ladder, opus48, ANTHROPIC)).toBeUndefined();
    // A step's model at another effort is still that step's size.
    expect(
      sizeNamed(
        ladder,
        { model: "claude-haiku-5-5", effort: "max" },
        ANTHROPIC,
      ),
    ).toBe("small");
    expect(
      sizeNamed(
        ladder,
        { model: "claude-opus-5-5", effort: "high" },
        ANTHROPIC,
      ),
    ).toBe("large");
  });

  test("a model whose id says nothing of its size, and the table doesn't know, reads as no size", () => {
    const withUnknown = [...XAI, model("grok-imagine-1", "xai", [])];
    const xai = sizeLadder(withUnknown, "grok-4.7") as SizeLadder;
    expect(
      sizeOf(xai, { model: "grok-imagine-1", effort: null }, withUnknown),
    ).toBeUndefined();
    // Its default model's own default effort (high) is Large.
    expect(sizeOf(xai, { model: "grok-4.7", effort: null }, XAI)).toBe("large");
    // An older release at 4.7's price reads as 4.7's sizes, never a smaller one.
    expect(sizeOf(xai, { model: "grok-4.6", effort: "high" }, XAI)).toBe(
      "large",
    );
  });
});
