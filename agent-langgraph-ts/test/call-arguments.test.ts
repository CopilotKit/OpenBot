/**
 * Every call in an answer with several calls reaches the run with its own arguments, however the
 * provider streams them (src/call-arguments.ts).
 *
 * FOUND IN OPENBOT DOGFOODING, 18 Dec 2026: every call in a model answer with several calls reached
 * its tool with `{}`, on a GPT model on the Responses API. For such an answer the ChatGPT plan's
 * Codex backend sends no argument deltas: each call's arguments come whole on its `.done` events
 * (TauricResearch/TradingAgents#1672, pydantic/pydantic-ai#9996, BerriAI/litellm#45348; and from
 * api.openai.com itself, BerriAI/litellm#53159). @langchain/openai builds a call from its deltas
 * alone, so every such call had no arguments.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeProvider } from "./fake-provider.ts";
import {
  conversation,
  type Event,
  pendingOf,
  run,
  WEATHER_TOOL,
  withEngine,
} from "./helpers.ts";

const CALLS = [
  { id: "call_paris", name: "get_weather", args: { city: "Paris, France" } },
  { id: "call_tokyo", name: "get_weather", args: { city: "Tokyo, Japan" } },
];

for (const shape of ["sent only on .done", "streamed in deltas"] as const)
  test(`Each of several calls on the Responses API carries its own arguments, ${shape}`, async () => {
    const provider = await fakeProvider(() => ({
      calls: CALLS,
      argumentsOnlyOnDone: shape === "sent only on .done",
    }));
    try {
      const result = await withEngine(
        {
          env: {
            BOT_PROVIDER: "openai",
            OPENAI_API_KEY: "sk-test",
            OPENAI_BASE_URL: `${provider.base}/v1`,
          },
        },
        (base) =>
          run(
            base,
            conversation({
              tools: [WEATHER_TOOL],
              forwardedProps: { openbotModel: { model: "gpt-5.6-terra" } },
            }),
          ),
      );
      assert.ok(
        provider.requests.every((request) =>
          request.path.endsWith("/responses"),
        ),
        "on the Responses API",
      );
      const args = (id: string) =>
        result.events
          .filter(
            (event: Event) =>
              event.type === "TOOL_CALL_ARGS" && event.toolCallId === id,
          )
          .map((event) => event.delta)
          .join("");
      for (const call of CALLS)
        assert.deepEqual(JSON.parse(args(call.id) || "{}"), call.args, call.id);
      assert.equal(result.events.at(-1)!.type, "RUN_FINISHED");
      assert.deepEqual(pendingOf(result.events), ["call_paris", "call_tokyo"]);
    } finally {
      await provider.close();
    }
  });
