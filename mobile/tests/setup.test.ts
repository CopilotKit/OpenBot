/**
 * Finishing setting up on the phone (src/setup.ts): which step a signed-in person meets next, decided from the
 * server's verdicts as the web app decides it, and an OpenBot older than a question never holding anybody out. The
 * server is stood in for by the questions the gate asks, handed in.
 */
import { expect, test } from "bun:test";
import {
  providersShownFirst as providersWebShowsFirst,
  ENDPOINT_PRESETS as WEB_PRESETS,
  AI_PROVIDERS as WEB_PROVIDERS,
} from "../../app/src/lib/ai-connection/providers";
import { PROVIDER_BRANDS } from "../../shared/ai-provider-brands";
import type {
  Person,
  PersonalAiConnection,
  ServiceTerms,
} from "../src/api/generated/model";
import { providerName as groupName } from "../src/bot-settings";
import {
  aiConnectMode,
  askSetupFacts,
  asksForAddress,
  asksForModel,
  CONNECT_YOUR_AI_ROUTE,
  connectAiRouteFor,
  connectionInput,
  missingOperation,
  NO_AI_CONNECTION,
  NO_PERSONAL_AI_CONNECTION,
  nextSetupStep,
  onboardingSteps,
  PHONE_PROVIDERS,
  providersShownFirst,
  resumeStep,
  type SetupQuestions,
  startingForm,
} from "../src/setup";

/** A refusal as the phone's request function throws it (src/api/request.ts's ApiError). */
class Refusal extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

const TERMS_AGREED: ServiceTerms = {
  current: {
    version: "2026-11-21",
    termsOfServiceUrl: "https://open.bot/terms",
    acceptableUseUrl: "https://open.bot/acceptable-use",
  },
  accepted: { version: "2026-11-21", acceptedAt: "2026-11-21T10:00:00Z" },
  acceptanceNeeded: false,
};
const TERMS_NEEDED: ServiceTerms = {
  ...TERMS_AGREED,
  accepted: null,
  acceptanceNeeded: true,
};

const PERSON: Person = {
  id: "p_1",
  email: "sam@example.com",
  name: "Sam",
  image: null,
  role: "owner",
  needsName: false,
  onboarding: { step: 4, completedAt: "2026-11-21T10:05:00Z" },
  providers: ["google"],
  lastSignedInAt: null,
  revoked: false,
  configuredAdmin: false,
};
const NEW_PERSON: Person = {
  ...PERSON,
  name: "sam@example.com",
  needsName: true,
  onboarding: { step: 0, completedAt: null },
};

const AI_CONNECTED: PersonalAiConnection = {
  connection: {
    provider: "openai",
    login: "api-key",
    model: null,
    endpointHost: null,
    keySet: true,
    ready: true,
    source: "stored",
    editable: true,
    saved: [],
    changedAt: null,
  },
  organization: { ready: false, provider: null },
  uses: "personal",
  required: true,
  available: true,
  signIns: ["openai", "anthropic"],
};
const AI_NONE: PersonalAiConnection = {
  ...AI_CONNECTED,
  connection: { ...AI_CONNECTED.connection, provider: null, login: null },
  uses: "none",
};

function questions(over: Partial<SetupQuestions> = {}): SetupQuestions {
  return {
    terms: async () => TERMS_AGREED,
    person: async () => PERSON,
    ai: async () => AI_CONNECTED,
    ...over,
  };
}

const refused = (status: number, code?: string) => async () => {
  throw new Refusal("Refused.", status, code);
};

test("somebody with everything done goes straight into the app", async () => {
  expect(nextSetupStep(await askSetupFacts(questions()))).toBeNull();
});

test("a brand-new OpenBot Cloud account meets the terms first, then onboarding", async () => {
  const fresh = questions({
    terms: async () => TERMS_NEEDED,
    person: async () => NEW_PERSON,
    ai: async () => AI_NONE,
  });
  expect(nextSetupStep(await askSetupFacts(fresh))).toBe("terms");
  const agreed = questions({
    person: async () => NEW_PERSON,
    ai: async () => AI_NONE,
  });
  expect(nextSetupStep(await askSetupFacts(agreed))).toBe("onboarding");
});

test("somebody who finished onboarding before Connect your AI existed has their AI to connect", async () => {
  const facts = await askSetupFacts(questions({ ai: async () => AI_NONE }));
  expect(nextSetupStep(facts)).toBe("ai");
});

test("an AI the server doesn't require, or one the organization provides, is nothing to connect", async () => {
  const notRequired = questions({
    ai: async () => ({ ...AI_NONE, required: false }),
  });
  expect(nextSetupStep(await askSetupFacts(notRequired))).toBeNull();
  const organizations = questions({
    ai: async () => ({ ...AI_NONE, uses: "organization" }),
  });
  expect(nextSetupStep(await askSetupFacts(organizations))).toBeNull();
});

test("an OpenBot older than every question holds nobody out", async () => {
  const older = questions({
    terms: refused(404),
    person: refused(405),
    ai: refused(404, "NOT_FOUND"),
  });
  const facts = await askSetupFacts(older);
  expect(facts.terms.kind).toBe("missing");
  expect(facts.person.kind).toBe("missing");
  expect(facts.ai.kind).toBe("missing");
  expect(nextSetupStep(facts)).toBeNull();
  expect(missingOperation(new Refusal("Not implemented.", 501))).toBe(true);
});

test("terms the server refused to read hold the person at the terms, where they can try again", async () => {
  const facts = await askSetupFacts(questions({ terms: refused(500) }));
  expect(facts.terms).toMatchObject({ kind: "failed", status: 500 });
  expect(nextSetupStep(facts)).toBe("terms");
  // A 404 about this request (the person isn't there) is a refusal, not an older OpenBot.
  const notFound = await askSetupFacts(
    questions({ terms: refused(404, "PERSON_NOT_FOUND") }),
  );
  expect(nextSetupStep(notFound)).toBe("terms");
});

test("a question that never reached the server blocks nothing", async () => {
  const offline = questions({
    terms: async () => {
      throw new TypeError("Network request failed");
    },
    person: async () => {
      throw new TypeError("Network request failed");
    },
    ai: async () => {
      throw new TypeError("Network request failed");
    },
  });
  expect(nextSetupStep(await askSetupFacts(offline))).toBeNull();
});

test("onboarding is Welcome, then Connect your AI where one is needed, then the name where it isn't known", () => {
  expect(onboardingSteps(NEW_PERSON, AI_NONE)).toEqual([
    "welcome",
    "ai",
    "name",
  ]);
  expect(onboardingSteps(NEW_PERSON, AI_CONNECTED)).toEqual([
    "welcome",
    "name",
  ]);
  const named = { ...NEW_PERSON, name: "Sam", needsName: false };
  expect(onboardingSteps(named, AI_CONNECTED)).toEqual(["welcome"]);
  // A name that is only the address isn't known.
  expect(
    onboardingSteps({ ...named, name: "sam@example.com" }, AI_CONNECTED),
  ).toEqual(["welcome", "name"]);
  // Somebody who finished onboarding has only their AI, or nothing.
  expect(onboardingSteps(PERSON, AI_NONE)).toEqual(["ai"]);
  expect(onboardingSteps(PERSON, AI_CONNECTED)).toEqual([]);
  // An OpenBot that doesn't track onboarding has none to do.
  expect(onboardingSteps({ ...NEW_PERSON, onboarding: null }, null)).toEqual(
    [],
  );
});

test("the person picks up where the server kept them, by the web app's numbers", () => {
  const all = ["welcome", "ai", "name"] as const;
  expect(resumeStep(all, 0, false)).toBe("welcome");
  expect(resumeStep(all, 1, false)).toBe("welcome");
  expect(resumeStep(all, 4, false)).toBe("ai");
  expect(resumeStep(all, 3, true)).toBe("name");
  // Nothing after Connect your AI until it is connected.
  expect(resumeStep(all, 3, false)).toBe("ai");
  // OpenBot for Business (2), which the phone never shows, reads as the next step the person has.
  expect(resumeStep(all, 2, true)).toBe("name");
  expect(resumeStep(["welcome", "name"], 4, true)).toBe("name");
  expect(resumeStep(["welcome"], 3, true)).toBe("welcome");
  // A number no step has starts at the beginning.
  expect(resumeStep(all, 99, false)).toBe("welcome");
});

test("everybody connects their own AI where they can; elsewhere an admin connects the organization's", () => {
  expect(aiConnectMode({ available: true }, false)).toBe("personal");
  expect(aiConnectMode({ available: true }, true)).toBe("personal");
  expect(aiConnectMode({ available: false }, true)).toBe("organization");
  expect(aiConnectMode({ available: false }, false)).toBe("ask-admin");
  expect(aiConnectMode(null, true)).toBe("organization");
  expect(aiConnectMode(null, false)).toBe("ask-admin");
});

test("a key form sends what the API asks for, and nothing while it is missing something", () => {
  const empty = { apiKey: "", baseUrl: "", model: "", region: "" };
  expect(connectionInput(byId("openai"), empty)).toBeNull();
  expect(
    connectionInput(byId("anthropic"), { ...empty, apiKey: " sk-ant " }),
  ).toEqual({ provider: "anthropic", login: "api-key", apiKey: "sk-ant" });
  expect(connectionInput(byId("google"), empty)).toBeNull();
  expect(connectionInput(byId("google"), { ...empty, apiKey: "AIza" })).toEqual(
    {
      provider: "google",
      login: "endpoint",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
      model: "gemini-3.8-flash",
      apiKey: "AIza",
    },
  );
  const own = byId("openai-compatible");
  expect(connectionInput(own, { ...empty, model: "llama" })).toBeNull();
  expect(
    connectionInput(own, {
      ...empty,
      baseUrl: "https://user:pass@example.com/v1",
      model: "llama",
    }),
  ).toBeNull();
  // Its key is the person's to leave out.
  expect(
    connectionInput(own, {
      ...empty,
      baseUrl: "http://10.0.0.2:11434/v1",
      model: "llama",
    }),
  ).toEqual({
    provider: "openai-compatible",
    login: "endpoint",
    baseUrl: "http://10.0.0.2:11434/v1",
    model: "llama",
  });
});

/*
 * Atai's report: adding Google asked for a model name above the key. The picker offers every model a named provider
 * lists, so its key is all the form asks for, and the request carries the preset's model.
 */
test("a named provider's key asks for no model name; only an address of the person's own does", () => {
  expect(PHONE_PROVIDERS.filter(asksForModel).map((one) => one.id)).toEqual([
    "openai-compatible",
    "litellm",
  ]);
  for (const named of PHONE_PROVIDERS.filter(
    (one) => one.preset && !asksForAddress(one),
  )) {
    expect(
      connectionInput(named, {
        apiKey: "typed",
        baseUrl: "",
        model: "",
        region: "",
      }),
    ).toEqual({
      provider: named.id,
      login: "endpoint",
      baseUrl: named.preset?.baseUrl ?? "",
      model: named.preset?.model ?? "",
      apiKey: "typed",
    });
  }
});

/*
 * The phone and the web app list the same providers: every one with a key or an address to give (a provider whose
 * only way in is a sign-in OpenBot Desktop runs, Cloudflare, has nothing a phone can offer), in the same order, with
 * the same names, words and presets. Until 2026-12-10 the phone kept a list of its own, and missed OpenRouter, LiteLLM
 * and Amazon Bedrock when the web app gained them.
 */
test("the phone offers every provider the web app does, in its order, with its key way in and the same presets", () => {
  expect(PHONE_PROVIDERS.map((one) => one.id)).toEqual(
    WEB_PROVIDERS.filter((one) =>
      one.logins.some((login) => login === "api-key" || login === "endpoint"),
    ).map((one) => one.id),
  );
  for (const phone of PHONE_PROVIDERS) {
    const web = WEB_PROVIDERS.find((one) => one.id === phone.id);
    expect(phone.name).toBe(web?.name ?? "");
    expect(phone.summary).toBe(web?.keySummary ?? "");
    expect(web?.logins).toContain(phone.login);
    expect(phone.preset).toEqual(WEB_PRESETS[phone.id]);
  }
  // Amazon Bedrock's preset carries the AWS Regions its form offers, the web app's list of them.
  expect(
    PHONE_PROVIDERS.find((one) => one.id === "bedrock")?.preset?.regions,
  ).toEqual(WEB_PRESETS.bedrock?.regions);
});

test("the list shows the web app's six first and the rest behind Show more, open where the connected one is", () => {
  const closed = providersShownFirst();
  const webFirst = providersWebShowsFirst(
    WEB_PROVIDERS.filter(
      (one) =>
        one.logins.includes("endpoint") || one.logins.includes("api-key"),
    ),
  );
  expect(closed.first.map((one) => one.id)).toEqual(
    webFirst.first.map((one) => one.id),
  );
  expect(closed.first.map((one) => one.id)).toEqual([
    "openai",
    "anthropic",
    "google",
    "xai",
    "openrouter",
    "openai-compatible",
  ]);
  expect(closed.more.map((one) => one.id)).toEqual(
    webFirst.more.map((one) => one.id),
  );
  expect(closed.more.map((one) => one.id)).toEqual([
    "litellm",
    "trustedrouter",
    "privatemode",
    "bedrock",
  ]);
  expect(closed.startsOpen).toBe(false);
  expect(providersShownFirst("openai").startsOpen).toBe(false);
  expect(providersShownFirst("bedrock").startsOpen).toBe(true);
  expect(providersShownFirst("litellm").startsOpen).toBe(true);
});

const byId = (id: string) => {
  const found = PHONE_PROVIDERS.find((one) => one.id === id);
  if (!found) throw new Error(id);
  return found;
};

test("Amazon Bedrock connects in the AWS Region picked, with the global profile as its model", () => {
  const bedrock = byId("bedrock");
  expect(asksForModel(bedrock)).toBe(false);
  expect(asksForAddress(bedrock)).toBe(false);
  // It starts in the first region, AWS's own default.
  const fresh = startingForm(bedrock);
  expect(fresh.region).toBe("us-east-1");
  expect(connectionInput(bedrock, fresh)).toBeNull();
  expect(connectionInput(bedrock, { ...fresh, apiKey: " ABSK " })).toEqual({
    provider: "bedrock",
    login: "endpoint",
    baseUrl: "https://bedrock-runtime.us-east-1.amazonaws.com/openai/v1",
    model: "global.anthropic.claude-sonnet-5-5",
    apiKey: "ABSK",
  });
  expect(
    connectionInput(bedrock, { ...fresh, region: "eu-west-1", apiKey: "ABSK" }),
  ).toMatchObject({
    baseUrl: "https://bedrock-runtime.eu-west-1.amazonaws.com/openai/v1",
    model: "global.anthropic.claude-sonnet-5-5",
  });
  // A region the form doesn't offer is never sent: the first region's address is.
  expect(
    connectionInput(bedrock, { ...fresh, region: "us-gov-west-1", apiKey: "k" })
      ?.baseUrl,
  ).toBe("https://bedrock-runtime.us-east-1.amazonaws.com/openai/v1");
});

test("a Bedrock connection starts in the region its kept key was used in, and moving it starts on the preset's model", () => {
  const bedrock = byId("bedrock");
  const kept = [
    { provider: "openai", login: "api-key", endpointHost: null },
    {
      provider: "bedrock",
      login: "endpoint",
      endpointHost: "bedrock-runtime.ap-southeast-2.amazonaws.com",
    },
  ];
  const form = startingForm(bedrock, kept);
  expect(form.region).toBe("ap-southeast-2");
  expect(connectionInput(bedrock, { ...form, apiKey: "k" })?.baseUrl).toBe(
    "https://bedrock-runtime.ap-southeast-2.amazonaws.com/openai/v1",
  );
  /*
   * Moved to Frankfurt, with a geography's own profile left on the form (`apac.` can't be called from Europe): the
   * request names the global profile, as the web app's does (`sameRegionAsSaved`).
   */
  expect(
    connectionInput(bedrock, {
      ...form,
      region: "eu-central-1",
      model: "apac.anthropic.claude-sonnet-5-5",
      apiKey: "k",
    }),
  ).toMatchObject({
    baseUrl: "https://bedrock-runtime.eu-central-1.amazonaws.com/openai/v1",
    model: "global.anthropic.claude-sonnet-5-5",
  });
  // A kept address outside the regions offered (GovCloud) starts in the first region.
  expect(
    startingForm(bedrock, [
      {
        provider: "bedrock",
        login: "endpoint",
        endpointHost: "bedrock-runtime.us-gov-west-1.amazonaws.com",
      },
    ]).region,
  ).toBe("us-east-1");
});

test("a LiteLLM proxy asks for its address, starting at the usual one, and a model; its key is the person's to leave out", () => {
  const litellm = byId("litellm");
  expect(asksForAddress(litellm)).toBe(true);
  const form = startingForm(litellm);
  expect(form).toEqual({
    apiKey: "",
    baseUrl: "http://localhost:4000/v1",
    model: "",
    region: "",
  });
  // The proxy's model names are its own config's: nothing is sent until one is named.
  expect(connectionInput(litellm, form)).toBeNull();
  expect(
    connectionInput(litellm, {
      ...form,
      baseUrl: " https://litellm.example.com/v1 ",
      model: "claude-sonnet",
    }),
  ).toEqual({
    provider: "litellm",
    login: "endpoint",
    baseUrl: "https://litellm.example.com/v1",
    model: "claude-sonnet",
  });
  expect(
    connectionInput(litellm, { ...form, model: "gpt-5.5", apiKey: "sk-1234" }),
  ).toEqual({
    provider: "litellm",
    login: "endpoint",
    baseUrl: "http://localhost:4000/v1",
    model: "gpt-5.5",
    apiKey: "sk-1234",
  });
});

test("a model group is named as its provider's owner names it", () => {
  for (const [id, brand] of Object.entries(PROVIDER_BRANDS))
    if (id !== "openai-compatible") expect(groupName(id)).toBe(brand.name);
  expect(groupName("bedrock")).toBe("Amazon Bedrock");
  expect(groupName("openai-compatible")).toBe("OpenAI-compatible");
  expect(groupName("someday")).toBe("someday");
});

test("a run that failed for want of an AI points to Connect your AI", () => {
  expect(connectAiRouteFor(NO_PERSONAL_AI_CONNECTION)).toBe(
    CONNECT_YOUR_AI_ROUTE,
  );
  expect(connectAiRouteFor(`${NO_AI_CONNECTION}\n`)).toBe(
    CONNECT_YOUR_AI_ROUTE,
  );
  expect(connectAiRouteFor("The model is overloaded. Try again.")).toBeNull();
  expect(connectAiRouteFor(undefined)).toBeNull();
});
