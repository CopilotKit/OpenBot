import {
  type EndpointPreset,
  ENDPOINT_PRESETS as SHARED_PRESETS,
  shownFirst,
} from "@openbot/shared/ai-providers";
import type {
  AiConnectionLogin,
  AiConnectionProvider,
  AiConnectionProviderAnswer,
} from "@/lib/api/generated/model";

/**
 * The providers Settings offers for the AI connection, in the setup window's order and words: the
 * six it shows first, then the ones behind "Show more" (`providersShownFirst`).
 *
 * The same list as Desktop's setup window (`catalogue()` in desktop/src-tauri/src/provider.rs), so
 * a person sees the same rows in the app as at setup; ai-connection-providers.test.ts holds the two
 * in step. Kept here as well because a plain browser has no Desktop to ask.
 */
export type AiProvider = {
  id: AiConnectionProvider;
  name: string;
  summary: string;
  /**
   * What the row says where only keys and addresses are offered (a plain browser): the setup
   * window's summary names plans and sign-ins this page can't offer there.
   */
  keySummary: string;
  /** The ways in, in the order the setup window offers them. The first one a page can offer is its default. */
  logins: AiConnectionLogin[];
  /** The vendored mark's id (shared/marks), or null for the row that stands for every provider. */
  mark: string | null;
  /**
   * Its name where one word has to fit the room a mark would take (the model picker's providers
   * rail and row), for a provider named alone. `name` when absent.
   */
  shortName?: string;
};

export const AI_PROVIDERS: AiProvider[] = [
  {
    id: "openai",
    name: "OpenAI",
    summary: "Sign in with ChatGPT Plus, Pro, Team or Enterprise.",
    keySummary: "Use an OpenAI API key.",
    logins: ["plan", "api-key"],
    mark: "openai",
  },
  {
    id: "anthropic",
    name: "Anthropic",
    summary: "Sign in with a Claude Pro, Max, Team or Enterprise plan.",
    keySummary: "Use an Anthropic API key.",
    logins: ["plan", "api-key"],
    mark: "anthropic",
  },
  {
    id: "google",
    name: "Google Gemini",
    summary: "Use a Google AI Studio key for the Gemini API.",
    keySummary: "Use a Google AI Studio key for the Gemini API.",
    // An API key only: a Google sign-in saved before reads `sign-in-retired` (GOOGLE_SIGN_IN_ENDED).
    logins: ["endpoint"],
    mark: null,
    shortName: "Gemini",
  },
  {
    id: "xai",
    name: "Grok",
    summary: "Use a Grok API key or sign in to your Grok account.",
    keySummary: "Use a Grok API key.",
    logins: ["endpoint", "oauth"],
    mark: null,
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    summary: "Use an OpenRouter API key for models from many providers.",
    keySummary: "Use an OpenRouter API key for models from many providers.",
    logins: ["endpoint"],
    mark: "openrouter",
  },
  {
    id: "openai-compatible",
    name: "Any OpenAI-compatible endpoint",
    summary: "Azure, Bedrock, Mistral, DeepSeek, Ollama, vLLM or your own.",
    keySummary: "Azure, Bedrock, Mistral, DeepSeek, Ollama, vLLM or your own.",
    logins: ["endpoint"],
    mark: null,
  },
  {
    id: "litellm",
    name: "LiteLLM",
    summary: "Use your own LiteLLM proxy for models from many providers.",
    keySummary: "Use your own LiteLLM proxy for models from many providers.",
    logins: ["endpoint"],
    mark: "litellm",
  },
  {
    id: "trustedrouter",
    name: "TrustedRouter",
    summary: "Use a TrustedRouter API key for models from many providers.",
    keySummary: "Use a TrustedRouter API key for models from many providers.",
    logins: ["endpoint"],
    mark: "trustedrouter",
  },
  {
    id: "privatemode",
    name: "Privatemode AI",
    summary:
      "Use a Privatemode AI API key for models run in confidential computing.",
    keySummary:
      "Use a Privatemode AI API key for models run in confidential computing.",
    logins: ["endpoint"],
    mark: "privatemode",
  },
  {
    id: "cloudflare",
    name: "Cloudflare",
    summary:
      "Sign in with Cloudflare to use AI Gateway models on your credits.",
    // Never drawn: the row has no key or address to offer, so a plain browser does not list it.
    keySummary:
      "Sign in with Cloudflare to use AI Gateway models on your credits.",
    logins: ["oauth"],
    mark: "cloudflare",
  },
  {
    id: "bedrock",
    name: "Amazon Bedrock",
    summary: "Use an Amazon Bedrock API key for models in your AWS account.",
    keySummary: "Use an Amazon Bedrock API key for models in your AWS account.",
    logins: ["endpoint"],
    mark: null,
    shortName: "Bedrock",
  },
];

/**
 * The address, model and key page a named provider's endpoint row fills in, the same ones the
 * setup window fills (shared/ai-providers.ts). The person types only the key, except where the
 * address is their own (`ownAddress`: a LiteLLM proxy), where the row starts from the provider's
 * default address and asks for the address, the model and, if it needs one, the key.
 */
export const ENDPOINT_PRESETS = SHARED_PRESETS as Partial<
  Record<AiConnectionProvider, EndpointPreset>
>;

/** A named provider's preset whose address is the provider's own: the row asks for the key alone. */
export function fixedPreset(
  id: AiConnectionProvider | null | undefined,
): EndpointPreset | undefined {
  const preset = id ? ENDPOINT_PRESETS[id] : undefined;
  return preset && !preset.ownAddress ? preset : undefined;
}

/**
 * The rows a list shows before "Show more", in order, and the rest after it (shared/ai-providers.ts
 * `PROVIDERS_SHOWN_FIRST`).
 */
export function providersShownFirst<Row extends { id: string }>(
  rows: readonly Row[],
): { first: Row[]; more: Row[] } {
  return shownFirst(rows);
}

/**
 * The model a sign-in row starts with where the provider has no endpoint preset to take it from.
 * Cloudflare's AI Gateway names a model by who serves it (`provider/model`), and this is the one
 * new Bots run on (shared/model-providers.json), as the setup window's `signInModels`.
 */
export const SIGN_IN_MODELS: Partial<Record<AiConnectionProvider, string>> = {
  cloudflare: "openai/gpt-5.5",
};

/**
 * The providers whose Desktop sign-in is offered only where the server says it serves it
 * (the deployment answer's `desktopSignIns`). xAI's is not held to it: every server that takes a
 * Desktop sign-in serves xAI's, and one from before `desktopSignIns` names nothing.
 */
const SERVED_SIGN_INS: readonly AiConnectionProvider[] = ["cloudflare"];

/**
 * The ways in a page can offer. A plan or a sign-in runs in OpenBot Desktop, which holds what renews
 * it, so a plain browser offers keys and addresses only. `served` is the server's `desktopSignIns`:
 * a sign-in Desktop can run and this OpenBot would not serve is not offered.
 */
export function loginsHere(
  provider: AiProvider,
  inDesktop: boolean,
  served: readonly string[] = [],
): AiConnectionLogin[] {
  return provider.logins.filter((login) => {
    if (login === "api-key" || login === "endpoint") return true;
    if (!inDesktop) return false;
    return (
      login !== "oauth" ||
      !SERVED_SIGN_INS.includes(provider.id) ||
      served.includes(provider.id)
    );
  });
}

/**
 * The ways in for a person's own AI: the provider's sign-in first where the server runs it itself
 * (`signIns`), then the provider's key or address. The sign-in is the one the setup window offers
 * for that provider: a ChatGPT or Claude plan (`plan`), or an xAI sign-in
 * (`oauth`). A provider with no sign-in here (Google Gemini) is offered its key alone, whatever
 * an older server lists. The server keeps it for the person and renews it, so it is never one OpenBot Desktop
 * holds, even inside Desktop: the server runs the person's Bots.
 */
export function personalLogins(
  provider: AiProvider,
  signIns: readonly AiConnectionProviderAnswer[],
): AiConnectionLogin[] {
  const signIn = signIns.includes(provider.id)
    ? provider.logins.find((login) => login === "plan" || login === "oauth")
    : undefined;
  return [...(signIn ? [signIn] : []), ...loginsHere(provider, false)];
}

/**
 * The providers whose sign-in an admin on OpenBot Cloud may share as the organization's AI: an xAI
 * sign-in (replaceAiConnection with `oauth`). A ChatGPT or Claude plan is one person's sign-in, so
 * it is never the organization's AI there (AI_CONNECTION_PLAN_PERSONAL): an API key is.
 */
const SHAREABLE: readonly AiConnectionProvider[] = ["xai"];

/**
 * A Google sign-in for Gemini saved before Gemini took an API key only: listed with its problem
 * `sign-in-retired`, and fixed by saving a Gemini API key on the same connection.
 */
export const GOOGLE_SIGN_IN_ENDED = {
  title: "Google sign-in for Gemini has ended",
  body: "Add a Gemini API key to keep your Bots running on Gemini.",
  action: "Add a Gemini API key",
} as const;

/** Whether a connection's problem is a retired Google sign-in (GOOGLE_SIGN_IN_ENDED). */
export function signInRetired(
  connection: { problem?: { code: string } | null } | null | undefined,
): boolean {
  return connection?.problem?.code === "sign-in-retired";
}

/**
 * A connection saved for a provider OpenBot no longer offers: still listed under the id it was saved
 * with (one this app may not know, shown by its id), never ready, with nothing listed and the
 * problem `provider-retired`. Nothing on it fixes it, so no picker offers it and no page offers to
 * sign in again or replace its key. It is removed on its page, and another AI connected.
 */
export const PROVIDER_RETIRED = {
  title: "No longer offered",
  /** Where a conversation leads: the connection's page, where it is removed. */
  remove: "Remove it",
  connect: "Connect another AI",
} as const;

/**
 * The organization's Claude or ChatGPT plan where several people use OpenBot (`personal-plan`). A
 * plan is one person's sign-in, so it runs only the Bots of the person who signed in, and nobody
 * else's. The organization's AI there is an API key: the fix is to connect one.
 */
export const PERSONAL_PLAN = {
  title: "Your organization needs an API key",
  connect: "Connect an API key",
} as const;

/** Whether a connection is a plan that runs only for the person who signed in (PERSONAL_PLAN). */
export function personalPlan(
  connection: { problem?: { code: string } | null } | null | undefined,
): boolean {
  return connection?.problem?.code === "personal-plan";
}

/**
 * Where a provider's own account is topped up, for a connection the provider says is out of credit
 * or over its spending limit: each provider's own billing page, as its docs link it (checked
 * 2026-12-09). Claude Code sends a person out of credit to Anthropic's the same way ("Credit balance
 * too low · Add funds: https://platform.claude.com/settings/billing", code.claude.com/docs/en/errors).
 * A provider not listed here (a gateway, an address of the person's own) has no one page to send
 * them to: the connection's page in Settings is the way on there.
 */
const BILLING_PAGES: Partial<Record<AiConnectionProvider, string>> = {
  openai: "https://platform.openai.com/settings/organization/billing/overview",
  anthropic: "https://platform.claude.com/settings/billing",
  // aistudio.google.com/docs/billing: "the AI Studio Billing page", where prepay credits are bought.
  google: "https://aistudio.google.com/billing",
  // docs.grok.com/console/billing: "Purchase credits via Billing -> API spend management".
  xai: "https://console.x.ai/team/default/billing",
};

/** The provider's own billing page, or null where there is no one page to send a person to. */
export function billingPage(
  provider: AiConnectionProviderAnswer | null | undefined,
): string | null {
  return provider
    ? (BILLING_PAGES[provider as AiConnectionProvider] ?? null)
    : null;
}

/** Whether a connection's provider is one OpenBot no longer offers (PROVIDER_RETIRED). */
export function providerRetired(
  connection: { problem?: { code: string } | null } | null | undefined,
): boolean {
  return connection?.problem?.code === "provider-retired";
}

/**
 * The ways in for the organization's AI on OpenBot Cloud in a plain browser: the admin's own
 * sign-in first, exactly as Connect your AI offers it, where it can be shared; then the key or
 * address.
 */
export function sharedLogins(
  provider: AiProvider,
  signIns: readonly AiConnectionProviderAnswer[],
): AiConnectionLogin[] {
  return SHAREABLE.includes(provider.id)
    ? personalLogins(provider, signIns)
    : loginsHere(provider, false);
}

/** What a person calls a provider's sign-in: "Claude plan", "ChatGPT plan", "Google sign-in". */
export function signInWords(
  provider: AiConnectionProviderAnswer,
  login: AiConnectionLogin,
): string {
  if (login === "plan")
    return provider === "anthropic" ? "Claude plan" : "ChatGPT plan";
  return `${provider === "google" ? "Google" : (providerById(provider)?.name ?? provider)} sign-in`;
}

/** Whether a way in is a sign-in in the browser: a plan or a provider's own. */
export function isSignIn(login: AiConnectionLogin | null): boolean {
  return login === "plan" || login === "oauth";
}

/**
 * The row for a provider, by its id. The server's answer can name a provider this app doesn't know
 * (the list grows, api/README.md "Enums that grow"): that one has no row, and is shown by its id.
 */
export function providerById(
  id: AiConnectionProviderAnswer | null | undefined,
): AiProvider | undefined {
  return AI_PROVIDERS.find((provider) => provider.id === id);
}

/** The host of an address, or null when it isn't one. */
export function hostOf(address: string): string | null {
  try {
    return new URL(address.trim()).host || null;
  } catch {
    return null;
  }
}

/** Whether an address is one the API takes: http or https, with no user name or password in it. */
export function isEndpointAddress(address: string): boolean {
  try {
    const url = new URL(address.trim());
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.host.length > 0 &&
      url.username === "" &&
      url.password === ""
    );
  } catch {
    return false;
  }
}
