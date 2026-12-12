/**
 * A Grok call goes to xAI's Responses API, stateless, keyed to its conversation, on every way this
 * engine reaches xAI: through OpenBot's model gateway (the server names xAI's row in
 * `openbotModelRoute.policy`, since the gateway's address can't) and on an xAI key at xAI's own
 * address.
 *
 * WHY: xAI lists Chat Completions as deprecated ("strictly worse performance than the Responses
 * API"), and it has no field for a Grok model's encrypted reasoning, so a tool loop sent there throws
 * the model's thinking away after every step and returns 200 (docs.grok.com, Chat Completions
 * (legacy) and Troubleshooting reasoning, read 2026-12-11). Until 11 Dec 2026 this engine sent every
 * Grok call to Chat Completions: the provider table names xAI's wire, and the engine never read it.
 *
 * The provider is shared/testing/xai-fake.ts: xAI's wire as its docs describe it, refusals included.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { ChatOpenAI } from "@langchain/openai";
import { cachedShare, xaiFake } from "../../shared/testing/xai-fake.ts";
import { chatModel, openAIRouteOf } from "../src/models.ts";
import { promptCacheKey } from "../src/prompt-cache-key.ts";
import {
  conversation,
  run,
  types,
  WEATHER_TOOL,
  withEngine,
} from "./helpers.ts";

test("through the gateway, a run on xAI's row asks xAI's Responses API stateless, with the Bot's effort and its conversation's key", async () => {
  const xai = await xaiFake(() => ({
    reasoning: "The person asks about the weather; call the tool.",
    calls: [{ name: "get_weather", arguments: '{"city":"Paris"}' }],
  }));
  try {
    const env = {
      // The fake stands where the gateway would, answering `/v1/responses` as xAI does behind it.
      OPENBOT_MODEL_GATEWAY_URL: xai.base.replace(/\/v1$/, ""),
      BOT_PROVIDER: "openai",
      OPENAI_API_KEY: "",
    };
    await withEngine({ env }, async (base) => {
      const result = await run(
        base,
        conversation({
          threadId: "grok-thread",
          tools: [WEATHER_TOOL],
          forwardedProps: {
            openbotModel: { model: "grok-4.7", reasoningEffort: "high" },
            openbotModelRoute: {
              via: "openai",
              token: "run-token",
              policy: "xai-api",
            },
          },
        }),
      );
      assert.ok(types(result.events).includes("TOOL_CALL_START"));
      assert.equal(types(result.events).at(-1), "RUN_FINISHED");
    });
    assert.equal(xai.requests.length, 1);
    const [sent] = xai.requests;
    assert.equal(sent?.status, 200);
    assert.equal(sent?.path, "/v1/responses");
    assert.equal(sent?.headers.authorization, "Bearer run-token");
    assert.equal(sent?.body.model, "grok-4.7");
    // Stateless, as xAI's row says: nothing stored at xAI, the reasoning asked back.
    assert.equal(sent?.body.store, false);
    assert.deepEqual(sent?.body.include, ["reasoning.encrypted_content"]);
    // The Bot's own effort, never lowered (decision 4 on the speed page).
    assert.deepEqual(sent?.body.reasoning, { effort: "high" });
    // The conversation's key, which the gateway also sends as `x-grok-conv-id`.
    assert.equal(sent?.body.prompt_cache_key, promptCacheKey("grok-thread"));
    assert.equal(sent?.body.previous_response_id, undefined);
  } finally {
    await xai.close();
  }
});

test("within a run, every step gives back the reasoning xAI returned, which xAI decrypts, and reads the conversation from cache", async () => {
  const xai = await xaiFake((_, index) =>
    index < 2
      ? {
          reasoning: `Step ${index + 1}: look up the next city.`,
          calls: [
            {
              name: "get_weather",
              arguments: JSON.stringify({ city: index ? "Berlin" : "Paris" }),
            },
          ],
        }
      : { reasoning: "Both found; answer.", text: "Paris 15°C, Berlin 11°C." },
  );
  try {
    const model = chatModel(
      {
        model: "grok-4.7",
        effort: "high",
        sendOnce: false,
        route: { via: "openai", token: "run-token", policy: "xai-api" },
      },
      { OPENBOT_MODEL_GATEWAY_URL: xai.base.replace(/\/v1$/, "") },
    );
    assert.ok(model instanceof ChatOpenAI);
    const bound = (model as ChatOpenAI).bindTools([
      {
        type: "function",
        function: {
          name: WEATHER_TOOL.name,
          description: WEATHER_TOOL.description,
          parameters: WEATHER_TOOL.parameters,
        },
      },
    ]);
    const history: Parameters<typeof bound.invoke>[0] = [
      {
        role: "system",
        content: `You are Test Bot. ${"Standing instructions. ".repeat(400)}`,
      },
      { role: "user", content: "Weather in Paris, then Berlin?" },
    ];
    const key = promptCacheKey("grok-loop");
    for (let step = 0; step < 3; step++) {
      const answer = await bound.invoke(history, {
        promptCacheKey: key,
      } as never);
      (history as unknown[]).push(answer);
      for (const call of answer.tool_calls ?? [])
        (history as unknown[]).push({
          role: "tool",
          tool_call_id: call.id,
          content: JSON.stringify({ celsius: step ? 11 : 15 }),
        });
    }
    assert.equal(xai.requests.length, 3);
    for (const sent of xai.requests) assert.equal(sent.status, 200);
    // Steps 2 and 3 carry every reasoning item xAI returned before them, unchanged.
    for (const [index, sent] of xai.requests.entries()) {
      const carried = (sent.body.input as { type?: string }[]).filter(
        (item) => item.type === "reasoning",
      );
      assert.equal(carried.length, index, `step ${index + 1}`);
    }
    assert.equal(xai.droppedReasoning, 0);
    assert.equal(xai.unmatchedResults, 0);
    // After step 2, 90% and more of each step's input is read from cache.
    for (const sent of xai.requests.slice(1))
      assert.ok(cachedShare(sent) >= 0.9, `cached ${cachedShare(sent)}`);
  } finally {
    await xai.close();
  }
});

test("on an xAI key at xAI's own address, the engine picks xAI's row and its Responses API; anywhere else nothing changes", () => {
  const key = {
    OPENAI_BASE_URL: "https://api.x.ai/v1",
    OPENAI_API_KEY: "xai-key",
  };
  assert.equal(openAIRouteOf({}, key, "grok-4.7").id, "xai-api");
  const grok = chatModel(
    { model: "grok-4.7", effort: "", sendOnce: false },
    { ...key, BOT_PROVIDER: "openai" },
  ) as ChatOpenAI;
  assert.ok(grok instanceof ChatOpenAI);
  assert.equal(grok.useResponsesApi, true);
  assert.equal(grok.zdrEnabled, true);
  // A Grok model behind a router stays on Chat Completions, the router's way.
  const routed = {
    OPENAI_BASE_URL: "https://openrouter.ai/api/v1",
    OPENAI_API_KEY: "k",
  };
  assert.equal(
    openAIRouteOf({}, routed, "x-ai/grok-4.7").id,
    "openai-compatible",
  );
  // So does the gateway when the server names no row (a server from before it).
  assert.equal(
    openAIRouteOf(
      { route: { via: "openai", token: "t" } },
      { OPENAI_BASE_URL: "http://openbot/api/model-provider/v1" },
      "grok-4.7",
    ).id,
    "openai-compatible",
  );
});
