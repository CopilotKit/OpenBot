/**
 * Written by scripts/generate-mobile-shared.ts from shared/ai-provider-brands.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * Every AI provider OpenBot names, as its owner names it, and the mark its owner gives for that use,
 * with where each was read. The one record of both: the web app's list
 * (app/src/lib/ai-connection/providers.ts) and OpenBot Desktop's catalogue
 * (desktop/src-tauri/src/provider.rs) are held to it by app/tests/ai-connection-providers.test.ts,
 * and every mark named here is pinned by its artwork's hash in shared/marks.test.ts, so a name or a
 * logo can't drift from the owner's own.
 *
 * Audited against each owner's brand page on 2026-12-10. A provider whose owner gives no mark we
 * may use has `mark: null`, with why, and shows its name beside OpenBot's neutral sparkles in the
 * web app and OpenBot Desktop, as shared/marks/README.md sets out: a letter or mark we drew, or
 * another product's mark, would read as the provider's own.
 */

export type ProviderBrand = {
  /** The name, spelt and capitalised as its owner writes it. */
  name: string;
  /** The vendored mark's id (shared/marks/<id>.svg), or null where there is none we may use. */
  mark: string | null;
  /** The owner's page the name and the mark were read from. */
  source: string;
  /** Why there is no mark, where there is none. */
  noMark?: string;
};

export const PROVIDER_BRANDS = {
  openai: {
    name: "OpenAI",
    mark: "openai",
    // The Blossom, black, from the logo pack on OpenAI's brand page (openai-logos.zip,
    // OAI_OpenAI-Blossom_Black.svg).
    source: "https://openai.com/brand/",
  },
  anthropic: {
    name: "Anthropic",
    mark: "anthropic",
    // The Anthropic symbol in Slate, from the press kit ("Anthropic symbol - Slate.svg"); the
    // trademark guidelines allow no change of colour, font or proportion.
    source: "https://www.anthropic.com/press-kit",
  },
  google: {
    // Google's own attribution is "Built with Google Gemini" (Google Cloud co-branding guidelines).
    name: "Google Gemini",
    mark: null,
    source:
      "https://partnermarketinghub.withgoogle.com/brands/google/trademarks-and-terms/google-trademarks-list/",
    noMark:
      "Google gives Gemini's icon only to signed-in partners, with its permission, and says not to use the Google G in a business's product.",
  },
  xai: {
    // xAI is now SpaceXSI, which names its trademarks "SpaceXSI" and "Grok", and its API the Grok
    // API ("Build with the Grok API", docs.grok.com). The row is named for the product people
    // know, Grok (David's decision of 2026-12-10); its id stays `xai`, so every connection saved
    // and every released app reads it as before.
    name: "Grok",
    mark: null,
    source: "https://spacexsi.com/legal/brand-guidelines",
    noMark:
      "SpaceXSI's brand kit holds SpaceX's marks alone, with no Grok mark for this use, and the old xAI mark is retired.",
  },
  openrouter: {
    name: "OpenRouter",
    mark: "openrouter",
    source: "https://openrouter.ai/brand",
  },
  "openai-compatible": {
    name: "Any OpenAI-compatible endpoint",
    mark: null,
    source: "https://platform.openai.com/docs/api-reference",
    noMark:
      "It stands for every provider that speaks OpenAI's API, so no one vendor's mark is true of it.",
  },
  litellm: {
    name: "LiteLLM",
    mark: "litellm",
    source: "https://github.com/BerriAI/litellm",
  },
  trustedrouter: {
    // "Write the name as TrustedRouter, one word with a capital T and R."
    name: "TrustedRouter",
    mark: "trustedrouter",
    source: "https://trustedrouter.com/media-kit",
  },
  privatemode: {
    // Its site's own title: "Privatemode AI: The always encrypted AI service".
    name: "Privatemode AI",
    mark: "privatemode",
    source: "https://www.privatemode.ai/",
  },
  cloudflare: {
    // Shown in OpenBot Desktop alone. Its mark is still @lobehub/icons-static-svg's copy
    // (shared/marks/README.md), not yet checked against Cloudflare's own logo files.
    name: "Cloudflare",
    mark: "cloudflare",
    source: "https://www.cloudflare.com/trademark/",
  },
  bedrock: {
    // AWS's trademark list names "Amazon Bedrock", never a bare "Bedrock" or "AWS Bedrock".
    name: "Amazon Bedrock",
    mark: null,
    source: "https://aws.amazon.com/trademark-guidelines/",
    noMark:
      "AWS asks that a reference to its services be in plain text only (no logos); its service icons are licensed for architecture diagrams.",
  },
} as const satisfies Record<string, ProviderBrand>;

export type BrandedProvider = keyof typeof PROVIDER_BRANDS;
