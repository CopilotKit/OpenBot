import { describe, expect, test } from "bun:test";
import {
  apiKeyOrPlaceholder,
  baseUrlVariableFor,
  botSettings,
  configuredModel,
  defaultModelFor,
  keyIsRequired,
  keyVariableFor,
  MODEL_PROVIDERS,
  PROVIDER_IDS,
  providerSpec,
  requiresResponsesApi,
} from "./model-providers";

/**
 * The table is the contract, so its rows are written down.
 *
 * Every one of these values is read out of a `process.env` name or sent to a provider as a model
 * name; changing one silently retargets a running Bot. They are pinned here because they were the
 * thing that drifted — five files, five default OpenAI models — and a registry that can drift the
 * same way inside its own file has only moved the bug.
 */
describe("the provider registry", () => {
  test("each provider names the variable its key arrives in", () => {
    expect(MODEL_PROVIDERS.openai.keyVariable).toBe("OPENAI_API_KEY");
    expect(MODEL_PROVIDERS.anthropic.keyVariable).toBe("ANTHROPIC_API_KEY");
    expect(MODEL_PROVIDERS.google.keyVariable).toBe("GOOGLE_API_KEY");
  });

  test("each provider names the variable its endpoint override arrives in", () => {
    expect(MODEL_PROVIDERS.openai.baseUrlVariable).toBe("OPENAI_BASE_URL");
    expect(MODEL_PROVIDERS.anthropic.baseUrlVariable).toBe(
      "ANTHROPIC_BASE_URL",
    );
    expect(MODEL_PROVIDERS.google.baseUrlVariable).toBe(
      "GOOGLE_GENERATIVE_AI_BASE_URL",
    );
  });

  test("each provider has a model to run when none was configured", () => {
    expect(MODEL_PROVIDERS.openai.defaultModel).toBe("gpt-5.5");
    expect(MODEL_PROVIDERS.anthropic.defaultModel).toBe("claude-sonnet-5-5");
    expect(MODEL_PROVIDERS.google.defaultModel).toBe("gemini-3.8-flash");
  });

  test("each provider has a name to be refused by", () => {
    expect(MODEL_PROVIDERS.openai.label).toBe("OpenAI");
    expect(MODEL_PROVIDERS.anthropic.label).toBe("Anthropic");
    expect(MODEL_PROVIDERS.google.label).toBe("Google");
  });
});

/** Which provider was meant, and whether a name nobody has heard of is said out loud. */
describe("which provider was configured", () => {
  test("the three names the Bots accept resolve", () => {
    expect(providerSpec("openai")?.id).toBe("openai");
    expect(providerSpec("anthropic")?.id).toBe("anthropic");
    expect(providerSpec("google")?.id).toBe("google");
  });

  /**
   * Blank means OpenAI everywhere else that reads `BOT_PROVIDER`: the desktop writes an empty
   * provider when switching back to OpenAI, the server reads empty as OpenAI.
   */
  test("no provider named means OpenAI", () => {
    expect(providerSpec(undefined)?.id).toBe("openai");
    expect(providerSpec("")?.id).toBe("openai");
    expect(providerSpec("   ")?.id).toBe("openai");
  });

  /** Padded and differently-cased names are the same provider, the way `BOT_MODEL` is trimmed. */
  test("casing and padding are not a different provider", () => {
    expect(providerSpec(" OpenAI ")?.id).toBe("openai");
    expect(providerSpec("ANTHROPIC")?.id).toBe("anthropic");
    expect(providerSpec("Google")?.id).toBe("google");
  });

  /**
   * Answering "openai" for a name nobody has heard of is how a Bot silently falls into the OpenAI
   * branch; an unknown provider has to stay unknown so the Bot can name what went wrong.
   */
  test("a provider nobody has heard of does not become OpenAI", () => {
    expect(providerSpec("mistral")).toBeUndefined();
    expect(providerSpec("open-ai")).toBeUndefined();
    expect(keyVariableFor("mistral")).toBeUndefined();
    expect(baseUrlVariableFor("mistral")).toBeUndefined();
  });

  test("the key and endpoint variables come from the row", () => {
    expect(keyVariableFor("anthropic")).toBe("ANTHROPIC_API_KEY");
    expect(baseUrlVariableFor("google")).toBe("GOOGLE_GENERATIVE_AI_BASE_URL");
    expect(keyVariableFor(undefined)).toBe("OPENAI_API_KEY");
  });
});

/**
 * A named endpoint is a model, and its key belongs to it.
 *
 * The failure this pins: the setup window's "any OpenAI-compatible endpoint" row takes an address
 * with no key, because Ollama and vLLM have none. The Bots then refused to start, saying
 * OPENAI_API_KEY was not set, so the whole keyless half of that feature produced a dead container
 * and a red line on the last screen about a key the person's own server does not have.
 */
describe("whether a model key is required", () => {
  test("plain OpenAI still needs its key", () => {
    expect(keyIsRequired("openai", undefined)).toBe(true);
    expect(keyIsRequired("openai", "")).toBe(true);
    expect(keyIsRequired("openai", "   ")).toBe(true);
    expect(keyIsRequired(undefined, undefined)).toBe(true);
    expect(keyIsRequired("", "")).toBe(true);
  });

  test("an endpoint named instead of OpenAI answers without one", () => {
    expect(keyIsRequired("openai", "http://127.0.0.1:11434/v1")).toBe(false);
    expect(keyIsRequired(undefined, "http://127.0.0.1:11434/v1")).toBe(false);
  });

  /** Neither of the other providers has a base URL to be named by, so neither changes. */
  test("anthropic and google are unchanged", () => {
    expect(keyIsRequired("anthropic", "http://127.0.0.1:11434/v1")).toBe(true);
    expect(keyIsRequired("google", "http://127.0.0.1:11434/v1")).toBe(true);
  });

  /** The SDK cannot be constructed with an empty string, so there is always something to pass. */
  test("the SDK is always handed a string", () => {
    expect(apiKeyOrPlaceholder(undefined)).toBe("no-key-needed");
    expect(apiKeyOrPlaceholder("  ")).toBe("no-key-needed");
    expect(apiKeyOrPlaceholder("sk-real")).toBe("sk-real");
  });
});

/**
 * Which model a Bot runs: what was configured, or its provider's default when it was not.
 *
 * Blank is not configured — a compose file passing `BOT_MODEL: ${BOT_MODEL:-}` hands an empty
 * string, and sending that on would ask a provider for a model named "".
 */
describe("which model this Bot was told to use", () => {
  test("an unset or empty choice falls back to the provider's default", () => {
    expect(configuredModel("openai", undefined)).toBe("gpt-5.5");
    expect(configuredModel("openai", "")).toBe("gpt-5.5");
    expect(configuredModel("openai", "   ")).toBe("gpt-5.5");
    expect(configuredModel("anthropic", undefined)).toBe("claude-sonnet-5-5");
    expect(configuredModel("google", "")).toBe("gemini-3.8-flash");
  });

  /** An unknown provider has no default of its own; the Bot refuses it on its own a line later. */
  test("an unknown provider still has a model to be refused with", () => {
    expect(defaultModelFor("mistral")).toBe("gpt-5.5");
    expect(configuredModel("mistral", undefined)).toBe("gpt-5.5");
  });

  test("a padded name is the name", () => {
    expect(configuredModel("openai", " gpt-5.5 ")).toBe("gpt-5.5");
    expect(configuredModel("anthropic", "claude-sonnet-4-5")).toBe(
      "claude-sonnet-4-5",
    );
  });

  /** A configured model wins over the provider's default; that is the whole point of configuring. */
  test("a configured model is run, whatever the default says", () => {
    expect(configuredModel("openai", "gpt-4o-mini")).toBe("gpt-4o-mini");
    expect(configuredModel("anthropic", "claude-3-5-haiku")).toBe(
      "claude-3-5-haiku",
    );
  });
});

/**
 * The models that cannot be driven through chat completions, and the ones that can.
 *
 * `gpt-5.6-*` rejects function tools on `/v1/chat/completions`, and `gpt-5.4*` and `gpt-5.5*` reject
 * them there with a reasoning effort; which question a Bot asks of
 * this predicate — refuse the model, or turn on the Responses API — belongs to the Bot.
 */
describe("whether a model has to be driven through the Responses API", () => {
  test("the models that reject tools on chat completions are flagged", () => {
    expect(requiresResponsesApi("gpt-5.6-terra")).toBe(true);
    expect(requiresResponsesApi("gpt-6")).toBe(true);
    // With a reasoning effort, OpenAI refuses gpt-5.5's tools on chat completions (2026-11-17).
    expect(requiresResponsesApi("gpt-5.5")).toBe(true);
  });

  test("padding does not get one past the guard", () => {
    expect(
      requiresResponsesApi(configuredModel("openai", " gpt-5.6-terra")),
    ).toBe(true);
    expect(requiresResponsesApi(configuredModel("openai", "\tgpt-6 "))).toBe(
      true,
    );
  });

  test("other providers' models are not OpenAI's problem", () => {
    expect(requiresResponsesApi("claude-sonnet-4-5")).toBe(false);
    expect(requiresResponsesApi("gemini-3.8-flash")).toBe(false);
  });

  /*
   * OpenAI's own catalogue on 2026-10-28, each model asked for a tool on both APIs. The `-pro` models
   * and `gpt-5.3-codex` answer 404 on chat completions; the 5.6 and 6 families answer 400 with
   * function tools; the rest take tools on either.
   *
   * Asked again on 2026-11-17 with a reasoning effort as well: the 5.4 and 5.5 families, snapshots,
   * `-mini` and `-nano` included, answer 400 on chat completions ("Function tools with
   * reasoning_effort are not supported for gpt-5.5 in /v1/chat/completions") and 200 on the
   * Responses API with or without one. `gpt-5`, `gpt-5.1` and `gpt-5.2` take both on either.
   */
  test("the models that refuse tools with a reasoning effort on chat completions are flagged", () => {
    for (const model of [
      "gpt-5.5",
      "gpt-5.5-2026-04-23",
      "gpt-5.4",
      "gpt-5.4-2026-03-05",
      "gpt-5.4-mini",
      "gpt-5.4-mini-2026-03-17",
      "gpt-5.4-nano",
    ])
      expect(requiresResponsesApi(model)).toBe(true);
    for (const model of [
      "gpt-5-mini",
      "gpt-5-nano",
      "gpt-5.1",
      "gpt-5.1-2025-11-13",
      "gpt-5.2",
      "gpt-5.2-2025-12-11",
    ])
      expect(requiresResponsesApi(model)).toBe(false);
  });

  test("the models OpenAI serves tools for only on the Responses API are flagged", () => {
    for (const model of [
      "gpt-5.6-luna",
      "gpt-6-astra",
      "gpt-6.1-sol",
      "gpt-5-pro",
      "gpt-5-pro-2025-10-06",
      "gpt-5.5-pro",
      "o3-pro",
      "gpt-5.3-codex",
    ])
      expect(requiresResponsesApi(model)).toBe(true);
    for (const model of ["gpt-5", "gpt-5.2", "o3"])
      expect(requiresResponsesApi(model)).toBe(false);
  });

  test("a gateway's namespaced name is the model it names", () => {
    expect(requiresResponsesApi("openai/gpt-5.6-terra")).toBe(true);
    expect(requiresResponsesApi("openai/gpt-5.5")).toBe(true);
    expect(requiresResponsesApi("openai/gpt-5.2")).toBe(false);
    // An open-weights model a gateway files under `openai/` is not one of OpenAI's own.
    expect(requiresResponsesApi("openai/gpt-oss-20b")).toBe(false);
    expect(requiresResponsesApi("qwen/qwen3-8b")).toBe(false);
  });
});

/**
 * The spec file, and the one lookup order it sits in.
 *
 * `shared/model-providers.json` is the file every language in the box reads; this module is its
 * TypeScript loader. These tests pin the order the loader applies — environment, then file, then
 * provider default — because that order is what `docs/configuration.md` promises and what a
 * developer in any other language is entitled to expect from their own loader too.
 */
describe("what a Bot runs from the spec file", () => {
  /** The shipped Bots, each at the row the file holds for it. */
  test("a Bot with an environment that names nothing runs its file row", () => {
    expect(botSettings("agent-langgraph-agui", {})).toEqual({
      provider: "openai",
      model: "gpt-6-luna",
    });
    // The engine new Bots run on replaces the built-in agent, which runs the provider's current
    // default, so it starts there too rather than on an older model.
    expect(botSettings("agent-langgraph-ts", {})).toEqual({
      provider: "openai",
      model: "gpt-5.5",
    });
    expect(botSettings("agent-agno", {})).toEqual({
      provider: "openai",
      model: "gpt-5.5",
    });
    expect(botSettings("agent-mastra", {})).toEqual({
      provider: "openai",
      model: "gpt-6-luna",
    });
    // A Bot the file pairs with a different model than the provider's own default:
    expect(botSettings("agent-adk", {})).toEqual({
      provider: "openai",
      model: "gpt-6-luna",
    });
    expect(botSettings("agent-crewai", {})).toEqual({
      provider: "openai",
      model: "gpt-5.5",
    });
  });

  /** The environment is how a deployment overrides the repository; it wins over the file. */
  test("the environment beats the file", () => {
    expect(botSettings("agent-adk", { BOT_MODEL: "gpt-4.1" })).toEqual({
      provider: "openai",
      model: "gpt-4.1",
    });
    expect(
      botSettings("agent-adk", {
        BOT_PROVIDER: "anthropic",
        BOT_MODEL: "claude-haiku",
      }),
    ).toEqual({ provider: "anthropic", model: "claude-haiku" });
    expect(botSettings("agent-agno", { BOT_PROVIDER: "  Google " })).toEqual({
      provider: "google",
      model: "gemini-3.8-flash",
    });
  });

  /**
   * A blank variable is not a choice. Compose hands `BOT_MODEL: ${BOT_MODEL:-}` an empty string
   * when nobody picked a model, and the desktop writes an empty provider when switching back to
   * OpenAI; both mean "no opinion", and the file answers.
   */
  test("a blank environment value falls through to the file", () => {
    expect(
      botSettings("agent-adk", { BOT_PROVIDER: "", BOT_MODEL: "" }),
    ).toEqual({ provider: "openai", model: "gpt-6-luna" });
    expect(botSettings("agent-adk", { BOT_MODEL: "   " })).toEqual({
      provider: "openai",
      model: "gpt-6-luna",
    });
  });

  /**
   * The file's model belongs to the file's provider.
   *
   * A deployment that moved this Bot to Anthropic gets Anthropic's default rather than the
   * OpenAI model the file pairs with the provider it left — sending `gpt-4o-mini` to Anthropic
   * would be a model name neither side chose.
   */
  test("a provider from the environment takes that provider's default", () => {
    expect(botSettings("agent-adk", { BOT_PROVIDER: "anthropic" })).toEqual({
      provider: "anthropic",
      model: "claude-sonnet-5-5",
    });
  });

  /**
   * A pinned provider is a Bot answering to one name only.
   *
   * `agent-antigravity` drives Google's API alone and does not read `BOT_PROVIDER`; pinning keeps
   * that true while the model still comes from the file.
   */
  test("a pinned Bot ignores the provider environment it never read", () => {
    expect(
      botSettings("agent-antigravity", { BOT_PROVIDER: "anthropic" }, "google"),
    ).toEqual({ provider: "google", model: "gemini-3.6-flash" });
    expect(
      botSettings(
        "agent-antigravity",
        { BOT_MODEL: " gemini-3.1-pro-preview " },
        "google",
      ),
    ).toEqual({ provider: "google", model: "gemini-3.1-pro-preview" });
  });

  /** A name nobody has heard of is kept, so the Bot's own refusal can put it in the message. */
  test("an unknown provider stays unknown, with a model to be refused with", () => {
    expect(botSettings("agent-agno", { BOT_PROVIDER: " Mistral " })).toEqual({
      provider: "mistral",
      model: "gpt-5.5",
    });
  });

  /** A Bot wired to the file without a row in it is a mistake made in this repository. */
  test("a Bot with no row in the file is refused at startup", () => {
    expect(() => botSettings("agent-java")).toThrow(
      /bots has no agent-java entry/,
    );
  });

  /**
   * The type and the file cannot drift apart.
   *
   * `PROVIDER_IDS` is what TypeScript believes; the file is what every other language reads.
   * Either missing the other stops the process here rather than in a language with no opinion.
   */
  test("the file carries a row for every provider the type names", () => {
    for (const id of PROVIDER_IDS) {
      expect(MODEL_PROVIDERS[id].id).toBe(id);
    }
    expect(Object.keys(MODEL_PROVIDERS).sort()).toEqual(
      [...PROVIDER_IDS].sort(),
    );
  });
});

describe("registry lookups ignore inherited object properties", () => {
  test("prototype names are not providers", () => {
    for (const name of ["constructor", "__proto__", "toString", "valueOf"]) {
      expect(providerSpec(name)).toBeUndefined();
      expect(keyVariableFor(name)).toBeUndefined();
      expect(baseUrlVariableFor(name)).toBeUndefined();
    }
  });
  test("prototype names are not Bot entries", () => {
    for (const name of ["constructor", "__proto__", "toString", "valueOf"]) {
      expect(() => botSettings(name, {})).toThrow(`bots has no ${name} entry`);
    }
  });
});
