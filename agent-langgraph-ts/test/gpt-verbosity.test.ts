/**
 * A built-in Bot on GPT asks the model to write tersely (`text.verbosity: "low"`,
 * shared/harness-profile/gpt-verbosity.ts), on every way the engine reaches GPT, and no other model
 * is sent it.
 *
 * Before 18 Dec 2026 no call carried a verbosity, so GPT-6.2 wrote at the API's default, `medium`,
 * at about 19 seconds per 1,000 output tokens. Each case runs one real turn through the engine and
 * reads what the provider was sent: behind the model gateway on an OpenAI key's row and on a ChatGPT
 * plan's row, and on a key with no gateway on both of OpenAI's APIs.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { always, fakeProvider } from "./fake-provider.ts";
import { conversation, run, WEATHER_TOOL, withEngine } from "./helpers.ts";
import { modelGateway } from "./model-gateway.ts";

/** The verbosity a request asked for, on either API: Responses' `text.verbosity`, else Chat's. */
function verbosityOf(body: Record<string, unknown>): unknown {
  const text = body.text as { verbosity?: unknown } | undefined;
  return text?.verbosity ?? body.verbosity;
}

async function throughGateway(model: string, policy: string) {
  const fake = await fakeProvider(always({ text: "Done." }));
  const gateway = await modelGateway(
    {
      openai: { base: fake.base, key: "sk-upstream-openai" },
      anthropic: { base: fake.base, key: "sk-ant-upstream" },
    },
    "openai",
  );
  try {
    gateway.mint("run-token");
    await withEngine(
      {
        env: {
          OPENBOT_MODEL_GATEWAY_URL: gateway.url,
          BOT_PROVIDER: "openai",
          OPENAI_API_KEY: "",
          ANTHROPIC_API_KEY: "",
        },
      },
      async (base) => {
        const done = await run(
          base,
          conversation({
            tools: [WEATHER_TOOL],
            forwardedProps: {
              openbotModel: { model, reasoningEffort: "high" },
              openbotModelRoute: { via: "openai", token: "run-token", policy },
            },
          }),
        );
        assert.equal(done.events.at(-1)?.type, "RUN_FINISHED", model);
      },
    );
    assert.ok(gateway.requests.length > 0, `${model}: nothing was sent`);
    return gateway.requests.map((request) => request.body);
  } finally {
    await gateway.close();
    await fake.close();
  }
}

async function onAKey(model: string) {
  const fake = await fakeProvider(always({ text: "Done." }));
  try {
    await withEngine(
      {
        env: {
          BOT_PROVIDER: "openai",
          OPENAI_API_KEY: "sk-test",
          OPENAI_BASE_URL: `${fake.base}/v1`,
        },
      },
      async (base) => {
        const done = await run(
          base,
          conversation({
            tools: [WEATHER_TOOL],
            forwardedProps: { openbotModel: { model } },
          }),
        );
        assert.equal(done.events.at(-1)?.type, "RUN_FINISHED", model);
      },
    );
    assert.ok(fake.requests.length > 0, `${model}: nothing was sent`);
    return fake.requests.map((request) => ({
      path: request.path,
      body: request.body,
    }));
  } finally {
    await fake.close();
  }
}

test("a built-in Bot on GPT-6.2 asks for low verbosity behind the gateway, on a key's row and a plan's", async () => {
  for (const policy of ["openai-api", "chatgpt-plan"]) {
    for (const body of await throughGateway("gpt-6.2-sol", policy)) {
      assert.deepEqual(body.text, { verbosity: "low" }, policy);
    }
  }
});

test("on a key with no gateway it asks the same, on the Responses API and on Chat Completions", async () => {
  const responses = await onAKey("gpt-6.2-sol");
  for (const { path, body } of responses) {
    assert.equal(path, "/v1/responses");
    assert.equal(verbosityOf(body), "low");
  }
  // GPT-5.2 is served tools on Chat Completions, where the field is top-level.
  const chat = await onAKey("gpt-5.2");
  for (const { path, body } of chat) {
    assert.equal(path, "/v1/chat/completions");
    assert.equal(verbosityOf(body), "low");
  }
});

test("no other model is sent a verbosity: Gemini, Grok, an unknown model, a GPT before GPT-5", async () => {
  for (const [model, policy] of [
    ["gemini-3.1-pro", "gemini-api"],
    ["grok-4.3", "xai-api"],
    ["acme-large-1", "openai-api"],
  ] as const) {
    for (const body of await throughGateway(model, policy))
      assert.equal(verbosityOf(body), undefined, model);
  }
  for (const { body } of await onAKey("gpt-4.1"))
    assert.equal(verbosityOf(body), undefined, "gpt-4.1");
});
