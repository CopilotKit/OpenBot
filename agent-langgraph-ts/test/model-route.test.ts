/**
 * The AI connection changes between runs, with no restart of the engine.
 *
 * The server tells each run which way its model is reached (`forwardedProps.openbotModelRoute`):
 * `openai` or `anthropic` through the server's model gateway with the run's own token, or
 * `chatgpt-plan` / `claude-plan` to that plan's engine. The engine holds no provider key: its
 * environment names only the gateway and the plan engines.
 *
 * The gateway here is the contract's (test/model-gateway.ts). By default the fake provider stands
 * behind it; with `OPENBOT_LIVE_PROVIDERS=1` and the keys in this process's environment, the real
 * OpenAI and Anthropic APIs do, and the same tests must pass.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { inspect } from "node:util";
import { chatModel } from "../src/models.ts";
import { RECONNECTING, useRetryTiming } from "../src/retry.ts";
import {
  always,
  type FakeProvider,
  fakeProvider,
  type Responder,
} from "./fake-provider.ts";
import {
  conversation,
  run,
  threadAfter,
  WEATHER_TOOL,
  withEngine,
} from "./helpers.ts";
import {
  ENGINE_TOKEN,
  type Gateway,
  liveUpstreams,
  MISMATCH,
  modelGateway,
  type Provider,
  type Upstream,
} from "./model-gateway.ts";

const live = liveUpstreams();
const OPENAI_MODEL = live
  ? (process.env.OPENBOT_LIVE_OPENAI_MODEL ?? "gpt-4.1-mini")
  : "gpt-4.1-mini";
const RESPONSES_MODEL = live
  ? (process.env.OPENBOT_LIVE_RESPONSES_MODEL ?? "gpt-5.6")
  : "gpt-5.6-terra";
const ANTHROPIC_MODEL = live
  ? (process.env.OPENBOT_LIVE_ANTHROPIC_MODEL ?? "claude-haiku-4-5")
  : "claude-haiku-4-5";

/** What the engine's environment holds under the live connection: no provider key at all. */
const engineEnv = (gateway: string) => ({
  OPENBOT_MODEL_GATEWAY_URL: gateway,
  BOT_PROVIDER: "openai",
  OPENAI_API_KEY: "",
  ANTHROPIC_API_KEY: "",
});

const pineapple: Responder = (request) =>
  always({
    text: request.path.endsWith("/messages")
      ? "Pineapple, from Anthropic."
      : "Pineapple, from OpenAI.",
  })(request, 0);

async function withGateway<T>(
  first: Provider,
  body: (gateway: Gateway, upstream?: FakeProvider) => Promise<T>,
  answer: Responder = pineapple,
): Promise<T> {
  const fake = live ? undefined : await fakeProvider(answer);
  const upstreams: Record<Provider, Upstream> = live ?? {
    openai: { base: fake!.base, key: "sk-upstream-openai" },
    anthropic: { base: fake!.base, key: "sk-ant-upstream" },
  };
  const gateway = await modelGateway(upstreams, first);
  try {
    return await body(gateway, fake);
  } finally {
    await gateway.close();
    await fake?.close();
  }
}

const ask = (overrides: Record<string, unknown>) =>
  conversation({
    messages: [
      {
        id: "standing-role:test-bot",
        role: "system",
        content: "You are Test Bot. Answer in one short sentence.",
      },
      {
        id: "u1",
        role: "user",
        content: "Reply with the word pineapple and nothing else.",
      },
    ],
    ...overrides,
  });

function words(events: { type: string; delta?: unknown }[]): string {
  return events
    .filter((event) => event.type === "TEXT_MESSAGE_CONTENT")
    .map((event) => String(event.delta))
    .join("");
}

test("One engine process answers run 1 on the openai route and run 2 on the anthropic route", async () => {
  await withGateway("openai", async (gateway) => {
    gateway.mint("run-token-1");
    gateway.mint("run-token-2");
    await withEngine({ env: engineEnv(gateway.url) }, async (base) => {
      const first = await run(
        base,
        ask({
          runId: "run-1",
          forwardedProps: {
            openbotModel: { model: OPENAI_MODEL },
            openbotModelRoute: { via: "openai", token: "run-token-1" },
          },
        }),
      );
      assert.equal(
        first.events.at(-1)?.type,
        "RUN_FINISHED",
        inspect(first.events.at(-1)),
      );
      assert.match(words(first.events), /pineapple/i);

      // The person changes the AI connection. Nothing about the engine restarts.
      gateway.connect("anthropic");

      const second = await run(
        base,
        ask({
          runId: "run-2",
          forwardedProps: {
            openbotModel: { model: ANTHROPIC_MODEL },
            openbotModelRoute: { via: "anthropic", token: "run-token-2" },
          },
        }),
      );
      assert.equal(
        second.events.at(-1)?.type,
        "RUN_FINISHED",
        inspect(second.events.at(-1)),
      );
      assert.match(words(second.events), /pineapple/i);
    });

    const served = gateway.requests.map((request) => ({
      path: request.path,
      served: request.served,
      auth: request.auth,
      status: request.status,
      model: request.body.model,
    }));
    assert.deepEqual(served, [
      {
        path: "/api/model-provider/v1/chat/completions",
        served: "openai",
        auth: { header: "authorization", token: "run-token-1" },
        status: 200,
        model: OPENAI_MODEL,
      },
      {
        path: "/api/model-provider/anthropic/v1/messages",
        served: "anthropic",
        // @anthropic-ai/sdk 1.x sends a key as a bearer; the gateway takes either header.
        auth: { header: "authorization", token: "run-token-2" },
        status: 200,
        model: ANTHROPIC_MODEL,
      },
    ]);
  });
});

/*
 * SWITCHING MODELS MID-CONVERSATION, BETWEEN PROVIDERS, AND BACK.
 *
 * Found in dogfooding: a conversation answered on an OpenAI Responses model (GPT-6.2 Astra), then
 * the person picked Claude Opus 5.5 in the composer, whose effort the picker shows as Extra high,
 * and sent. The run ended in under a second with "The Bot stopped before it finished answering":
 * @langchain/anthropic checks its own default `thinking: disabled` against Opus 5's rule that
 * disabled thinking can't run at `xhigh` or `max`, though it never sends that default, and threw
 * before anything was asked.
 *
 * AG-UI has no idea of a provider. Each provider's opaque reasoning rides on the thread as an
 * `encryptedValue` (on a `reasoning` row, and on a call), and nothing says whose it is; OpenAI's
 * is a reference into OpenAI's own store that no other provider can use. So on every switch the
 * new provider is sent none of it, every visible turn and every tool result stays, and every
 * earlier call and its result are sent in the new provider's own shape, whoever made them.
 * Switching back to the first provider works the same way.
 */
type Side = {
  via: Provider;
  model: string;
  effort?: string;
  /** The id this provider gives a call, in its own format. */
  callId: string;
  /** This provider's opaque reasoning, as a surface keeps it on the thread. */
  sealed: string;
};

const ASTRA: Side = {
  via: "openai",
  model: live ? RESPONSES_MODEL : "gpt-6.2-astra",
  effort: "high",
  callId: "call_Wq3nX8pL2vR7",
  sealed: "gAAAAB-openai-encrypted-reasoning",
};
const OPUS: Side = {
  via: "anthropic",
  model: "claude-opus-5-5",
  effort: "xhigh",
  callId: "toolu_01AbCdEfGhIjKlMn",
  sealed: "EqQBCkYIBxgCKkA-anthropic-signature",
};

/** A turn of the conversation: the model picked, what the person asks, and whether a tool answers. */
type Leg = { side: Side; ask: string; city?: string };

/** The blocks of an Anthropic Messages body, or the items of a Responses body, flat. */
function partsOf(body: Record<string, unknown>): Record<string, unknown>[] {
  if (Array.isArray(body.input)) return body.input as Record<string, unknown>[];
  return (body.messages as { content: unknown }[]).flatMap((message) =>
    Array.isArray(message.content)
      ? (message.content as Record<string, unknown>[])
      : [],
  );
}

/** Every call id the request carries, as the call and as its result, in its provider's shape. */
function callsSent(via: Provider, body: Record<string, unknown>) {
  const parts = partsOf(body);
  const ids = (type: string, key: string) =>
    parts.filter((part) => part.type === type).map((part) => String(part[key]));
  return via === "anthropic"
    ? {
        calls: ids("tool_use", "id"),
        results: ids("tool_result", "tool_use_id"),
      }
    : {
        calls: ids("function_call", "call_id"),
        results: ids("function_call_output", "call_id"),
      };
}

/**
 * One conversation across `legs`, each on its own model. Every leg but the last asks for the
 * weather, the model calls the tool, and the person's app answers it; a reasoning row with that
 * provider's sealed reasoning goes on the thread, and the call carries it too. The last leg must
 * answer in words. Each run's request is read at the provider.
 */
async function conversationAcross(legs: Leg[]) {
  const choice = (side: Side) => ({
    model: side.model,
    ...(side.effort ? { reasoningEffort: side.effort } : {}),
  });
  const calling = legs.slice(0, -1);
  // Request `i` is leg `i`'s one request: a call, until the last leg, which answers.
  const answer: Responder = (request, index) => {
    const leg = calling[index];
    return leg
      ? {
          calls: [
            {
              id: leg.side.callId,
              name: "get_weather",
              args: { city: leg.city },
            },
          ],
        }
      : pineapple(request, index);
  };
  await withGateway(
    legs[0]!.side.via,
    async (gateway) => {
      for (const index of legs.keys()) gateway.mint(`run-token-leg-${index}`);
      let thread: Record<string, unknown>[] = [
        {
          id: "standing-role:test-bot",
          role: "system",
          content: "You are Test Bot. Answer in one short sentence.",
        },
      ];
      const callIds: string[] = [];
      await withEngine({ env: engineEnv(gateway.url) }, async (base) => {
        for (const [index, leg] of legs.entries()) {
          gateway.connect(leg.side.via);
          const asked = [
            ...thread,
            { id: `u${index}`, role: "user", content: leg.ask },
          ];
          const result = await run(
            base,
            ask({
              runId: `run-leg-${index}`,
              tools: [WEATHER_TOOL],
              messages: asked,
              forwardedProps: {
                openbotModel: choice(leg.side),
                openbotModelRoute: {
                  via: leg.side.via,
                  token: `run-token-leg-${index}`,
                },
              },
            }),
          );
          assert.equal(
            result.events.at(-1)?.type,
            "RUN_FINISHED",
            `leg ${index} on ${leg.side.model}: ${inspect(result.events.at(-1))}`,
          );
          const snapshot = (await threadAfter(
            ask({ runId: `run-leg-${index}`, messages: asked }),
            result.events,
          )) as unknown as Record<string, unknown>[];
          if (index === legs.length - 1) {
            assert.match(words(result.events), /pineapple/i);
            break;
          }
          const called = snapshot
            .slice(asked.length)
            .find((message) => Array.isArray(message.toolCalls)) as {
            toolCalls: { id: string; encryptedValue?: string }[];
          };
          assert.ok(
            called,
            `leg ${index} on ${leg.side.model} called the tool`,
          );
          const callId = called.toolCalls[0]!.id;
          if (!live) assert.equal(callId, leg.side.callId);
          callIds.push(callId);
          // What the provider sealed travels on the thread, as AG-UI carries it.
          called.toolCalls[0]!.encryptedValue = leg.side.sealed;
          thread = [
            ...snapshot,
            {
              id: `result-${index}`,
              role: "tool",
              toolCallId: callId,
              content: `Sunny, ${20 + index} degrees in ${leg.city}.`,
            },
            {
              id: `reasoning-${index}`,
              role: "reasoning",
              content: "The weather tool answered; summarise it.",
              encryptedValue: leg.side.sealed,
            },
          ];
        }
      });

      assert.equal(gateway.requests.length, legs.length);
      for (const [index, leg] of legs.entries()) {
        if (index === 0) continue;
        const sent = gateway.requests[index]!;
        const label = `leg ${index} on ${leg.side.model}`;
        assert.equal(sent.served, leg.side.via, label);
        assert.equal(sent.status, 200, label);
        assert.equal(sent.body.model, leg.side.model, label);
        const text = JSON.stringify(sent.body);
        // No provider's opaque reasoning, not even this provider's own from an earlier turn.
        for (const earlier of legs.slice(0, index))
          assert.ok(
            !text.includes(earlier.side.sealed),
            `${label}: sealed reasoning sent`,
          );
        // Every visible turn stays.
        for (const earlier of legs.slice(0, index + 1))
          assert.ok(
            text.includes(earlier.ask),
            `${label}: "${earlier.ask}" missing`,
          );
        if (live) continue;
        if (leg.side.via === "anthropic") {
          if (leg.side.effort)
            assert.deepEqual(sent.body.output_config, {
              effort: leg.side.effort,
            });
          assert.notEqual(
            (sent.body.thinking as { type?: string } | undefined)?.type,
            "disabled",
          );
        }
        assert.ok(
          partsOf(sent.body).every(
            (part) =>
              part.type !== "thinking" &&
              part.type !== "redacted_thinking" &&
              part.type !== "reasoning",
          ),
          `${label}: reasoning sent`,
        );
        // Every earlier call and its result, whoever made it, in this provider's own shape.
        const { calls, results } = callsSent(leg.side.via, sent.body);
        const earlierCalls = callIds.slice(0, index);
        assert.deepEqual(calls, earlierCalls, `${label}: calls`);
        assert.deepEqual(results, earlierCalls, `${label}: results`);
        for (const id of calls) assert.match(id, /^[a-zA-Z0-9_-]+$/);
        for (const index_ of earlierCalls.keys())
          assert.ok(
            text.includes(`degrees in ${legs[index_]!.city}`),
            `${label}: a tool result is missing`,
          );
      }
    },
    answer,
  );
}

test("GPT-6.2 Astra to Claude Opus 5.5 at Extra high and back, mid-conversation, with tool calls and reasoning on the thread: every run answers", async () => {
  await conversationAcross([
    {
      side: ASTRA,
      ask: "What is the weather in Paris? Use get_weather.",
      city: "Paris",
    },
    { side: OPUS, ask: "And in London? Use get_weather.", city: "London" },
    {
      side: ASTRA,
      ask: "Thanks. Now reply with the word pineapple and nothing else.",
    },
  ]);
});

test("Claude Opus 5.5 at Extra high to GPT-6.2 Astra and back, mid-conversation, with tool calls and reasoning on the thread: every run answers", async () => {
  await conversationAcross([
    {
      side: OPUS,
      ask: "What is the weather in Paris? Use get_weather.",
      city: "Paris",
    },
    { side: ASTRA, ask: "And in London? Use get_weather.", city: "London" },
    {
      side: OPUS,
      ask: "Thanks. Now reply with the word pineapple and nothing else.",
    },
  ]);
});

test("On the openai route a model that takes tools only on the Responses API goes to the gateway's /v1/responses", async () => {
  await withGateway("openai", async (gateway) => {
    gateway.mint("run-token-r");
    const result = await withEngine({ env: engineEnv(gateway.url) }, (base) =>
      run(
        base,
        ask({
          forwardedProps: {
            openbotModel: { model: RESPONSES_MODEL, reasoningEffort: "low" },
            openbotModelRoute: { via: "openai", token: "run-token-r" },
          },
        }),
      ),
    );
    assert.equal(
      result.events.at(-1)?.type,
      "RUN_FINISHED",
      inspect(result.events.at(-1)),
    );
    assert.match(words(result.events), /pineapple/i);
    assert.equal(gateway.requests.length, 1);
    assert.equal(gateway.requests[0]!.path, "/api/model-provider/v1/responses");
    assert.deepEqual(gateway.requests[0]!.body.reasoning, { effort: "low" });
  });
});

test("A route whose wire the connection can't serve ends the run with the gateway's sentence, asked once", async () => {
  await withGateway("anthropic", async (gateway) => {
    gateway.mint("run-token-3");
    const result = await withEngine({ env: engineEnv(gateway.url) }, (base) =>
      run(
        base,
        ask({
          forwardedProps: {
            openbotModel: { model: OPENAI_MODEL },
            openbotModelRoute: { via: "openai", token: "run-token-3" },
          },
        }),
      ),
    );
    const error = result.events.at(-1)!;
    assert.equal(error.type, "RUN_ERROR");
    assert.equal(error.message, `Error code: 409 - ${MISMATCH.openai}`);
    assert.equal(error.code, "OPENBOT_MODEL_REFUSED");
    assert.equal(
      gateway.requests.length,
      1,
      "a 409 the gateway says not to retry is not retried",
    );
  });
});

test("An openai route goes to the gateway even where a ChatGPT plan engine is configured", async () => {
  await withGateway("openai", async (gateway) => {
    gateway.mint("run-token-4");
    const result = await withEngine(
      {
        env: {
          ...engineEnv(gateway.url),
          // Every engine in the live connection knows both plan engines from its start.
          CHATGPT_PLAN_HARNESS_URL: "http://127.0.0.1:9/never",
          CLAUDE_PLAN_HARNESS_URL: "http://127.0.0.1:9/never",
        },
      },
      (base) =>
        run(
          base,
          ask({
            forwardedProps: {
              openbotModel: { model: OPENAI_MODEL },
              openbotModelRoute: { via: "openai", token: "run-token-4" },
            },
          }),
        ),
    );
    assert.equal(
      result.events.at(-1)?.type,
      "RUN_FINISHED",
      inspect(result.events.at(-1)),
    );
    assert.equal(gateway.requests.length, 1);
    assert.equal(gateway.requests[0]!.served, "openai");
  });
});

test("No route, or no gateway address: the deployment's own environment, as before", async () => {
  const provider = await fakeProvider(always({ text: "from the environment" }));
  try {
    const env = {
      BOT_PROVIDER: "openai",
      OPENAI_BASE_URL: `${provider.base}/v1`,
      OPENAI_API_KEY: "sk-env",
    };
    const routedWithoutGateway = await withEngine({ env }, (base) =>
      run(
        base,
        ask({
          forwardedProps: {
            openbotModel: { model: OPENAI_MODEL },
            openbotModelRoute: { via: "anthropic", token: "run-token-5" },
          },
        }),
      ),
    );
    assert.equal(words(routedWithoutGateway.events), "from the environment");
    const withGatewayNoRoute = await withEngine(
      {
        env: {
          ...env,
          OPENBOT_MODEL_GATEWAY_URL: "http://127.0.0.1:9/api/model-provider",
        },
      },
      (base) =>
        run(
          base,
          ask({ forwardedProps: { openbotModel: { model: OPENAI_MODEL } } }),
        ),
    );
    assert.equal(words(withGatewayNoRoute.events), "from the environment");
    assert.deepEqual(
      provider.requests.map((request) => [
        request.path,
        request.headers.authorization,
      ]),
      [
        ["/v1/chat/completions", "Bearer sk-env"],
        ["/v1/chat/completions", "Bearer sk-env"],
      ],
    );
  } finally {
    await provider.close();
  }
});

test("A gateway route with no token is refused in words, and nothing is sent", async () => {
  await withGateway("openai", async (gateway) => {
    const result = await withEngine({ env: engineEnv(gateway.url) }, (base) =>
      run(
        base,
        ask({
          forwardedProps: {
            openbotModel: { model: OPENAI_MODEL },
            openbotModelRoute: { via: "openai" },
          },
        }),
      ),
    );
    const error = result.events.at(-1)!;
    assert.equal(error.type, "RUN_ERROR");
    assert.match(String(error.message), /model gateway/);
    assert.equal(gateway.requests.length, 0);
  });
});

test("Neither the run's token nor its forwardedProps reach the log, whatever fails", async () => {
  const TOKEN = "run-token-secret-6f1c";
  const logged: unknown[] = [];
  const log = {
    warn: (...args: unknown[]) => logged.push(...args),
    error: (...args: unknown[]) => logged.push(...args),
  };
  // Nothing answering at the gateway's address, then a gateway that refuses the token.
  await withEngine(
    { env: engineEnv("http://127.0.0.1:9/api/model-provider"), log },
    (base) =>
      run(
        base,
        ask({
          forwardedProps: {
            openbotSendOnce: true,
            openbotModel: { model: OPENAI_MODEL },
            openbotModelRoute: { via: "openai", token: TOKEN },
          },
        }),
      ),
  );
  await withGateway("anthropic", async (gateway) => {
    await withEngine({ env: engineEnv(gateway.url), log }, (base) =>
      run(
        base,
        ask({
          forwardedProps: {
            openbotModel: { model: ANTHROPIC_MODEL },
            openbotModelRoute: { via: "anthropic", token: TOKEN },
          },
        }),
      ),
    );
    assert.equal(gateway.requests[0]?.status, 401);
  });
  assert.ok(logged.length > 0, "the failures were logged");
  const text = logged.map((entry) => inspect(entry, { depth: 12 })).join("\n");
  assert.ok(!text.includes(TOKEN), "the run token is never logged");
  assert.ok(
    !text.includes("openbotModelRoute"),
    "forwardedProps are never logged",
  );
});

/*
 * FOUND ON OPENBOT CLOUD, 2026-12-03. A Bot on GPT-6.1 Terra, on the gateway's /v1/responses, said
 * "I'll make a short call deck…" and was writing the deck into a Google Slides call's arguments
 * when OpenAI's stream broke, 44 seconds in. The engine's fetch read `TypeError: terminated` (read
 * ECONNRESET), and the person read "The Bot stopped before it finished answering. Try again.", with
 * no way on. The server tells a dropped connection as one, with Carry on, when the engine says so.
 */
const SLIDES_TOOL = {
  name: "GOOGLESLIDES_CREATE_SLIDES_MARKDOWN",
  description: "Create a Google Slides presentation from Markdown.",
  parameters: {
    type: "object",
    properties: { title: { type: "string" }, markdown: { type: "string" } },
    required: ["title", "markdown"],
  },
};

const DECK = Array.from(
  { length: 40 },
  (_, slide) =>
    `## Slide ${slide + 1}\n\n- Spotify's use case\n- The Java/ADK POC\n- Open question ${slide + 1}`,
).join("\n\n---\n\n");

/*
 * A stream that breaks once is asked again by the engine itself (reconnect.test.ts). One that keeps
 * breaking through every try ends the run saying the connection dropped, as before.
 */
test("A model's stream that breaks part way through a call on the gateway's /v1/responses ends the run at once, saying the connection dropped, and carrying on answers", async (t) => {
  if (live) return; // A broken stream is the fake provider's to script.
  t.after(useRetryTiming({ firstWaitMs: 1, longestWaitMs: 2 }));
  const cut: Responder = (request, index) =>
    index === 0
      ? {
          text: "I'll make a short call deck around Spotify's use case and the Java/ADK POC.",
          calls: [
            {
              id: "call_slides",
              name: SLIDES_TOOL.name,
              args: { title: "Spotify call", markdown: DECK },
            },
          ],
          cut: true,
        }
      : pineapple(request, index);
  await withGateway(
    "openai",
    async (gateway) => {
      gateway.mint("run-token-cut");
      const forwardedProps = {
        openbotModel: { model: RESPONSES_MODEL, reasoningEffort: "low" },
        openbotModelRoute: { via: "openai", token: "run-token-cut" },
      };
      const first = await withEngine({ env: engineEnv(gateway.url) }, (base) =>
        run(base, ask({ tools: [SLIDES_TOOL], forwardedProps })),
      );
      assert.equal(
        gateway.requests[0]!.path,
        "/api/model-provider/v1/responses",
      );
      // A try that broke while writing a call isn't asked again here (Claude Code's rule): once.
      assert.equal(gateway.requests.length, 1, "asked once");
      // What the person saw before it broke stays: the line and the call it was making.
      assert.match(words(first.events), /short call deck/);
      assert.ok(
        first.events.some(
          (event) =>
            event.type === "TOOL_CALL_START" &&
            (event as { toolCallName?: string }).toolCallName ===
              SLIDES_TOOL.name,
        ),
        "the call it was writing was shown",
      );
      const errors = first.events.filter((event) => event.type === "RUN_ERROR");
      assert.equal(errors.length, 1, inspect(first.events.at(-1)));
      const error = first.events.at(-1) as unknown as {
        type: string;
        message: string;
        code?: string;
        metadata?: { errorCategory?: string };
      };
      assert.equal(error.type, "RUN_ERROR");
      assert.equal(error.code, "OPENBOT_MODEL_REFUSED");
      assert.equal(error.metadata?.errorCategory, "unknown");
      // Behind the gateway the engine can't tell which OpenAI-compatible provider answers; the
      // server, which can, names it in the sentence the person reads.
      assert.equal(
        error.message,
        "Connection dropped (ECONNRESET) before your model provider finished answering.",
      );

      // Carry on: the next run on the same engine is answered.
      gateway.mint("run-token-on");
      const next = await withEngine({ env: engineEnv(gateway.url) }, (base) =>
        run(
          base,
          ask({
            runId: "run-2",
            forwardedProps: {
              ...forwardedProps,
              openbotModelRoute: { via: "openai", token: "run-token-on" },
            },
          }),
        ),
      );
      assert.equal(
        next.events.at(-1)?.type,
        "RUN_FINISHED",
        inspect(next.events.at(-1)),
      );
      assert.match(words(next.events), /pineapple/i);
    },
    cut,
  );
});

/*
 * A PASS THAT RUNS OUT PART WAY. Found on staging: an unattended job ran past its run's ten-minute
 * pass, its next model call got the gateway's 401, and the run ended. The server now sends the
 * credential that renews the pass (`openbotModelRoute.refresh`), and the gateway says when it
 * refused a pass because it ran out (`x-openbot-pass: expired`). The engine renews it once, sends
 * the call again inside the client's own fetch, and keeps the fresh pass for the rest of the run
 * (shared/model-pass.ts).
 */
const PASS = {
  run: "run-token-ran-out",
  refresh: "obgr_refresh-credential",
  fresh: "obgw_fresh-run-token",
};

const modelFor = (via: Provider) =>
  via === "anthropic" ? ANTHROPIC_MODEL : OPENAI_MODEL;

/**
 * The engine's own model for a run on `via`, as `runAgent` builds it, on the gateway: one model call
 * of it at a time, streamed, as a run's step makes it. `engine` is its `MANAGED_AGENT_TOKEN`.
 */
const passModel = (
  gateway: Gateway,
  via: Provider,
  refresh?: string,
  engine: string | null = ENGINE_TOKEN,
) => {
  const model = chatModel(
    {
      model: modelFor(via),
      effort: "",
      sendOnce: true,
      route: { via, token: PASS.run, ...(refresh ? { refresh } : {}) },
    },
    {
      ...engineEnv(gateway.url),
      ...(engine !== null ? { MANAGED_AGENT_TOKEN: engine } : {}),
    },
  );
  return {
    async invoke(question: string) {
      let said = "";
      for await (const chunk of await model.stream(question))
        said += typeof chunk.content === "string" ? chunk.content : "";
      return said;
    },
  };
};

const seen = (gateway: Gateway) =>
  gateway.requests.map((request) => [request.auth?.token, request.status]);

/** A model call that ended with the gateway's 401 (`EXPIRED_BODIES`), as it came. */
function refusedAsItCame(error: unknown) {
  const text = inspect(error, { depth: 6 });
  assert.match(text, /401/);
  assert.match(text, /OpenBot couldn't tell who sent this model request/);
  return true;
}

for (const via of ["openai", "anthropic"] as const) {
  test(`On the ${via} route a pass that runs out part way is renewed once, the call sent again, and the run answers`, async () => {
    await withGateway(via, async (gateway) => {
      gateway.expire(PASS.run);
      gateway.renews(PASS.refresh, PASS.fresh);
      const result = await withEngine({ env: engineEnv(gateway.url) }, (base) =>
        run(
          base,
          ask({
            forwardedProps: {
              openbotModel: { model: modelFor(via) },
              openbotModelRoute: {
                via,
                token: PASS.run,
                refresh: PASS.refresh,
              },
            },
          }),
        ),
      );
      assert.equal(
        result.events.at(-1)?.type,
        "RUN_FINISHED",
        inspect(result.events.at(-1)),
      );
      assert.match(words(result.events), /pineapple/i);
      assert.deepEqual(gateway.passes, [PASS.refresh]);
      // The renewal carried the engine's own secret (`MANAGED_AGENT_TOKEN`); no model call did.
      assert.deepEqual(gateway.engines, [ENGINE_TOKEN]);
      assert.deepEqual(gateway.leaked, []);
      assert.deepEqual(seen(gateway), [
        [PASS.run, 401],
        [PASS.fresh, 200],
      ]);
      // One call to the engine's own retries: nothing to reconnect.
      assert.ok(
        !result.events.some(
          (event) =>
            event.type === "CUSTOM" &&
            (event as { name?: string }).name === RECONNECTING,
        ),
      );
      const text = inspect(result.events, { depth: 12 });
      for (const secret of Object.values(PASS))
        assert.ok(!text.includes(secret), "no pass reaches the run's events");
    });
  });

  test(`On the ${via} route the renewed pass is the run's: its next call carries it, and calls that run out together wait on one renewal`, async () => {
    await withGateway(via, async (gateway) => {
      gateway.expire(PASS.run);
      gateway.renews(PASS.refresh, PASS.fresh, { delayMs: 200 });
      const model = passModel(gateway, via, PASS.refresh);
      await Promise.all([
        model.invoke("Say pineapple."),
        model.invoke("Say pineapple."),
      ]);
      assert.deepEqual(
        gateway.passes,
        [PASS.refresh],
        "one renewal, not one a call",
      );
      await model.invoke("Say pineapple.");
      assert.deepEqual(gateway.passes, [PASS.refresh]);
      assert.deepEqual(seen(gateway), [
        [PASS.run, 401],
        [PASS.run, 401],
        [PASS.fresh, 200],
        [PASS.fresh, 200],
        [PASS.fresh, 200],
      ]);
    });
  });

  test(`On the ${via} route a 401 that is not a pass running out, a renewal refused, no refresh credential, and a fresh pass refused too are each handed back as the gateway said`, async () => {
    // A provider's own refusal of its key: a 401 without the header. Never renewed.
    await withGateway(via, async (gateway) => {
      gateway.expire(PASS.run, false);
      gateway.renews(PASS.refresh, PASS.fresh);
      await assert.rejects(
        passModel(gateway, via, PASS.refresh).invoke("Say pineapple."),
        refusedAsItCame,
      );
      assert.deepEqual(gateway.passes, []);
      assert.deepEqual(seen(gateway), [[PASS.run, 401]]);
    });
    // The gateway won't renew it: the original 401.
    await withGateway(via, async (gateway) => {
      gateway.expire(PASS.run);
      gateway.renews(PASS.refresh, PASS.fresh, { refuse: true });
      await assert.rejects(
        passModel(gateway, via, PASS.refresh).invoke("Say pineapple."),
        refusedAsItCame,
      );
      assert.deepEqual(gateway.passes, [PASS.refresh]);
      assert.deepEqual(seen(gateway), [[PASS.run, 401]]);
    });
    // An engine with no secret of its own configured, or a blank one: a refresh credential alone
    // renews nothing (RFC 6749 §6), so the renewal is never asked.
    for (const engine of [null, "  "]) {
      await withGateway(via, async (gateway) => {
        gateway.expire(PASS.run);
        gateway.renews(PASS.refresh, PASS.fresh);
        await assert.rejects(
          passModel(gateway, via, PASS.refresh, engine).invoke(
            "Say pineapple.",
          ),
          refusedAsItCame,
        );
        assert.deepEqual(gateway.passes, []);
        assert.deepEqual(seen(gateway), [[PASS.run, 401]]);
      });
    }
    // No refresh credential, as from a server before it: as before.
    await withGateway(via, async (gateway) => {
      gateway.expire(PASS.run);
      await assert.rejects(
        passModel(gateway, via).invoke("Say pineapple."),
        refusedAsItCame,
      );
      assert.deepEqual(gateway.passes, []);
      assert.deepEqual(seen(gateway), [[PASS.run, 401]]);
    });
    // The fresh pass refused as run out too: no second renewal, no loop.
    await withGateway(via, async (gateway) => {
      gateway.expire(PASS.run);
      gateway.expire(PASS.fresh);
      gateway.renews(PASS.refresh, PASS.fresh);
      await assert.rejects(
        passModel(gateway, via, PASS.refresh).invoke("Say pineapple."),
        refusedAsItCame,
      );
      assert.deepEqual(gateway.passes, [PASS.refresh]);
      assert.deepEqual(seen(gateway), [
        [PASS.run, 401],
        [PASS.fresh, 401],
      ]);
    });
  });
}
