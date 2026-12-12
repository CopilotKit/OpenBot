/**
 * A run on a model its listing gives no window for still clears where the model's real window says.
 *
 * FOUND ON STAGING, 12 DEC 2026: a ChatGPT-plan Bot on gpt-6.1-sol cleared its old tool results at
 * the unknown window's 100,000 input tokens, because OpenAI's model listing names no window. Its
 * real window is 922,000 input tokens, so it should have cleared at 150,000. With about 55,000 of
 * instructions and tools in every request, the room had almost no band and rewrote the history
 * every few steps, each time a cache miss.
 *
 * Now the shared table (`windows` in shared/model-call-policy.json) answers where the listing is
 * silent, on every route this engine's calls take, and on the wire Anthropic is told to clear from
 * it too. A model the table doesn't name stays at 100,000.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MOST_TRIGGER_TOKENS,
  UNKNOWN_WINDOW_TRIGGER_TOKENS,
} from "../../shared/context-window.ts";
import {
  type Env,
  type RunModel,
  runClearTrigger,
  runRoomRule,
} from "../src/models.ts";
import { always, fakeProvider } from "./fake-provider.ts";
import { conversation, run, withEngine } from "./helpers.ts";

const GATEWAY = "http://openbot.internal:3000/api/model-provider";

const runOf = (model: string, route?: RunModel["route"]): RunModel => ({
  model,
  effort: "",
  sendOnce: false,
  ...(route ? { route } : {}),
});

test("a model the listing gives no window for clears at 150,000, by the shared table, on every route", () => {
  const routed = { OPENBOT_MODEL_GATEWAY_URL: GATEWAY };
  const runs: { name: string; run: RunModel; env: Env }[] = [
    {
      name: "gpt-6.1-sol on a ChatGPT plan, routed by the server",
      run: runOf("gpt-6.1-sol", { via: "chatgpt-plan" }),
      env: routed,
    },
    {
      name: "gpt-6.1-sol on the ChatGPT plan's engine",
      run: runOf("gpt-6.1-sol"),
      env: { CHATGPT_PLAN_HARNESS_URL: "http://chatgpt-plan.internal:8000" },
    },
    {
      name: "gpt-6.1-sol on an OpenAI key",
      run: runOf("gpt-6.1-sol"),
      env: { BOT_PROVIDER: "openai", OPENAI_API_KEY: "sk-test" },
    },
    {
      name: "Claude Sonnet 5.5 routed through OpenBot's gateway",
      run: runOf("claude-sonnet-5-5", { via: "anthropic", token: "run-token" }),
      env: routed,
    },
    {
      name: "Gemini 4 Neon behind an OpenAI-compatible router",
      run: runOf("google/gemini-4-neon"),
      env: {
        BOT_PROVIDER: "openai",
        OPENAI_BASE_URL: "https://openrouter.ai/api/v1",
      },
    },
    {
      name: "Claude Opus 5.5 through a Bedrock profile",
      run: runOf("us.anthropic.claude-opus-5-5"),
      env: {
        BOT_PROVIDER: "openai",
        OPENAI_BASE_URL:
          "https://bedrock-runtime.us-east-1.amazonaws.com/openai/v1",
      },
    },
  ];
  /*
   * On the OpenAI routes (a ChatGPT plan, an OpenAI key) GPT keeps Codex's rule: nothing cleared
   * below the hard cap, 95% of Codex's 500,000 window for gpt-6.1-sol, with OpenAI's own compaction
   * at 90% (shared/model-call-policy.json `room_rules.codex`). Every other route as before.
   */
  const openai = new Set([
    "gpt-6.1-sol on a ChatGPT plan, routed by the server",
    "gpt-6.1-sol on the ChatGPT plan's engine",
    "gpt-6.1-sol on an OpenAI key",
  ]);
  for (const each of runs) {
    assert.equal(
      runClearTrigger(each.run, each.env, undefined),
      openai.has(each.name) ? 475_000 : MOST_TRIGGER_TOKENS,
      each.name,
    );
    const rule = runRoomRule(each.run, each.env, undefined);
    assert.equal(
      rule.kind ?? "clear",
      openai.has(each.name) ? "cut_once" : "clear",
      each.name,
    );
    if (openai.has(each.name)) assert.equal(rule.compactAt, 450_000, each.name);
  }

  // The window the listing gave still wins: a 128K model's hard cap is 95% of it.
  assert.equal(
    runClearTrigger(
      runOf("gpt-6.1-sol"),
      { BOT_PROVIDER: "openai", OPENAI_API_KEY: "sk-test" },
      128_000,
    ),
    121_600,
  );
  // And a model nobody names stays where it was.
  assert.equal(
    runClearTrigger(
      runOf("qwen/qwen3-8b"),
      {
        BOT_PROVIDER: "openai",
        OPENAI_BASE_URL: "https://openrouter.ai/api/v1",
      },
      undefined,
    ),
    UNKNOWN_WINDOW_TRIGGER_TOKENS,
  );
});

test("Anthropic is told to clear a Claude Sonnet 5.5 run from 150,000 when the server names no window", async () => {
  const provider = await fakeProvider(always({ text: "Done." }));
  try {
    await withEngine(
      {
        env: {
          OPENBOT_MODEL_GATEWAY_URL: `${provider.base}/api/model-provider`,
        },
      },
      (base) =>
        run(
          base,
          conversation({
            forwardedProps: {
              openbotModel: { model: "claude-sonnet-5-5" },
              openbotModelRoute: { via: "anthropic", token: "run-token" },
            },
          }),
        ),
    );
    assert.equal(provider.requests.length, 1);
    const sent = provider.requests[0]!.body.context_management as {
      edits: { trigger: { value: number } }[];
    };
    assert.ok(sent, "the request asks Anthropic to clear");
    assert.equal(sent.edits[0]!.trigger.value, MOST_TRIGGER_TOKENS);
  } finally {
    await provider.close();
  }
});
