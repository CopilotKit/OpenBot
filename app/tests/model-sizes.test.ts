import { describe, expect, test } from "bun:test";
import type { ModelOption } from "@/lib/models/queries";
import {
  effortForSize,
  modelRank,
  type SizeLadder,
  sizeLadder,
  sizeOf,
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
  model("grok-4.20-0309-non-reasoning", "xai", []),
  model("grok-4.20-0309-reasoning", "xai", []),
];

/** The ladder as `size: model · effort`, to read at a glance. */
const read = (ladder: SizeLadder | undefined) =>
  ladder?.steps.map(
    (step) => `${step.size}: ${step.model.id} · ${step.effort ?? "-"}`,
  );

describe("the sizes of the providers OpenBot Cloud offers", () => {
  test("OpenAI: Luna, Terra, Sol and Astra, the newest of each", () => {
    expect(read(sizeLadder(OPENAI, "gpt-6.1-terra"))).toEqual([
      "small: gpt-6-luna · low",
      "medium: gpt-6.1-terra · medium",
      "large: gpt-6.2-sol · high",
      "xlarge: gpt-6.2-astra · xhigh",
    ]);
  });

  test("Anthropic: Haiku, Sonnet, Opus and Fable, the newest of each", () => {
    expect(read(sizeLadder(ANTHROPIC, "claude-sonnet-5-5"))).toEqual([
      "small: claude-haiku-5-5 · low",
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
      "small: gemini-4-hydrogen · low",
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
      "small: gemini-3.5-flash-lite · low",
      "medium: gemini-3.8-flash · medium",
      "large: gemini-3.1-pro-preview · high",
      "xlarge: gemini-3.1-pro-preview · xhigh",
    ]);
  });

  test("xAI: no id says its size, so its default model at four efforts", () => {
    const ladder = sizeLadder(XAI, "grok-4.7");
    expect(read(ladder)).toEqual([
      "small: grok-4.7 · low",
      "medium: grok-4.7 · medium",
      "large: grok-4.7 · high",
      "xlarge: grok-4.7 · xhigh",
    ]);
    expect(ladder?.oneSize).toBe(false);
  });
});

describe("models nobody has told it about", () => {
  test("a new version of a line takes the line's place by being newest", () => {
    const next = [model("claude-opus-6", "anthropic"), ...ANTHROPIC];
    expect(read(sizeLadder(next, "claude-sonnet-5-5"))?.[2]).toBe(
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
      "small: gpt-5.5-nano · low",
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
    expect(ladder?.steps.every((step) => step.effort === null)).toBe(true);
  });

  test("no models, no sizes", () => {
    expect(sizeLadder([], undefined)).toBeUndefined();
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
  });

  test("a model no step runs reads as the step nearest its size", () => {
    expect(
      sizeOf(ladder, { model: "claude-opus-4-8", effort: "max" }, ANTHROPIC),
    ).toBe("large");
    expect(
      sizeOf(ladder, { model: "claude-sonnet-4-6", effort: null }, ANTHROPIC),
    ).toBe("medium");
  });

  test("a model whose id says nothing of its size reads as no size", () => {
    const xai = sizeLadder(XAI, "grok-4.7") as SizeLadder;
    expect(
      sizeOf(xai, { model: "grok-4.20-0309-reasoning", effort: null }, XAI),
    ).toBeUndefined();
    // Its default model's own default effort (high) is Large.
    expect(sizeOf(xai, { model: "grok-4.7", effort: null }, XAI)).toBe("large");
  });
});
