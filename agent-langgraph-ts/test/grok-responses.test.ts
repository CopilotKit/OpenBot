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
 * xAI is aimock, replaying a Grok tool loop strictly behind a recorder (shared/aimock-recorded.ts):
 * no test calls a real model provider.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { ChatOpenAI } from "@langchain/openai";
import {
  aimockFixture,
  givesBackEveryItem,
  inputOf,
  onlyAppends,
  withRequests,
} from "../../shared/aimock-recorded.ts";
import { chatModel, openAIRouteOf } from "../src/models.ts";
import { promptCacheKey } from "../src/prompt-cache-key.ts";
import {
  conversation,
  run,
  types,
  WEATHER_TOOL,
  withEngine,
} from "./helpers.ts";

const GROK_TOOL_LOOP = aimockFixture("xai-grok-tool-loop");
const ASK = "Weather in Paris, then Berlin?";

test("through the gateway, a run on xAI's row asks xAI's Responses API stateless, with the Bot's effort and its conversation's key", async () => {
  const xai = await withRequests(GROK_TOOL_LOOP);
  try {
    const env = {
      // aimock stands where the gateway would, answering `/v1/responses` as xAI does behind it.
      OPENBOT_MODEL_GATEWAY_URL: xai.url,
      BOT_PROVIDER: "openai",
      OPENAI_API_KEY: "",
    };
    await withEngine({ env }, async (base) => {
      const result = await run(
        base,
        conversation({
          threadId: "grok-thread",
          messages: [
            {
              id: "standing-role:test-bot",
              role: "system",
              content: "You are Test Bot.",
            },
            { id: "u1", role: "user", content: ASK },
          ],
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
    // The Bot's own effort, never lowered.
    assert.deepEqual(sent?.body.reasoning, { effort: "high" });
    // The conversation's key, which the gateway also sends as `x-grok-conv-id`.
    assert.equal(sent?.body.prompt_cache_key, promptCacheKey("grok-thread"));
    assert.equal(sent?.body.previous_response_id, undefined);
    // xAI handed back its encrypted reasoning, for the next step to give back.
    assert.ok(
      sent?.output.some(
        (item) =>
          item.type === "reasoning" &&
          typeof item.encrypted_content === "string",
      ),
    );
  } finally {
    await xai.close();
  }
});

test("within a run, every step gives back every item xAI returned, reasoning unchanged, and only appends to what it sent", async () => {
  const xai = await withRequests(GROK_TOOL_LOOP);
  try {
    const model = chatModel(
      {
        model: "grok-4.7",
        effort: "high",
        sendOnce: false,
        route: { via: "openai", token: "run-token", policy: "xai-api" },
      },
      { OPENBOT_MODEL_GATEWAY_URL: xai.url },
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
      { role: "user", content: ASK },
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
          content: JSON.stringify({
            city: call.args.city,
            celsius: call.args.city === "Paris" ? 15 : 11,
          }),
        });
    }
    assert.deepEqual(
      xai.requests.map((sent) => sent.status),
      [200, 200, 200],
    );
    // Steps 2 and 3 give back every item xAI returned before them, reasoning byte for byte.
    assert.deepEqual(givesBackEveryItem(xai.requests), []);
    assert.deepEqual(
      xai.requests.map(
        (sent) =>
          inputOf(sent).filter((item) => item.type === "reasoning").length,
      ),
      [0, 1, 2],
    );
    // And only append, so xAI reads each step from cache up to its new items.
    assert.deepEqual(onlyAppends(xai.requests), []);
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
  const behindRouter = openAIRouteOf({}, routed, "x-ai/grok-4.7");
  assert.equal(behindRouter.id, "openrouter");
  assert.equal(behindRouter.wire, "openai.chat");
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
