/**
 * Written by scripts/generate-mobile-shared.ts from shared/ai-providers.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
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
 * how the name sounds ("an OpenRouter", "an Amazon Bedrock"), not by its first letter.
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
  /**
   * The provider's own address is one per region (Amazon Bedrock's, one per AWS Region): the row
   * asks for the region and the key, and the address is the region's (`addressIn`). `baseUrl` is
   * the first region's. Absent: one address.
   */
  regions?: readonly ProviderRegion[];
};

/** A region a provider serves from, by its own code and the name its console gives it. */
export type ProviderRegion = { code: string; name: string };

/**
 * The AWS Regions where Amazon Bedrock takes a Bedrock API key, as AWS lists them
 * (https://docs.aws.amazon.com/bedrock/latest/userguide/api-keys-supported.html, read 2026-12-09),
 * named as AWS names them (https://docs.aws.amazon.com/global-infrastructure/latest/regions/aws-regions.html).
 * US East (N. Virginia) first: AWS's own examples and Claude Code fall back to it.
 *
 * Not the two AWS GovCloud (US) Regions, though they take the keys: Claude Sonnet 5.5's global
 * inference profile, the model a connection names when nobody picked one, can't be called from them
 * (https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-anthropic-claude-sonnet-5-5.html).
 * A GovCloud address still connects on the OpenAI-compatible endpoint's row.
 */
export const BEDROCK_REGIONS: readonly ProviderRegion[] = [
  { code: "us-east-1", name: "US East (N. Virginia)" },
  { code: "us-west-2", name: "US West (Oregon)" },
  { code: "ca-central-1", name: "Canada (Central)" },
  { code: "sa-east-1", name: "South America (São Paulo)" },
  { code: "eu-central-1", name: "Europe (Frankfurt)" },
  { code: "eu-central-2", name: "Europe (Zurich)" },
  { code: "eu-north-1", name: "Europe (Stockholm)" },
  { code: "eu-south-1", name: "Europe (Milan)" },
  { code: "eu-south-2", name: "Europe (Spain)" },
  { code: "eu-west-1", name: "Europe (Ireland)" },
  { code: "eu-west-2", name: "Europe (London)" },
  { code: "eu-west-3", name: "Europe (Paris)" },
  { code: "ap-northeast-1", name: "Asia Pacific (Tokyo)" },
  { code: "ap-northeast-2", name: "Asia Pacific (Seoul)" },
  { code: "ap-northeast-3", name: "Asia Pacific (Osaka)" },
  { code: "ap-south-1", name: "Asia Pacific (Mumbai)" },
  { code: "ap-south-2", name: "Asia Pacific (Hyderabad)" },
  { code: "ap-southeast-1", name: "Asia Pacific (Singapore)" },
  { code: "ap-southeast-2", name: "Asia Pacific (Sydney)" },
];

/**
 * Amazon Bedrock's own address in a region: bedrock-runtime's OpenAI-compatible base
 * (https://docs.aws.amazon.com/bedrock/latest/userguide/endpoints.html). The
 * server reads the region from its host and calls Bedrock's own APIs there (Converse, and the
 * control plane for the model list); an OpenAI client pointed at it still reaches the models
 * bedrock-runtime serves Chat Completions for.
 */
export function bedrockAddress(region: string): string {
  return `https://bedrock-runtime.${region}.amazonaws.com/openai/v1`;
}

/** The AWS Region a bedrock-runtime address is in, by its host, or null for any other address. */
export function bedrockRegionOf(
  address: string | null | undefined,
): string | null {
  if (!address) return null;
  let host: string;
  try {
    host = new URL(address.trim()).hostname.toLowerCase();
  } catch {
    host = address.trim().toLowerCase();
  }
  return (
    /^bedrock-runtime\.([a-z]{2}(?:-gov)?-[a-z]+-\d)\.amazonaws\.com$/.exec(
      host,
    )?.[1] ?? null
  );
}

/** The address a preset's row connects to: the region's, where the provider has one per region. */
export function addressIn(preset: EndpointPreset, region?: string): string {
  if (!preset.regions) return preset.baseUrl;
  const code =
    preset.regions.find((one) => one.code === region)?.code ??
    preset.regions[0]?.code;
  return code ? bedrockAddress(code) : preset.baseUrl;
}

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
    keyLink: "Get a Grok API key",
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
  /*
   * Amazon Bedrock, in the AWS Region the person picks, with a Bedrock API key: the way in Claude
   * Code, Cline, Zed, Continue, LiteLLM and the AI SDK all take, sent as a bearer token
   * (https://docs.aws.amazon.com/bedrock/latest/userguide/api-keys-use.html). A long-term key is
   * made on the console's API keys page, and is the one a connection can keep: a short-term key
   * lasts 12 hours at most (https://docs.aws.amazon.com/bedrock/latest/userguide/api-keys.html).
   * The model a connection names when nobody picked: Claude Sonnet 5.5, which Bedrock serves only
   * through an inference profile, so its global one, callable from every commercial Region
   * (https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-anthropic-claude-sonnet-5-5.html).
   */
  bedrock: {
    baseUrl: bedrockAddress("us-east-1"),
    model: "global.anthropic.claude-sonnet-5-5",
    keyUrl:
      "https://console.aws.amazon.com/bedrock/home#/api-keys/long-term/create",
    keyLink: "Get an Amazon Bedrock API key",
    regions: BEDROCK_REGIONS,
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
  // Amazon Bedrock's address is one per AWS Region, any of them.
  if (bedrockRegionOf(wanted)) return "bedrock";
  for (const [id, preset] of Object.entries(ENDPOINT_PRESETS)) {
    if (preset.ownAddress || preset.regions) continue;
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
 * LiteLLM, Amazon Bedrock) is an address of OpenAI's API like any other, which Desktop runs the same
 * way whichever row it came from, so it is named as the OpenAI-compatible endpoint it is. The server
 * keeps its own name for it, and knows Amazon Bedrock's address by its host.
 */
export function providerForDesktop(provider: string, login: string): string {
  if (DESKTOP_KNOWS.has(provider) || login !== "endpoint") return provider;
  return "openai-compatible";
}
