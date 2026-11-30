import { expect, test } from "bun:test";
import { botDefaultFor } from "@/lib/models/effort";
import type { CatalogueConnection, ModelCatalogue } from "@/lib/models/queries";

/*
 * A Bot's default as it is saved (createBot and updateBot's defaultModel): the pick's model and
 * effort, and, where several AI connections are connected, the kind of connection it is on, so the
 * server checks it against that kind and each person runs it on their own connection of it.
 */

const SOL = { id: "gpt-6.2-sol", label: "GPT-6.2 Sol", vendor: "openai" };
const OPUS = {
  id: "claude-opus-5-5",
  label: "Claude Opus 5.5",
  vendor: "anthropic",
  efforts: ["low", "medium", "high"],
  defaultEffort: "medium",
};

function connection(
  overrides: Partial<CatalogueConnection> &
    Pick<CatalogueConnection, "id" | "provider">,
): CatalogueConnection {
  return {
    owner: "personal",
    login: "plan",
    source: "chatgpt",
    isDefault: false,
    ready: true,
    problem: null,
    default: SOL.id,
    models: [SOL],
    listed: true,
    ...overrides,
  };
}

const ONE: ModelCatalogue = {
  provider: "openai",
  source: "openai",
  exposure: "all",
  default: SOL.id,
  models: [SOL, OPUS],
  choosable: true,
};

const TWO: ModelCatalogue = {
  ...ONE,
  source: "chatgpt",
  connections: [
    connection({ id: "openai", provider: "openai", isDefault: true }),
    connection({
      id: "anthropic",
      provider: "anthropic",
      source: "claude",
      default: OPUS.id,
      models: [OPUS],
    }),
  ],
};

test("with one connection, the default names no kind", () => {
  expect(botDefaultFor({ model: OPUS.id, effort: "high" }, ONE)).toEqual({
    model: OPUS.id,
    effort: "high",
  });
});

test("with several, it names the kind of connection the pick is on", () => {
  expect(
    botDefaultFor(
      { model: OPUS.id, effort: null, connection: "anthropic" },
      TWO,
    ),
  ).toEqual({ model: OPUS.id, effort: null, source: "claude" });
  // No connection named: the default one's.
  expect(botDefaultFor({ model: SOL.id, effort: null }, TWO)).toEqual({
    model: SOL.id,
    effort: null,
    source: "chatgpt",
  });
});

test("the model's own default thinking level is saved as no level, as a conversation's is", () => {
  // So the Bot follows the model's default, and the Setup page shows Default rather than Medium.
  expect(botDefaultFor({ model: OPUS.id, effort: "medium" }, ONE)).toEqual({
    model: OPUS.id,
    effort: null,
  });
  expect(
    botDefaultFor(
      { model: OPUS.id, effort: "medium", connection: "anthropic" },
      TWO,
    ),
  ).toEqual({ model: OPUS.id, effort: null, source: "claude" });
});
