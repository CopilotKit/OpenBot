/**
 * Mastra as a Bot.
 *
 * Mastra brings its own HTTP server, so unlike the Python harnesses this one is not a FastAPI app
 * with a route bolted on: it is a plain Mastra server, and that is the whole point. Mastra already
 * serves its agents over its own API, and OpenBot dials that API through `@ag-ui/mastra`, the bridge
 * Mastra and AG-UI maintain between them. See `remoteTransport` in the server.
 *
 * SO THERE IS NO AG-UI ROUTE HERE, deliberately. An earlier version mounted `registerCopilotKit`
 * from `@ag-ui/mastra/copilotkit`, which serves the CopilotKit Runtime protocol rather than AG-UI:
 * a different wire format that answers a run with a complaint about a missing `method` field. The
 * translation belongs on OpenBot's side, in one place, where every remote Bot is governed the same
 * way — not in each harness.
 */
import { Agent } from "@mastra/core/agent";
import { Mastra } from "@mastra/core/mastra";
import {
  isMalformedFunctionCallError,
  StreamErrorRetryProcessor,
} from "@mastra/core/processors";
import { registerApiRoute } from "@mastra/core/server";
import { listenPort } from "../../../shared/listen-port";
import { passFetch, RunPass } from "../../../shared/model-pass";
import {
  apiKeyOrPlaceholder,
  botSettings,
  providerSpec,
  requiresResponsesApi,
} from "../../../shared/model-providers";
import { reasoningTagsFetch } from "../../../shared/reasoning-tags";
import { signingFetch } from "./gemini-signatures";
import { withPromptCache } from "./prompt-cache";
import {
  routeAt,
  withStatelessReasoning,
  withThinkingBinding,
} from "./reasoning-carry";
import { withDefaultToolCallIndexes } from "./tool-call-index";
import { withWorkingLines, workingLinesAsWritten } from "./working-lines";

/** The providers this Bot can drive: the ones whose SDK modules it loads below. */
const SUPPORTED_PROVIDERS = new Set(["openai", "anthropic"]);

/**
 * The model this Bot answers with, read from the spec file rather than remembered in this file.
 *
 * `shared/model-providers.json` holds this Bot's `bots.agent-mastra` row and the provider facts
 * around it; `BOT_PROVIDER` and `BOT_MODEL` still win over both, as they always have. The file
 * says which providers exist; this file still decides which of them it can drive, because only two
 * SDK modules are loaded here. Both halves refuse at startup: a provider the file has not heard of,
 * and one it has that this harness has no module for, used to fall through to the OpenAI branch
 * below and answer with a model the deployment never chose.
 */
async function buildModel(runPass?: RunPass) {
  const settings = botSettings("agent-mastra");
  const providerName = settings.provider;
  const spec = providerSpec(providerName);
  if (!spec) {
    // What to use is what this harness answers on, which is narrower than the registry.
    throw new Error(
      `BOT_PROVIDER=${providerName} is not one this Bot knows. Use ${[...SUPPORTED_PROVIDERS].join(" or ")}.`,
    );
  }
  if (!SUPPORTED_PROVIDERS.has(spec.id)) {
    throw new Error(
      `BOT_PROVIDER=${providerName} names ${spec.label}, and this Bot loads no ${spec.label} module. It answers on OpenAI and Anthropic only.`,
    );
  }
  const model = settings.model;
  const baseVariable = spec.baseUrlVariable;
  const baseURL = process.env[baseVariable]?.trim();
  // Provider modules create default clients at import, which reject Compose's empty overrides.
  if (!baseURL) delete process.env[baseVariable];

  // The run's own gateway pass, only where the address is OpenBot's model gateway. Its fetch sends
  // each call on the run's newest pass, and renews it once when the gateway says it ran out
  // (shared/model-pass.ts).
  const pass =
    runPass && baseURL && onTheGateway(baseURL) ? runPass : undefined;
  const key = pass?.token;
  const passing = pass ? passFetch(pass) : undefined;

  // The provider-table row this model is called on, for how its reasoning goes back to it
  // (reasoning-carry.ts).
  const viaGateway = Boolean(baseURL) && onTheGateway(baseURL ?? "");

  if (spec.id === "anthropic") {
    const { createAnthropic } = await import("@ai-sdk/anthropic");
    // Other harnesses accept an Anthropic origin; AI SDK expects the /v1 API prefix.
    const origin = (baseURL || "https://api.anthropic.com").replace(/\/+$/, "");
    // Each step reads the prefix the step before it wrote from Anthropic's prompt cache
    // (prompt-cache.ts), and on a model that binds each thinking block to the history before it,
    // a block whose prefix changed is dropped rather than the request refused (reasoning-carry.ts).
    return withPromptCache(
      withThinkingBinding(
        createAnthropic({
          baseURL: origin.endsWith("/v1") ? origin : `${origin}/v1`,
          ...(key ? { apiKey: key } : {}),
          ...(passing ? { fetch: passing } : {}),
        })(model),
        routeAt("anthropic", model, baseURL, viaGateway),
        origin,
      ),
      origin,
    );
  }
  const { createOpenAI } = await import("@ai-sdk/openai");
  const compatible =
    Boolean(baseURL) &&
    baseURL?.replace(/\/+$/, "") !== "https://api.openai.com/v1";
  // OpenAI's own address answers on the Responses API. So does OpenBot's model gateway for a model
  // OpenAI serves only there (GPT-5.4 on, GPT-6): the gateway sends the call on to OpenAI's API,
  // the provider table's row for it (reasoning-carry.ts). On Chat Completions such a model hands
  // no reasoning back, and OpenAI refuses its tools at a reasoning effort (live, 11 Dec 2026:
  // "Function tools with reasoning_effort are not supported for gpt-6.1-sol in
  // /v1/chat/completions"). Any other compatible endpoint, and any other model on the gateway
  // (Gemini, Grok), keeps Chat Completions, as the table's row for such an address says.
  const responsesApi =
    !compatible || (viaGateway && requiresResponsesApi(model));
  const openai = createOpenAI({
    baseURL: baseURL || "https://api.openai.com/v1",
    apiKey:
      key ??
      (compatible
        ? apiKeyOrPlaceholder(process.env[spec.keyVariable])
        : undefined),
    // A compatible address may stream tool calls without the index the SDK requires
    // (tool-call-index.ts), may serve Gemini, which refuses a handed-back call without its
    // thought signature (gemini-signatures.ts), and may serve a model that writes its reasoning
    // into its answer text, as Gemma 4 does on Google's endpoint (shared/reasoning-tags.ts). Each
    // is a Chat Completions repair; the Responses path needs none of them. The run's pass is the
    // innermost, so a call sent again after a renewal is the signed one.
    ...(compatible && !responsesApi
      ? {
          fetch: withDefaultToolCallIndexes(
            reasoningTagsFetch(signingFetch(passing)),
          ),
        }
      : passing
        ? { fetch: passing }
        : {}),
  });
  if (!responsesApi) return openai.chat(model);
  // Stateless, each step's reasoning handed back with its encrypted content, where the route
  // carries it so (reasoning-carry.ts). A line the model marks as about its work is a progress
  // line (working-lines.ts).
  return withWorkingLines(
    withStatelessReasoning(
      openai.responses(model),
      routeAt("openai", model, baseURL, viaGateway),
    ),
  );
}
const port = listenPort(process.env.PORT, 4213);
if (!port.ok) throw new Error(port.reason);

export const openbotBaseInstructions =
  "Answer the question you are asked, briefly and correctly.";

const RUN_GUIDANCE_DESCRIPTIONS = [
  "OpenBot standing role",
  "OpenBot granted tools guidance",
] as const;
const RUN_GUIDANCE_CAPABILITIES = {
  custom: { "openbot.runGuidance": { version: 1 } },
} as const;

type OpenBotInstructionArgs = {
  requestContext?: {
    get(key: string): unknown;
  };
};

function agUiContextEntries(
  requestContext?: OpenBotInstructionArgs["requestContext"],
) {
  const agUi = requestContext?.get("ag-ui");
  if (
    typeof agUi !== "object" ||
    agUi === null ||
    !("context" in agUi) ||
    !Array.isArray(agUi.context)
  ) {
    return [];
  }
  return agUi.context;
}

type ContextEntry = { description: string; value: string };

function isContextEntry(entry: unknown): entry is ContextEntry {
  return (
    typeof entry === "object" &&
    entry !== null &&
    "description" in entry &&
    typeof entry.description === "string" &&
    "value" in entry &&
    typeof entry.value === "string"
  );
}

/**
 * What the model is told: the base line, OpenBot's five model-visible entries in a fixed order,
 * then whatever the calling surface sent, as `description: value`.
 * Role and tool guidance come from this request only. Blank or duplicate entries add no guidance.
 *
 * Every other `OpenBot …` entry is for this process, not the model: the Bot id, the deployment's
 * tool list, and the signed run assertion, which is a credential. The server keeps callers out of
 * that namespace (`RESERVED_MASTRA_CONTEXT_DESCRIPTIONS` in the server), so the prefix
 * is a safe line to draw. `OpenBot personal memory` is for the model, but as untrusted data, not
 * as an instruction: the server sends the same records as a quoted conversation row
 * (`quotedConversationRow` in the server), so it stays out of here too. Caller context
 * used to be dropped here altogether, although the server forwards it and every other harness puts
 * it in front of the model.
 */
export function buildOpenBotInstructions({
  requestContext,
}: OpenBotInstructionArgs = {}) {
  const contextEntries =
    agUiContextEntries(requestContext).filter(isContextEntry);
  const guidance = RUN_GUIDANCE_DESCRIPTIONS.flatMap((description) => {
    const matches = contextEntries.filter(
      (entry) => entry.description === description,
    );
    if (matches.length > 1) {
      console.warn(
        `Ignoring duplicate OpenBot run guidance entry: ${description}`,
      );
      return [];
    }
    const value = matches[0]?.value.trim();
    return value ? [value] : [];
  });
  const nonBlankContext = contextEntries.filter((entry) => entry.value.trim());
  const learnedSkills = nonBlankContext
    .filter((entry) => entry.description === "OpenBot learned skills")
    .map((entry) => entry.value.trim());
  // Who the person is, which every Bot is told so it calls them "you" (`PERSON_CONTEXT`).
  const person = nonBlankContext
    .filter((entry) => entry.description === "OpenBot person")
    .map((entry) => entry.value.trim());
  // In a conversation the person imported, that its earlier replies are this Bot's own
  // (`IMPORTED_CONVERSATION_CONTEXT`).
  const imported = nonBlankContext
    .filter((entry) => entry.description === "OpenBot imported conversation")
    .map((entry) => entry.value.trim());
  const callerInstructions = nonBlankContext
    .filter((entry) => !entry.description.startsWith("OpenBot "))
    .map((entry) =>
      entry.description.trim()
        ? `${entry.description.trim()}: ${entry.value.trim()}`
        : entry.value.trim(),
    );

  const instructions = [
    ...guidance,
    ...learnedSkills,
    ...person,
    ...imported,
    ...callerInstructions,
  ];
  if (instructions.length === 0) return openbotBaseInstructions;
  return [openbotBaseInstructions, ...instructions].join("\n\n");
}

/** OpenBot's model gateway: its OpenAI and Anthropic wires are under this path on the server. */
const GATEWAY_PATH = "/api/model-provider/";

function onTheGateway(baseURL: string): boolean {
  try {
    return `${new URL(baseURL.trim()).pathname.replace(/\/+$/, "")}/`.includes(
      GATEWAY_PATH,
    );
  } catch {
    return false;
  }
}

/**
 * The run's own gateway token, in its organization, which the server sends a harness it runs as
 * the `OpenBot model route` context entry: `{"via": "openai" | "anthropic", "token": ...}`.
 *
 * One harness serves every organization of an OpenBot, and the key in its environment is the
 * deployment's gateway token, which names one organization. A run with none keeps that key.
 */
export function runKeyFrom(
  requestContext?: OpenBotInstructionArgs["requestContext"],
): string | undefined {
  return runRouteFrom(requestContext)?.token;
}

/**
 * The route's pass and, when the server sent one, the credential that renews it (`"refresh"`).
 */
function runRouteFrom(
  requestContext?: OpenBotInstructionArgs["requestContext"],
): { token: string; refresh: string } | undefined {
  const entry = agUiContextEntries(requestContext).find(
    (candidate): candidate is ContextEntry =>
      isContextEntry(candidate) &&
      candidate.description === "OpenBot model route" &&
      candidate.value.trim().length > 0,
  );
  if (!entry) return undefined;
  try {
    const route = JSON.parse(entry.value) as {
      via?: unknown;
      token?: unknown;
      refresh?: unknown;
    };
    if (route.via !== "openai" && route.via !== "anthropic") return undefined;
    if (typeof route.token !== "string" || !route.token.trim())
      return undefined;
    return {
      token: route.token.trim(),
      refresh: typeof route.refresh === "string" ? route.refresh.trim() : "",
    };
  } catch {
    return undefined;
  }
}

/** Each run's pass, kept with its request context so every step of the run sends the newest. */
const runPasses = new WeakMap<object, RunPass>();

function runPassFrom(
  requestContext?: OpenBotInstructionArgs["requestContext"],
): RunPass | undefined {
  const route = runRouteFrom(requestContext);
  if (!route || !requestContext) return undefined;
  let pass = runPasses.get(requestContext);
  if (!pass) {
    // The renewal carries this engine's own secret; an engine without one does not renew.
    pass = new RunPass(
      route.token,
      route.refresh,
      process.env.MANAGED_AGENT_TOKEN ?? "",
    );
    runPasses.set(requestContext, pass);
  }
  return pass;
}

// Built at start, so a provider this Bot cannot drive is refused before it serves anything.
const deploymentModel = await buildModel();

const openbot = new Agent({
  id: "openbot",
  name: "openbot",
  instructions: buildOpenBotInstructions,
  // A run that brought its own gateway token answers on a model that calls with it.
  model: async ({ requestContext }) => {
    const pass = runPassFrom(requestContext);
    return pass ? buildModel(pass) : deploymentModel;
  },
  // Every line GPT marked as about its work, said to the person as a progress line, goes back to
  // the model as it wrote it, before Mastra's own history rules run (working-lines.ts).
  inputProcessors: [workingLinesAsWritten],
  /*
   * Mastra keeps its own stability error processors alongside this one, except its stream retry,
   * which this one takes the place of (the same id).
   *
   * NO RETRY BENEATH OPENBOT'S. Mastra and the AI SDK each ask a 429 or 5xx again by status alone
   * (Mastra's stream retry twice more after 3 s, the AI SDK twice more), and neither reads
   * `x-should-retry: false`. On OpenBot's model gateway, which has already asked as often as
   * OpenBot's one retry policy allows (shared/model-retry.ts), each final answer was asked three
   * times. So both are off: the stream retry keeps only a malformed tool call, which is the model's
   * answer asked for again, not a provider's failure.
   */
  errorProcessors: [
    new StreamErrorRetryProcessor({
      maxRetries: 0,
      // retry-policy: a malformed tool call is the model's answer asked again, never a provider failure
      matchers: [{ match: isMalformedFunctionCallError, maxRetries: 2 }],
    }),
  ],
  // Mastra's own cap once error processors are configured, said here so it is not a warning.
  maxProcessorRetries: 3,
  // The AI SDK's own retries, said on the agent: Mastra reads an agent's own value, 0 included,
  // over a call's.
  maxRetries: 0,
});

/** The one header OpenBot's server sends, compared without leaking length through timing. */
function carriesTheServerToken(request: Request): boolean {
  const expected = (process.env.MANAGED_AGENT_TOKEN ?? "").trim();
  const offered = (request.headers.get("x-openbot-agent-token") ?? "").trim();
  // Unset means unconfigured, not open.
  if (!expected || offered.length !== expected.length) return false;
  let difference = 0;
  for (let index = 0; index < offered.length; index += 1) {
    difference |= offered.charCodeAt(index) ^ expected.charCodeAt(index);
  }
  return difference === 0;
}

export const mastra = new Mastra({
  agents: { openbot },
  server: {
    port: port.port,
    host: "0.0.0.0",
    middleware: [
      // Everything but `/health`, which Compose polls before any token exists.
      async (context, next) => {
        if (new URL(context.req.url).pathname === "/health") return next();
        if (!carriesTheServerToken(context.req.raw)) {
          return context.json({ error: "unauthorised" }, 401);
        }
        return next();
      },
    ],
    apiRoutes: [
      registerApiRoute("/health", {
        method: "GET",
        handler: async (context) =>
          context.json({ ok: true, harness: "mastra" }),
      }),
      // Native Mastra discovery uses a per-agent route outside the built-in `/api` namespace.
      registerApiRoute(`/${encodeURIComponent(openbot.id)}/capabilities`, {
        method: "GET",
        requiresAuth: true,
        handler: async (context) => context.json(RUN_GUIDANCE_CAPABILITIES),
      }),
    ],
  },
});
