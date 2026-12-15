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
 * it too. Since the harness round of 14 Dec 2026 every route compacts (Codex's rule on GPT, Claude
 * Code's on every other), so no route clears mid-run; a model the table doesn't name is counted in
 * its rule's fallback window.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { UNKNOWN_WINDOW_TRIGGER_TOKENS } from "../../shared/context-window.ts";
import {
  type Env,
  type RunModel,
  runClearTrigger,
  runRoomRule,
} from "../src/models.ts";
import { always, fakeProvider } from "./fake-provider.ts";
import { conversation, run, withEngine } from "./helpers.ts";
import { assertKeepsAllThinking } from "./kept-thinking.ts";

const GATEWAY = "http://openbot.internal:3000/api/model-provider";

const runOf = (model: string, route?: RunModel["route"]): RunModel => ({
  model,
  effort: "",
  sendOnce: false,
  ...(route ? { route } : {}),
});

test("a model the listing gives no window for compacts at its rule's point for the shared table's window, on every route", () => {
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
   * On the OpenAI routes (a ChatGPT plan, an OpenAI key) GPT keeps the compact rule at Codex's
   * point: nothing cleared below OpenAI's own compaction, at 90% of Codex's 500,000 window for
   * gpt-6.1-sol (shared/model-call-policy.json `room_rules.codex`). Every other route as before.
   */
  const openai = new Set([
    "gpt-6.1-sol on a ChatGPT plan, routed by the server",
    "gpt-6.1-sol on the ChatGPT plan's engine",
    "gpt-6.1-sol on an OpenAI key",
  ]);
  /*
   * On every other route Claude Code's rule (`room_rules.claude_code`), Claude or not: nothing
   * cleared below its compaction point, 400,000 less 33,000 on a model with a window of 1M.
   */
  const compactAt = (name: string) => (openai.has(name) ? 450_000 : 367_000);
  for (const each of runs) {
    const point = compactAt(each.name);
    assert.equal(
      runClearTrigger(each.run, each.env, undefined),
      point,
      each.name,
    );
    const rule = runRoomRule(each.run, each.env, undefined);
    assert.equal(rule.kind, "compact", each.name);
    assert.equal(rule.compactAt, point, each.name);
  }

  // The window the listing gave still wins: a 128K model compacts at 90% of it.
  assert.equal(
    runClearTrigger(
      runOf("gpt-6.1-sol"),
      { BOT_PROVIDER: "openai", OPENAI_API_KEY: "sk-test" },
      128_000,
    ),
    115_200,
  );
  // And a model nobody names is counted in Claude Code's fallback window, 200,000: compacted at
  // 167,000, past where it was cleared before (100,000), with nothing cleared mid-run.
  assert.equal(
    runClearTrigger(
      runOf("qwen/qwen3-8b"),
      {
        BOT_PROVIDER: "openai",
        OPENAI_BASE_URL: "https://openrouter.ai/api/v1",
      },
      undefined,
    ),
    167_000,
  );
  assert.ok(167_000 > UNKNOWN_WINDOW_TRIGGER_TOKENS);
});

test("Anthropic is never told to clear a Claude Sonnet 5.5 run, which compacts at Claude Code's point, when the server names no window", async () => {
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
    // Claude Code's rule: nothing cleared mid-run; its one edit keeps every earlier thought.
    assertKeepsAllThinking(provider.requests[0]!);
    // Compacted at Claude Code's point for the model instead.
    assert.equal(
      runRoomRule(
        runOf("claude-sonnet-5-5", { via: "anthropic", token: "run-token" }),
        { OPENBOT_MODEL_GATEWAY_URL: GATEWAY },
        undefined,
      ).compactAt,
      367_000,
    );
  } finally {
    await provider.close();
  }
});
