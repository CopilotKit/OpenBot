/**
 * The AI provider pickers' shared half: the rows shown before "Show more", and what each named
 * provider's address row fills in. One copy for every picker that connects AI: the web app's
 * (app/src/lib/ai-connection/providers.ts) and OpenBot Desktop's setup window
 * (desktop/src/ProviderPicker.tsx). The rows themselves (names, summaries, ways in, marks) are
 * Desktop's `catalogue()` in desktop/src-tauri/src/provider.rs, which the web app's list is held to
 * by app/tests/ai-connection-providers.test.ts.
 */

/**
 * The rows every picker shows first, in this order. Every other provider is behind "Show more", in
 * the catalogue's order. David's decision of 2026-12-09, from Tyler's list in #openbot-dogfooding:
 * the four big providers, OpenRouter, then any OpenAI-compatible endpoint; LiteLLM, TrustedRouter,
 * Privatemode AI and anything else after Show more.
 */
export const PROVIDERS_SHOWN_FIRST = [
  "openai",
  "anthropic",
  "google",
  "xai",
  "openrouter",
  "openai-compatible",
] as const;

/** The rows a picker shows before Show more, in order, and the rest after it, in their own order. */
export function shownFirst<Row extends { id: string }>(
  rows: readonly Row[],
): { first: Row[]; more: Row[] } {
  const first: Row[] = [];
  for (const id of PROVIDERS_SHOWN_FIRST) {
    const row = rows.find((one) => one.id === id);
    if (row) first.push(row);
  }
  return {
    first,
    more: rows.filter(
      (row) => !(PROVIDERS_SHOWN_FIRST as readonly string[]).includes(row.id),
    ),
  };
}

/**
 * What a named provider's address row fills in. `keyLink` is written out whole: the article goes by
 * how the name sounds ("an xAI", "an OpenRouter"), not by its first letter.
 */
export type EndpointPreset = {
  /** The address OpenAI's API is answered at. */
  baseUrl: string;
  /** The model a connection names when nobody picked one; empty where the person names it. */
  model: string;
  /** Where the provider's keys are made. */
  keyUrl: string;
  keyLink: string;
  /**
   * The provider runs at an address of the person's own (a LiteLLM proxy): the row starts from
   * `baseUrl` and asks for the address, the model the proxy serves and, if it needs one, a key, as
   * the OpenAI-compatible row does. Absent: the address is the provider's own, and the row asks
   * for the key alone.
   */
  ownAddress?: true;
};

export const ENDPOINT_PRESETS: Readonly<Record<string, EndpointPreset>> = {
  // https://ai.google.dev/gemini-api/docs/openai
  google: {
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
    model: "gemini-3.8-flash",
    keyUrl: "https://aistudio.google.com/apikey",
    keyLink: "Get a Google Gemini API key",
  },
  // https://docs.x.ai/developers/model-capabilities/legacy/chat-completions
  xai: {
    baseUrl: "https://api.x.ai/v1",
    model: "grok-4.7",
    keyUrl: "https://console.x.ai/",
    keyLink: "Get an xAI API key",
  },
  // https://openrouter.ai/docs/quickstart: the OpenAI SDK's baseURL, and models named
  // `vendor/model` (GET https://openrouter.ai/api/v1/models). Keys: https://openrouter.ai/keys
  // (https://openrouter.ai/docs/api/reference/authentication).
  openrouter: {
    baseUrl: "https://openrouter.ai/api/v1",
    model: "anthropic/claude-sonnet-5.5",
    keyUrl: "https://openrouter.ai/keys",
    keyLink: "Get an OpenRouter API key",
  },
  // A LiteLLM proxy listens on port 4000 and answers OpenAI's API under /v1
  // (https://docs.litellm.ai/docs/proxy/quick_start, https://docs.litellm.ai/docs/proxy/user_keys).
  // Its model names are the ones its own config gives, so the person names one. Its keys are
  // virtual keys the proxy makes (https://docs.litellm.ai/docs/proxy/virtual_keys), and a proxy
  // with no master key takes none.
  litellm: {
    baseUrl: "http://localhost:4000/v1",
    model: "",
    keyUrl: "https://docs.litellm.ai/docs/proxy/virtual_keys",
    keyLink: "Make a LiteLLM virtual key",
    ownAddress: true,
  },
  trustedrouter: {
    baseUrl: "https://api.trustedrouter.com/v1",
    model: "anthropic/claude-sonnet-5.5",
    keyUrl: "https://trustedrouter.com/console/api-keys",
    keyLink: "Get a TrustedRouter API key",
  },
  // Privatemode AI's hosted, OpenAI-compatible address and recommended default model.
  // https://docs.privatemode.ai/api/proxyless-api/
  privatemode: {
    baseUrl: "https://proxyless-api.privatemode.ai/v1",
    model: "glm-latest",
    keyUrl: "https://portal.privatemode.ai",
    keyLink: "Get a Privatemode AI API key",
  },
};

/**
 * The provider whose own address an address is, by its host: the named row it was made from. Null
 * for any other address, the person's own, a LiteLLM proxy's included (its address is theirs).
 */
export function presetProviderOfHost(
  host: string | null | undefined,
): string | null {
  if (!host) return null;
  const wanted = host.toLowerCase();
  for (const [id, preset] of Object.entries(ENDPOINT_PRESETS)) {
    if (preset.ownAddress) continue;
    try {
      if (new URL(preset.baseUrl).host === wanted) return id;
    } catch {
      // Every preset's address parses; a test holds them to it.
    }
  }
  return null;
}

/**
 * The providers an OpenBot Desktop told of a connection has always known, as Desktop's own
 * `intent_for` names them (desktop/src-tauri/src/ai_connection.rs). OpenBot Desktop 1.2.14 and
 * earlier refuse any other with "OpenBot can't connect that way.", and an app served by a newer
 * OpenBot runs in those windows for a year (docs/api-and-migrations.md).
 */
const DESKTOP_KNOWS = new Set([
  "openai",
  "anthropic",
  "google",
  "xai",
  "cloudflare",
  "trustedrouter",
  "privatemode",
  "openai-compatible",
]);

/**
 * The provider to name to OpenBot Desktop for a connection. A provider added since (OpenRouter,
 * LiteLLM) is an address of OpenAI's API like any other, which Desktop runs the same way whichever
 * row it came from, so it is named as the OpenAI-compatible endpoint it is. The server keeps its
 * own name for it.
 */
export function providerForDesktop(provider: string, login: string): string {
  if (DESKTOP_KNOWS.has(provider) || login !== "endpoint") return provider;
  return "openai-compatible";
}
