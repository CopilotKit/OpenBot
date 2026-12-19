/**
 * Finishing setting up on the phone: what a signed-in person still has to do before OpenBot Mobile works for them,
 * decided as the web app decides it (app/src/routes/_authed.tsx), from the server's own verdicts and never from a
 * version.
 *
 * 1. The terms (getServiceTerms): the server says `acceptanceNeeded`.
 * 2. Onboarding (getPerson): the person's `onboarding` is tracked and not finished.
 * 3. Their AI (getPersonalAiConnection): the server requires one (OpenBot Cloud) and their runs have none.
 *
 * It imports nothing from the phone, so the decisions are tested without one (tests/setup.test.ts).
 */
import type {
  AiConnectionInput,
  AiConnectionLogin,
  AiConnectionProvider,
  Person,
  PersonalAiConnection,
  ServiceTerms,
} from "./api/generated/model";
import {
  type BrandedProvider,
  PROVIDER_BRANDS,
} from "./shared-copy/ai-provider-brands";
import {
  addressIn,
  bedrockRegionOf,
  ENDPOINT_PRESETS,
  type EndpointPreset,
  shownFirst,
} from "./shared-copy/ai-providers";

/** What one question to the server came back with. */
export type Answer<T> =
  | { kind: "answered"; value: T }
  /** An OpenBot older than the question: the operation isn't there. Read as nothing to do. */
  | { kind: "missing" }
  /**
   * The question failed. `status` is the server's refusal, when it answered one; with none, it never reached the
   * server (no network) or the phone couldn't ask yet (no organization to ask in).
   */
  | {
      kind: "failed";
      message: string;
      status?: number;
      /** How long the server asked the phone to wait before asking again, in milliseconds, when it was refused as too many. */
      retryAfterMs?: number;
    };

function statusOf(error: unknown): number | undefined {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : undefined;
}

function retryAfterOf(error: unknown): number | undefined {
  const wait = (error as { retryAfterMs?: unknown } | null)?.retryAfterMs;
  return typeof wait === "number" ? wait : undefined;
}

function codeOf(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : undefined;
}

/**
 * Whether a refusal is an OpenBot older than the operation: the address isn't served (404 with the API's plain
 * NOT_FOUND, or with no code at all), or the method isn't (405, 501). Any other 404 is about this request, such as
 * the person or the organization it names, and fails like any other refusal.
 */
export function missingOperation(error: unknown): boolean {
  const status = statusOf(error);
  if (status === 405 || status === 501) return true;
  if (status !== 404) return false;
  const code = codeOf(error);
  return code === undefined || code === "NOT_FOUND";
}

/** Ask one question, and read its failure as an answer. */
export async function ask<T>(question: () => Promise<T>): Promise<Answer<T>> {
  try {
    return { kind: "answered", value: await question() };
  } catch (error) {
    if (missingOperation(error)) return { kind: "missing" };
    const status = statusOf(error);
    const retryAfterMs = retryAfterOf(error);
    return {
      kind: "failed",
      message: error instanceof Error ? error.message : String(error),
      ...(status === undefined ? {} : { status }),
      ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    };
  }
}

/** Asked again after a refusal as too many with no Retry-After, and at the longest. */
const ASK_AGAIN_FIRST_MS = 5_000;
const ASK_AGAIN_LONGEST_MS = 60_000;

/**
 * When to ask the server again by itself, in milliseconds, or null to wait for the person: a question refused as too
 * many is asked again once the wait the server asked for is over, so the terms come up on their own and Try again
 * isn't pressed into another refusal.
 */
export function askAgainAfter(facts: SetupFacts): number | null {
  const waits = [facts.terms, facts.person, facts.ai].flatMap((answer) =>
    answer.kind === "failed" && answer.status === 429
      ? [answer.retryAfterMs ?? ASK_AGAIN_FIRST_MS]
      : [],
  );
  if (waits.length === 0) return null;
  return Math.min(Math.max(...waits, 1_000), ASK_AGAIN_LONGEST_MS);
}

/** The three answers the gate decides from. */
export type SetupFacts = {
  terms: Answer<ServiceTerms>;
  person: Answer<Person>;
  ai: Answer<PersonalAiConnection>;
};

/** How the gate asks each question. Stood in for in the tests. */
export type SetupQuestions = {
  terms: () => Promise<ServiceTerms>;
  person: () => Promise<Person>;
  ai: () => Promise<PersonalAiConnection>;
};

/** Ask all three at once. Never throws: each failure is an answer of its own. */
export async function askSetupFacts(
  questions: SetupQuestions,
): Promise<SetupFacts> {
  const [terms, person, ai] = await Promise.all([
    ask(questions.terms),
    ask(questions.person),
    ask(questions.ai),
  ]);
  return { terms, person, ai };
}

/** Whether onboarding is tracked for this person and not finished. Null `onboarding` is nothing to finish. */
export function needsOnboarding(person: Pick<Person, "onboarding">): boolean {
  const onboarding = person.onboarding;
  return (
    onboarding !== null &&
    onboarding !== undefined &&
    onboarding.completedAt === null
  );
}

/** Whether the person has to connect an AI before Bots work for them: the server's two verdicts, never recomputed. */
export function needsAiConnection(
  personal: Pick<PersonalAiConnection, "required" | "uses"> | null | undefined,
): boolean {
  return personal?.required === true && personal.uses === "none";
}

/** A step of finishing setting up, in the order the person meets them. */
export type SetupStep = "terms" | "onboarding" | "ai";

/**
 * The step the person has to take next, or null when the app is theirs to use.
 *
 * - Terms come first. A refusal the server answered reads as terms to agree to, as on the web: letting somebody in
 *   because the question failed would let them use OpenBot Cloud without agreeing, so the terms step says it failed
 *   and offers Try again. A question that never reached the server (no network) blocks nothing: the app's screens say
 *   that themselves, and the gate asks again.
 * - Onboarding next, and the person's own record decides it. Unanswered, nothing is blocked.
 * - Then the AI, for somebody who finished onboarding before that step existed, or whose organization's AI went away.
 *   Unanswered, it isn't required: only OpenBot Cloud requires one, and it answers.
 */
export function nextSetupStep(facts: SetupFacts): SetupStep | null {
  const { terms, person, ai } = facts;
  if (terms.kind === "answered" && terms.value.acceptanceNeeded === true)
    return "terms";
  if (terms.kind === "failed" && terms.status !== undefined) return "terms";
  if (person.kind === "answered" && needsOnboarding(person.value))
    return "onboarding";
  if (ai.kind === "answered" && needsAiConnection(ai.value)) return "ai";
  return null;
}

/**
 * Each onboarding step by id, with the number the server keeps for it (advanceOnboarding). The web app's numbers
 * (app/src/routes/_authed/onboarding.tsx), so a person who starts on one and goes on on the other is where they left
 * off. `selfhost` is OpenBot for Business, shown only to somebody trying OpenBot on their own computer, never here.
 */
export const STEP_NUMBER = { welcome: 1, selfhost: 2, name: 3, ai: 4 } as const;
type AnyStepId = keyof typeof STEP_NUMBER;
const ORDER: readonly AnyStepId[] = ["welcome", "ai", "selfhost", "name"];

/** The onboarding steps the phone shows. */
export type OnboardingStepId = "welcome" | "ai" | "name";

/** Whether the person already has a real name: one they or their sign-in gave, and not only their address. */
export function nameKnown(
  person: Pick<Person, "name" | "email" | "needsName">,
): boolean {
  const name = person.name?.trim();
  return person.needsName !== true && Boolean(name) && name !== person.email;
}

/**
 * The onboarding steps this person has, decided once when they arrive. Somebody who finished onboarding and only has
 * an AI to connect has that one step. Otherwise Welcome, then Connect your AI where one is needed, then their name
 * where it isn't known.
 */
export function onboardingSteps(
  person: Pick<Person, "onboarding" | "name" | "email" | "needsName"> | null,
  personal: Pick<PersonalAiConnection, "required" | "uses"> | null,
): OnboardingStepId[] {
  const aiNeeded = needsAiConnection(personal);
  if (!person || !needsOnboarding(person)) return aiNeeded ? ["ai"] : [];
  return [
    "welcome",
    ...(aiNeeded ? (["ai"] as const) : []),
    ...(nameKnown(person) ? [] : (["name"] as const)),
  ];
}

function stepForNumber(step: number | undefined): AnyStepId | null {
  const found = Object.entries(STEP_NUMBER).find(([, at]) => at === step);
  return found ? (found[0] as AnyStepId) : null;
}

/**
 * Where the person picks up: the step the server kept for them, else the first. A kept step they don't have (OpenBot
 * for Business, a name now known, an AI now connected) reads as the next one they have, or the last. Nothing after
 * Connect your AI is reachable until an AI is connected.
 */
export function resumeStep(
  ids: readonly OnboardingStepId[],
  savedStep: number | undefined,
  aiConnected: boolean,
): OnboardingStepId | undefined {
  const saved = stepForNumber(savedStep);
  if (!saved) return ids[0];
  const found = (ids as readonly AnyStepId[]).includes(saved)
    ? (saved as OnboardingStepId)
    : (ids.find((id) => ORDER.indexOf(id) > ORDER.indexOf(saved)) ??
      ids[ids.length - 1]);
  if (
    found &&
    ids.includes("ai") &&
    !aiConnected &&
    ids.indexOf(found) > ids.indexOf("ai")
  )
    return "ai";
  return found;
}

/**
 * Who connects the AI here, by the web app's rules. Where a person can have their own (OpenBot Cloud, `available`),
 * everybody connects their own, admins included. Elsewhere the organization's AI is the only one: an admin connects
 * it for everyone (`editable`), and anybody else asks an admin.
 */
export type AiConnectMode = "personal" | "organization" | "ask-admin";

export function aiConnectMode(
  personal: Pick<PersonalAiConnection, "available"> | null,
  organizationEditable: boolean,
): AiConnectMode {
  if (personal?.available === true) return "personal";
  return organizationEditable ? "organization" : "ask-admin";
}

/** A provider the phone connects with a key, the web app's words for it (app/src/lib/ai-connection/providers.ts). */
export type PhoneProvider = {
  id: AiConnectionProvider;
  /** Its name as its owner writes it (shared/ai-provider-brands.ts). */
  name: string;
  summary: string;
  login: Extract<AiConnectionLogin, "api-key" | "endpoint">;
  /**
   * What a named provider's endpoint fills in (shared/ai-providers.ts): its address, model and key page, so the
   * person types only the key. Where the address is the person's own (`ownAddress`: a LiteLLM proxy), the form
   * starts from `baseUrl` and asks for the address, the model and, if it needs one, the key. Where the provider has
   * an address per region (`regions`: Amazon Bedrock), the form asks for the region and the key.
   */
  preset?: EndpointPreset;
};

/**
 * Each provider the phone offers, with its way in and the web app's `keySummary` for it, in the web app's order
 * (app/src/lib/ai-connection/providers.ts `AI_PROVIDERS`): every one with a key or an address to give.
 * Cloudflare's only way in is a sign-in OpenBot Desktop runs, so the phone has nothing to offer for it. A sign-in
 * (a ChatGPT or Claude plan, a Grok account) is offered beside the key where the server runs it
 * (./ai-sign-in.ts). tests/setup.test.ts holds this to the web app's list.
 */
const PHONE_ROWS: readonly [
  BrandedProvider & AiConnectionProvider,
  PhoneProvider["login"],
  string,
][] = [
  ["openai", "api-key", "Use an OpenAI API key."],
  ["anthropic", "api-key", "Use an Anthropic API key."],
  ["google", "endpoint", "Use a Google AI Studio key for the Gemini API."],
  ["xai", "endpoint", "Use a Grok API key."],
  [
    "openrouter",
    "endpoint",
    "Use an OpenRouter API key for models from many providers.",
  ],
  [
    "openai-compatible",
    "endpoint",
    "Azure, Bedrock, Mistral, DeepSeek, Ollama, vLLM or your own.",
  ],
  [
    "litellm",
    "endpoint",
    "Use your own LiteLLM proxy for models from many providers.",
  ],
  [
    "trustedrouter",
    "endpoint",
    "Use a TrustedRouter API key for models from many providers.",
  ],
  [
    "privatemode",
    "endpoint",
    "Use a Privatemode AI API key for models run in confidential computing.",
  ],
  [
    "bedrock",
    "endpoint",
    "Use an Amazon Bedrock API key for models in your AWS account.",
  ],
];

/** The providers, in the web app's order, named as their owners name them, each with its preset. */
export const PHONE_PROVIDERS: readonly PhoneProvider[] = PHONE_ROWS.map(
  ([id, login, summary]) => {
    const preset = ENDPOINT_PRESETS[id];
    return {
      id,
      name: PROVIDER_BRANDS[id].name,
      summary,
      login,
      ...(preset ? { preset } : {}),
    };
  },
);

/**
 * The providers a list shows before "Show more", in order, and the rest after it, as every picker does
 * (shared/ai-providers.ts `PROVIDERS_SHOWN_FIRST`). The list opens with the rest showing when the provider Bots use
 * now is among them, so its check is never hidden.
 */
export function providersShownFirst(using?: string | null): {
  first: PhoneProvider[];
  more: PhoneProvider[];
  startsOpen: boolean;
} {
  const { first, more } = shownFirst(PHONE_PROVIDERS);
  return {
    first,
    more,
    startsOpen: more.some((one) => one.id === using),
  };
}

/** A provider's name, by its id. One this app doesn't know is shown by its id (the list grows). */
export function providerName(id: string | null | undefined): string {
  return PHONE_PROVIDERS.find((one) => one.id === id)?.name ?? id ?? "Your AI";
}

/** The spec's pattern for an endpoint's address: http or https, with nothing in it that signs in. */
const ENDPOINT_ADDRESS = /^https?:\/\/[^@/?#]+([/?#].*)?$/;

export function isEndpointAddress(address: string): boolean {
  return ENDPOINT_ADDRESS.test(address.trim());
}

/**
 * What the person typed on the form. `region` is the code of the region picked, for a provider with an address per
 * region (Amazon Bedrock's AWS Region); empty for any other.
 */
export type KeyForm = {
  apiKey: string;
  baseUrl: string;
  model: string;
  region: string;
};

/** Whether the address is the person's own to type: an endpoint of their own, or a LiteLLM proxy. */
export function asksForAddress(provider: PhoneProvider): boolean {
  return (
    provider.login === "endpoint" &&
    (!provider.preset || provider.preset.ownAddress === true)
  );
}

/**
 * Whether the form asks for a model by name: only where the address is the person's own, whose model names are
 * theirs. A named provider's key asks for none, since the picker offers every model the provider lists once it's
 * connected; it sends the preset's.
 */
export function asksForModel(provider: PhoneProvider): boolean {
  return asksForAddress(provider);
}

/** A connection kept for the person, as the server lists it (`saved`): enough to find the region it was used in. */
type Kept = {
  provider: string;
  login: string;
  endpointHost: string | null;
};

/**
 * The form a provider's page starts with. A provider with its own address starts at its preset's address (a LiteLLM
 * proxy's usual one) with the model left to the person. A provider with an address per region starts in the region
 * its kept key was used in, so connecting again changes nothing the person didn't, else in its first region.
 */
export function startingForm(
  provider: PhoneProvider | null,
  kept: readonly Kept[] = [],
): KeyForm {
  const preset = provider?.preset;
  const keptRegion = kept
    .filter((one) => one.provider === provider?.id && one.login === "endpoint")
    .map((one) => bedrockRegionOf(one.endpointHost))
    .find((code) => preset?.regions?.some((one) => one.code === code));
  return {
    apiKey: "",
    baseUrl: preset?.ownAddress ? preset.baseUrl : "",
    model: preset?.model ?? "",
    region: keptRegion ?? preset?.regions?.[0]?.code ?? "",
  };
}

/**
 * The request a filled form sends, or null while it is missing something. A key for every named provider, at its
 * own address (in the region picked, where it has one per region) with its preset's model; an address and a model
 * for an address of the person's own, where the key is theirs to leave out.
 *
 * Amazon Bedrock pairs a model with the region it is called in, so a connection moved to another region always
 * names the preset's model, the global inference profile every region the form offers can call, as the web app
 * does (`sameRegionAsSaved` in app/src/components/settings/ai-connection-chooser.tsx).
 */
export function connectionInput(
  provider: PhoneProvider,
  form: KeyForm,
): AiConnectionInput | null {
  const apiKey = form.apiKey.trim();
  if (provider.login === "api-key")
    return apiKey ? { provider: provider.id, login: "api-key", apiKey } : null;
  const preset = provider.preset;
  const own = asksForAddress(provider);
  const model = own
    ? form.model.trim()
    : preset?.regions
      ? preset.model
      : form.model.trim() || preset?.model || "";
  const baseUrl =
    !own && preset ? addressIn(preset, form.region) : form.baseUrl.trim();
  if (!model || !isEndpointAddress(baseUrl)) return null;
  if (!own && !apiKey) return null;
  return {
    provider: provider.id,
    login: "endpoint",
    baseUrl,
    model,
    ...(apiKey ? { apiKey } : {}),
  };
}

/**
 * What the server says, word for word, when a run has no AI: on OpenBot Cloud, the person has none of their own and
 * their organization none for everyone (NO_PERSONAL_AI_CONNECTION); elsewhere, the organization has none
 * (NO_AI_CONNECTION). The web app reads the same sentences (app/src/components/channels/add-model-key-link.tsx).
 */
export const NO_PERSONAL_AI_CONNECTION =
  "Connect your AI to use Bots. An admin can also set one up for everyone in your organization.";
export const NO_AI_CONNECTION =
  "This organization doesn't have an AI connection yet. An admin can add a model key in Admin, under Vault.";

/** Where the phone connects an AI from anywhere in the app: app/setup/ai.tsx. */
export const CONNECT_YOUR_AI_ROUTE = "/setup/ai";

/**
 * For a conversation whose run failed: where to send the person to fix it, when the failure is that no AI is
 * connected, else null. The screen there decides who connects what (`aiConnectMode`), so a member of an organization
 * whose admin sets the AI is told to ask them. Link it as a "Connect your AI" button beside the failure.
 */
export function connectAiRouteFor(
  reason: string | null | undefined,
): typeof CONNECT_YOUR_AI_ROUTE | null {
  const said = reason?.trim();
  return said === NO_PERSONAL_AI_CONNECTION || said === NO_AI_CONNECTION
    ? CONNECT_YOUR_AI_ROUTE
    : null;
}
