/**
 * Every request the engine sends a provider over a whole conversation, byte for byte, pinned.
 *
 * A turn of nine model calls, run as OpenBot's server runs it (each step its own AG-UI run, the
 * caller's thread rebuilt by @ag-ui/client from the run's events, each handed-back call answered in
 * the next run): a `search_tools` call whose found tool comes back in the search's answer and is
 * called through `call_found_tool` (the server turns that call into one of the tool itself, so the
 * next run's history names the tool), two parallel calls, a `recall_earlier_results` the caller
 * offers and answers (the host's, as every Bot gets it; the engine answers none), a stretch of silent steps long enough
 * for the progress reminder (added by the caller, in the person's turn, as OpenBot's server adds it;
 * the engine adds none of its own), the turn's answer, and a second turn from the person. Each provider is
 * spoken to on its own wire (test/fake-provider.ts), with Claude's signed thinking and Gemini's
 * thought signatures in its answers.
 *
 * The fixtures (test/fixtures/sent-requests/) were recorded from the engine before run.ts was split
 * into history (step-history.ts) and tools (step-tools.ts): a change to what the history or the bound
 * tools send shows here as a diff of the exact requests. A change that means to alter them re-records
 * them with `UPDATE_SENT_REQUESTS=1 npm test -- test/sent-requests.test.ts` and shows the diff in its
 * pull request.
 *
 * THE TOOLS NEVER CHANGE (speed build, 11 Dec 2026). The server used to add a found tool to the tools
 * of every later run, and the tools come first in what a provider caches, so the request after a
 * search was a new prompt from its first byte (39% read from the cache, against 87.5% for every
 * other call, on staging's parity runs). The server now sends the same tools on every run of a
 * conversation, and every request here is pinned to carry the same tools as the first.
 */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { fakeProvider, type Recorded, type Turn } from "./fake-provider.ts";
import {
  conversation,
  type Event,
  run,
  threadAfter,
  WEATHER_TOOL,
  withEngine,
} from "./helpers.ts";

/** The progress reminder OpenBot's server adds after five silent tool steps, in the person's turn. */
const HOST_REMINDER =
  "(A note from the app running this conversation, not a message from the person.) The person hasn't heard from you in a while: say in a few words what you're doing, then continue. If your instructions say nobody is watching this run, just continue.";

const SEARCH_TOOL = {
  name: "search_tools",
  description: "Find more tools by what they do.",
  parameters: {
    type: "object",
    properties: { query: { type: "string" } },
    required: ["query"],
  },
};

/**
 * The tool every run beside `search_tools` is sent, to call what a search found (the server's
 * `callFoundTool`).
 */
const CALL_FOUND_TOOL = {
  name: "call_found_tool",
  description:
    "Call a tool that search_tools found when it is not among the tools you can call directly.",
  parameters: {
    type: "object",
    properties: {
      name: { type: "string" },
      arguments: { type: "object", additionalProperties: true },
    },
    required: ["name"],
  },
};

/**
 * The read-back the host offers every Bot and answers itself (toolkit context-room.ts): offered by the
 * caller, handed back like any of its tools.
 */
const RECALL_TOOL = {
  name: "recall_earlier_results",
  description:
    "Read again a tool result that was cleared from this conversation to make room. Give the call_id a cleared result names to get that result whole, or a few words to find the most recent earlier results whose call or answer contains them all.",
  parameters: {
    type: "object",
    properties: {
      call_id: {
        type: "string",
        description: "The call_id a cleared result names.",
      },
      words: {
        type: "string",
        description:
          "A few words the earlier call or its result contains, to find it by.",
      },
    },
  },
};

/** The tool `search_tools` finds: never offered, its definition given in the search's answer. */
const FOUND_TOOL = {
  name: "send_email",
  description: "Send an email.",
  parameters: {
    type: "object",
    properties: { to: { type: "string" }, body: { type: "string" } },
    required: ["to", "body"],
  },
};

type Provider = {
  name: string;
  env: (base: string) => Record<string, string>;
  model: Record<string, unknown>;
  /** Gemini 3 and later refuse a call sent back without the signature it was given. */
  signs?: true;
  /** Claude's answers open with signed thinking. */
  thinks?: true;
  /** The Responses API's answers open with an encrypted reasoning item. */
  reasons?: true;
  /** The gateway route the run names, as OpenBot's server sends every Bot on a connection. */
  route?: Record<string, string>;
};

const PROVIDERS: Provider[] = [
  {
    name: "openai-chat",
    env: (base) => ({
      BOT_PROVIDER: "openai",
      OPENAI_API_KEY: "sk-test",
      OPENAI_BASE_URL: `${base}/v1`,
    }),
    model: { model: "gpt-5.2", reasoningEffort: "low" },
  },
  {
    name: "openai-responses",
    env: (base) => ({
      BOT_PROVIDER: "openai",
      OPENAI_API_KEY: "sk-test",
      OPENAI_BASE_URL: `${base}/v1`,
    }),
    model: { model: "gpt-5.6-terra", reasoningEffort: "high" },
  },
  {
    // Through OpenBot's model gateway: OpenAI's own route, stateless, each step's reasoning carried.
    name: "openai-responses-gateway",
    env: (base) => ({
      BOT_PROVIDER: "openai",
      OPENBOT_MODEL_GATEWAY_URL: base,
    }),
    model: { model: "gpt-5.6-terra", reasoningEffort: "high" },
    route: { via: "openai", token: "token-run" },
    reasons: true,
  },
  {
    name: "anthropic",
    env: (base) => ({
      BOT_PROVIDER: "anthropic",
      ANTHROPIC_API_KEY: "sk-ant-test",
      ANTHROPIC_BASE_URL: base,
    }),
    model: { model: "claude-sonnet-5-5", reasoningEffort: "high" },
    thinks: true,
  },
  {
    name: "gemini",
    env: (base) => ({
      BOT_PROVIDER: "google",
      GOOGLE_API_KEY: "AIza-test",
      GOOGLE_GENERATIVE_AI_BASE_URL: `${base}/v1beta`,
    }),
    model: { model: "gemini-3.1-pro-preview", reasoningEffort: "high" },
    signs: true,
  },
];

type Step = {
  text?: string;
  calls?: { id: string; name: string; args: Record<string, unknown> }[];
};

/** What the model answers, call by call, in the order the engine asks. */
const SCRIPT: Step[] = [
  // Run 1: it looks for a tool it does not have.
  {
    calls: [
      { id: "call-search", name: "search_tools", args: { query: "email" } },
    ],
  },
  // Run 2: the found tool is offered; two calls at once.
  {
    calls: [
      { id: "call-paris", name: "get_weather", args: { city: "Paris" } },
      {
        id: "call-email",
        name: "call_found_tool",
        args: {
          name: "send_email",
          arguments: { to: "a@example.com", body: "Hi" },
        },
      },
    ],
  },
  // Run 3: a recall, handed back to the caller, which answers it.
  {
    calls: [
      {
        id: "call-recall",
        name: "recall_earlier_results",
        args: { call_id: "call-paris" },
      },
    ],
  },
  // Run 4: a call of the caller's.
  { calls: [{ id: "call-rome", name: "get_weather", args: { city: "Rome" } }] },
  // Runs 5 and 6: still nothing said to the person, so the caller's reminder comes due.
  { calls: [{ id: "call-oslo", name: "get_weather", args: { city: "Oslo" } }] },
  { calls: [{ id: "call-lima", name: "get_weather", args: { city: "Lima" } }] },
  // Run 7: the turn's answer.
  { text: "Paris is sunny, the email is sent." },
  // Turn 2, run 8: a line and a call.
  {
    text: "Checking tomorrow.",
    calls: [
      { id: "call-tomorrow", name: "get_weather", args: { city: "Paris" } },
    ],
  },
  // Run 9: the answer.
  { text: "Tomorrow is rainy." },
];

function turnFor(provider: Provider, index: number): Turn {
  const step = SCRIPT[index];
  if (!step)
    return { status: 500, body: { error: { message: `no step ${index}` } } };
  return {
    ...(step.text ? { text: step.text } : {}),
    ...(step.calls
      ? {
          calls: step.calls.map((call) => ({
            ...call,
            ...(provider.signs ? { signature: `sig-${call.id}` } : {}),
          })),
        }
      : {}),
    ...(provider.thinks
      ? {
          thinking: [
            { thinking: `Thinking ${index}.`, signature: `thought-${index}` },
          ],
        }
      : {}),
    ...(provider.reasons
      ? { reasoning: [{ id: `rs_${index}`, encrypted: `sealed-${index}` }] }
      : {}),
  };
}

/** The tool messages a caller sends back for the calls a run left it, in order. */
function results(events: Event[]): Record<string, unknown>[] {
  const finished = events.find((event) => event.type === "RUN_FINISHED");
  const pending =
    (finished?.outcome as { pendingToolCallIds?: string[] } | undefined)
      ?.pendingToolCallIds ?? [];
  return pending.map((id) => ({
    id: `result-${id}`,
    role: "tool",
    toolCallId: id,
    content:
      id === "call-search"
        ? `Tools found: send_email\nYou can call them from your next step, for "email".\nWhat each one does:\n- send_email: ${FOUND_TOOL.description}\n  Arguments: ${JSON.stringify(FOUND_TOOL.parameters)}`
        : id === "call-email"
          ? "Sent."
          : id === "call-recall"
            ? `Result of get_weather (call_id "call-paris"):\nWeather for call-paris: sunny, 21C.`
            : `Weather for ${id}: sunny, 21C.`,
  }));
}

/** The whole conversation, run after run, as the server drives it. */
async function converse(provider: Provider): Promise<Recorded[]> {
  const fake = await fakeProvider((_request, index) =>
    turnFor(provider, index),
  );
  try {
    await withEngine({ env: provider.env(fake.base) }, async (base) => {
      let input = conversation({
        tools: [WEATHER_TOOL, SEARCH_TOOL, CALL_FOUND_TOOL, RECALL_TOOL],
        forwardedProps: {
          openbotModel: provider.model,
          ...(provider.route ? { openbotModelRoute: provider.route } : {}),
        },
      });
      for (let runIndex = 1; runIndex <= SCRIPT.length; runIndex += 1) {
        const { status, events } = await run(base, input);
        assert.equal(status, 200);
        assert.equal(
          events.at(-1)?.type,
          "RUN_FINISHED",
          `${provider.name} run ${runIndex}`,
        );
        // The server keeps a `call_found_tool` call as the call of the tool it names.
        const thread = (await threadAfter(input, events)).map(asFoundTool);
        const answered = results(events);
        const messages: unknown[] = [...thread, ...answered];
        // Five silent steps by run 5's results: the server adds its note in the person's turn.
        if (runIndex === 5)
          messages.push({
            id: "host-progress-reminder",
            role: "user",
            content: HOST_REMINDER,
          });
        // Turn 2 starts after run 7's answer.
        if (runIndex === 7)
          messages.push({
            id: "u3",
            role: "user",
            content: "And tomorrow? SECOND_TURN_MARKER",
          });
        input = {
          ...input,
          runId: `run-${runIndex + 1}`,
          messages,
        };
      }
    });
    return fake.requests;
  } finally {
    await fake.close();
  }
}

/** A message with each `call_found_tool` call as the call of the tool it names, as the server keeps it. */
function asFoundTool(message: unknown): unknown {
  const calls = (message as { toolCalls?: unknown }).toolCalls;
  if (!Array.isArray(calls)) return message;
  return {
    ...(message as Record<string, unknown>),
    toolCalls: calls.map((call) => {
      const fn = (call as { function: { name: string; arguments: string } })
        .function;
      if (fn.name !== CALL_FOUND_TOOL.name) return call;
      const wrapped = JSON.parse(fn.arguments || "{}") as {
        name: string;
        arguments?: unknown;
      };
      return {
        ...(call as Record<string, unknown>),
        function: {
          name: wrapped.name,
          arguments: JSON.stringify(wrapped.arguments ?? {}),
        },
      };
    }),
  };
}

/** The tools a request carried, in whichever field its wire names them. */
function toolsOf(body: Record<string, unknown>): string {
  return JSON.stringify(body.tools ?? null);
}

const FIXTURES = new URL("./fixtures/sent-requests/", import.meta.url);

for (const provider of PROVIDERS) {
  test(`${provider.name}: every request of a two-turn conversation with a tool search and a recall is sent as recorded`, async () => {
    const requests = await converse(provider);
    assert.equal(
      requests.length,
      SCRIPT.length,
      "one request per scripted answer",
    );
    for (const request of requests)
      assert.equal(
        request.refused,
        undefined,
        `${provider.name}: the provider refused a request`,
      );
    // Every request of the conversation carries the tools the first did, a search's included.
    const first = toolsOf(requests[0]!.body);
    for (const [index, request] of requests.entries())
      assert.equal(
        toolsOf(request.body),
        first,
        `${provider.name}, request ${index + 1}: the tools changed`,
      );
    const sent = requests.map((request) => ({
      path: request.path,
      body: request.body,
    }));
    const file = new URL(`${provider.name}.json`, FIXTURES);
    if (process.env.UPDATE_SENT_REQUESTS === "1")
      writeFileSync(file, `${JSON.stringify(sent, null, 2)}\n`);
    const recorded = JSON.parse(readFileSync(file, "utf8")) as {
      path: string;
      body: Record<string, unknown>;
    }[];
    // Each body went out as compact JSON, so the same keys in the same order is the same bytes.
    for (const request of requests)
      assert.equal(request.raw, JSON.stringify(request.body));
    assert.equal(sent.length, recorded.length);
    for (const [index, request] of sent.entries()) {
      assert.equal(
        request.path,
        recorded[index]!.path,
        `request ${index + 1}: path`,
      );
      assert.equal(
        JSON.stringify(request.body),
        JSON.stringify(recorded[index]!.body),
        `${provider.name}, request ${index + 1}: the body sent differs from the recording`,
      );
    }
  });
}
