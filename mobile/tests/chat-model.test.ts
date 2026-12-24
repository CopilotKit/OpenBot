import { expect, test } from "bun:test";
import type { ModelCatalogue } from "../src/api/generated/model";
import { chatModelOptions } from "../src/chat-model";

const catalogue = {
  source: "openai",
  default: "sol",
  models: [
    {
      id: "sol",
      label: "GPT-6.2-Sol",
      efforts: ["low", "medium", "xhigh"],
      defaultEffort: "medium",
    },
    { id: "plain", label: "Plain model" },
  ],
} satisfies Pick<ModelCatalogue, "source" | "default" | "models">;

test("the model picker reads and writes the conversation's supported thinking effort", () => {
  const { modelLabel, effortLabel, thinking, modelOptions } = chatModelOptions(
    catalogue,
    {
      model: null,
      effort: "xhigh",
    },
  );
  expect(modelLabel).toBe("GPT-6.2-Sol");
  expect(effortLabel).toBe("Extra high");
  expect(thinking.find((option) => option.chosen)?.value).toBe("xhigh");
  expect(thinking.find((option) => option.value === "low")?.input).toEqual({
    model: null,
    effort: "low",
  });
  expect(thinking.find((option) => option.value === "medium")?.input).toEqual({
    model: null,
    effort: null,
  });
  expect(
    modelOptions.find((option) => option.value === "plain")?.input,
  ).toEqual({
    model: "plain",
    effort: null,
  });
  expect(
    chatModelOptions(catalogue, { model: "plain", effort: "xhigh" }).thinking,
  ).toEqual([]);
});

test("an effort change on an inherited model stays on that model", () => {
  const defaultModel = {
    model: "sol",
    effort: "low",
    source: catalogue.source,
  };
  const options = chatModelOptions(catalogue, {
    model: null,
    effort: null,
    defaultModel,
  });
  expect(options.thinking.find((option) => option.chosen)?.value).toBe("low");
  expect(
    options.thinking.find((option) => option.value === "medium")?.input,
  ).toEqual({
    model: "sol",
    effort: null,
    pinModel: true,
  });
  const saved = { model: "sol", effort: null, defaultModel };
  expect(
    chatModelOptions(catalogue, saved).thinking.find((option) => option.chosen)
      ?.value,
  ).toBe("medium");
});

test("a custom choice keeps its connection when changing effort", () => {
  const secondary = {
    id: "personal-ai",
    source: "openai",
    isDefault: false,
    default: "sol",
    models: catalogue.models,
  } as NonNullable<ModelCatalogue["connections"]>[number];
  const options = chatModelOptions(
    { ...catalogue, connections: [secondary] },
    { model: null, effort: "xhigh", connection: secondary.id },
  );
  expect(
    options.thinking.find((option) => option.value === "low")?.input,
  ).toEqual({
    model: "sol",
    effort: "low",
    connection: secondary.id,
  });
});
