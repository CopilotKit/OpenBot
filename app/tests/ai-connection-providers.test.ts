import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  presetProviderOfHost,
  providerForDesktop,
} from "@openbot/shared/ai-providers";
import {
  AI_PROVIDERS,
  ENDPOINT_PRESETS,
  fixedPreset,
  isEndpointAddress,
  providersShownFirst,
} from "@/lib/ai-connection/providers";

/**
 * Settings offers the same providers as Desktop's setup window, in its order, with its names,
 * summaries, ways in and marks. The setup window's list is `catalogue()` in
 * desktop/src-tauri/src/provider.rs; a change there that Settings does not follow fails here.
 */
const rust = readFileSync(
  join(
    import.meta.dir,
    "..",
    "..",
    "desktop",
    "src-tauri",
    "src",
    "provider.rs",
  ),
  "utf8",
);

const LOGINS: Record<string, string> = {
  Plan: "plan",
  ApiKey: "api-key",
  Endpoint: "endpoint",
  Oauth: "oauth",
};

/** Each `Provider { ... }` in the catalogue, read for the fields Settings draws. */
function catalogue() {
  const body = rust.slice(rust.indexOf("pub fn catalogue()"));
  return [...body.matchAll(/Provider \{([\s\S]*?)caution:/g)].map((match) => {
    const block = match[1] ?? "";
    const field = (name: string) =>
      new RegExp(`${name}: "([^"]*)"\\.into\\(\\)`).exec(block)?.[1];
    const logins = /logins: vec!\[([^\]]*)\]/.exec(block)?.[1] ?? "";
    const mark = /mark: (None|Some\("([^"]*)"\.into\(\)\))/.exec(block);
    return {
      id: field("id"),
      name: field("name"),
      summary: field("summary"),
      logins: [...logins.matchAll(/Login::(\w+)/g)].map(
        (login) => LOGINS[login[1] ?? ""],
      ),
      mark: mark?.[2] ?? null,
    };
  });
}

test("Settings lists the setup window's providers, in its order and words", () => {
  const desktop = catalogue();
  expect(desktop.map(({ id }) => id)).toEqual([
    "openai",
    "anthropic",
    "google",
    "xai",
    "openrouter",
    "openai-compatible",
    "litellm",
    "trustedrouter",
    "privatemode",
    "cloudflare",
  ]);
  expect<unknown>(
    AI_PROVIDERS.map(({ id, name, summary, logins, mark }) => ({
      id,
      name,
      summary,
      logins,
      mark,
    })),
  ).toEqual(desktop);
});

/*
 * David's list of 2026-12-09 (Tyler's, in #openbot-dogfooding): OpenAI, Anthropic, Gemini, xAI,
 * OpenRouter and any OpenAI-compatible endpoint first, then Show more for LiteLLM, TrustedRouter,
 * Privatemode AI and anything else. Every provider stays reachable.
 */
test("every picker shows the six first, in order, and every other provider after Show more", () => {
  const { first, more } = providersShownFirst(AI_PROVIDERS);
  expect(first.map(({ name }) => name)).toEqual([
    "OpenAI",
    "Anthropic",
    "Google Gemini",
    "xAI",
    "OpenRouter",
    "Any OpenAI-compatible endpoint",
  ]);
  expect(more.map(({ name }) => name)).toEqual([
    "LiteLLM",
    "TrustedRouter",
    "Privatemode AI",
    "Cloudflare",
  ]);
  expect([...first, ...more].map(({ id }) => id).sort()).toEqual(
    AI_PROVIDERS.map(({ id }) => id).sort(),
  );
});

test("each named address row fills in an address OpenAI's API answers at, and a page for its key", () => {
  for (const [id, preset] of Object.entries(ENDPOINT_PRESETS)) {
    const provider = AI_PROVIDERS.find((row) => row.id === id);
    expect(provider?.logins).toContain("endpoint");
    expect(isEndpointAddress(preset?.baseUrl ?? "")).toBe(true);
    expect(preset?.keyUrl.startsWith("https://")).toBe(true);
    // A key page link names the provider, as the row does.
    expect(preset?.keyLink).toContain(provider?.name ?? id);
  }
  // OpenRouter's own address, and a model by the `vendor/model` name it lists.
  expect(ENDPOINT_PRESETS.openrouter).toEqual({
    baseUrl: "https://openrouter.ai/api/v1",
    model: "anthropic/claude-sonnet-5.5",
    keyUrl: "https://openrouter.ai/keys",
    keyLink: "Get an OpenRouter API key",
  });
  expect(fixedPreset("openrouter")).toBe(ENDPOINT_PRESETS.openrouter);
  // A LiteLLM proxy is the person's own: its row starts at LiteLLM's default address and asks for
  // the address and the model, so it is no fixed preset.
  expect(ENDPOINT_PRESETS.litellm?.baseUrl).toBe("http://localhost:4000/v1");
  expect(ENDPOINT_PRESETS.litellm?.model).toBe("");
  expect(fixedPreset("litellm")).toBeUndefined();
  // OpenRouter's address names it; a LiteLLM proxy's, the person's own, names nobody.
  expect(presetProviderOfHost("openrouter.ai")).toBe("openrouter");
  expect(presetProviderOfHost("localhost:4000")).toBeNull();
});

/*
 * OpenBot Desktop 1.2.14 and earlier know only the providers they shipped with, and refuse any
 * other with "OpenBot can't connect that way." (`intent_for`). The app a newer OpenBot serves runs
 * in those windows, so a connection on OpenRouter or LiteLLM is named to Desktop as the
 * OpenAI-compatible endpoint it is: every Desktop runs an address the same way, whichever row.
 */
test("OpenBot Desktop is told only providers every released Desktop knows", () => {
  // `intent_for`'s providers in OpenBot Desktop 1.2.14 (desktop/src-tauri/src/ai_connection.rs).
  const released = new Set([
    "openai",
    "anthropic",
    "google",
    "xai",
    "cloudflare",
    "trustedrouter",
    "privatemode",
    "openai-compatible",
  ]);
  for (const provider of AI_PROVIDERS)
    for (const login of provider.logins)
      expect(released).toContain(providerForDesktop(provider.id, login));
  expect(providerForDesktop("openrouter", "endpoint")).toBe(
    "openai-compatible",
  );
  expect(providerForDesktop("litellm", "endpoint")).toBe("openai-compatible");
  expect(providerForDesktop("trustedrouter", "endpoint")).toBe("trustedrouter");
  expect(providerForDesktop("anthropic", "plan")).toBe("anthropic");
});
