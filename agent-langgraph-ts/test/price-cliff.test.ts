/**
 * No step of a long run crosses its model's price cliff.
 *
 * Past a prompt size some providers bill every token of the whole request at a higher rate: xAI's
 * Grok 4 models from 200,000 prompt tokens, Claude Haiku 5.5 from 100,000 (`price_cliffs` in
 * shared/model-call-policy.json). This engine clears old tool results at one trigger, in the room it
 * keeps itself (run.ts) and in Anthropic's own clearing (models.ts), and that trigger must start a
 * step below the cliff on every route the engine's calls take: a key on the provider's own address,
 * the xAI sign-in's proxy and the run the server routes through OpenBot's gateway, whose address
 * names no provider, and a Claude plan. Before, the trigger followed the window alone: 150,000 on a
 * Haiku 5.5 run, half as much again past its cliff.
 *
 * Claude Haiku 5.5 is the exception, by the lead's decision of 12 Dec 2026: every Claude route keeps
 * Claude Code's rule (`room_rules.claude_code`), and Claude Code compacts Haiku 5.5 near 400K like
 * every current native-1M model ("Current models with a native 1M window compact near 400K tokens",
 * code.claude.com/docs/en/model-config, read 12 Dec 2026), past its cliff. Nothing is cleared below
 * that point, and Anthropic is never asked to clear.
 *
 * The cliffs and the rule are read from the table, so one that moves moves what this expects.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { WINDOW_RESERVE_TOKENS } from "../../shared/context-window.ts";
import {
  priceCliff,
  type RouteId,
  routePolicy,
} from "../../shared/model-call-policy.ts";
import {
  type Env,
  type RunModel,
  runClearTrigger,
  runRoomRule,
} from "../src/models.ts";
import { always, fakeProvider } from "./fake-provider.ts";
import { conversation, run, withEngine } from "./helpers.ts";

const GROK = "grok-4.3";
const HAIKU = "claude-haiku-5-5";
const GATEWAY = "http://openbot.internal:3000/api/model-provider";
const WINDOWS = [undefined, 128_000, 200_000, 256_000, 1_000_000, 2_000_000];

const cliffOf = (route: RouteId, model: string) => {
  const cliff = priceCliff(routePolicy(route), model)?.above_input_tokens;
  assert.ok(cliff, `${route} names a price cliff for ${model}`);
  return cliff;
};

const runOf = (model: string, route?: RunModel["route"]): RunModel => ({
  model,
  effort: "",
  sendOnce: false,
  ...(route ? { route } : {}),
});

test("a Grok run clears a step below its price cliff and a Claude Haiku 5.5 run compacts at Claude Code's point, on every route the engine's calls take", async () => {
  const grokCliff = cliffOf("xai-api", GROK);
  const haikuCliff = cliffOf("anthropic-api", HAIKU);
  const routed = { OPENBOT_MODEL_GATEWAY_URL: GATEWAY };
  const runs: { name: string; run: RunModel; env: Env; cliff: number }[] = [
    {
      name: "Grok on a key at xAI's own address",
      run: runOf(GROK),
      env: { BOT_PROVIDER: "openai", OPENAI_BASE_URL: "https://api.x.ai/v1" },
      cliff: grokCliff,
    },
    {
      name: "Grok on the xAI sign-in, through OpenBot's gateway",
      run: runOf(""),
      env: {
        BOT_PROVIDER: "openai",
        BOT_MODEL: GROK,
        OPENAI_BASE_URL: `${GATEWAY}/v1`,
      },
      cliff: grokCliff,
    },
    {
      name: "Grok routed by the server through OpenBot's gateway",
      run: runOf(GROK, { via: "openai", token: "run-token" }),
      env: routed,
      cliff: grokCliff,
    },
    {
      name: "Grok named with its provider, routed through the gateway",
      run: runOf(`openai:${GROK}`, { via: "openai", token: "run-token" }),
      env: routed,
      cliff: grokCliff,
    },
    {
      name: "Haiku 5.5 on an Anthropic key",
      run: runOf(HAIKU),
      env: { BOT_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "sk-ant-test" },
      cliff: haikuCliff,
    },
    {
      name: "Haiku 5.5 routed by the server through OpenBot's gateway",
      run: runOf(HAIKU, { via: "anthropic", token: "run-token" }),
      env: routed,
      cliff: haikuCliff,
    },
    {
      name: "Haiku 5.5 on a Claude plan",
      run: runOf(HAIKU, { via: "claude-plan" }),
      env: routed,
      cliff: haikuCliff,
    },
  ];
  for (const each of runs)
    for (const window of WINDOWS) {
      if (each.cliff === haikuCliff) {
        // Claude Code's rule: compaction at the auto-compact window (400,000, or the model's own
        // where smaller) less 33,000, past the cliff on a window that large.
        const rule = runRoomRule(each.run, each.env, window);
        const point = Math.min(window ?? 1_000_000, 400_000) - 33_000;
        assert.equal(rule.kind, "compact", `${each.name}, window ${window}`);
        assert.equal(rule.compactAt, point, `${each.name}, window ${window}`);
        assert.equal(
          runClearTrigger(each.run, each.env, window),
          point,
          `${each.name}, window ${window}`,
        );
        continue;
      }
      assert.ok(
        runClearTrigger(each.run, each.env, window) + WINDOW_RESERVE_TOKENS <=
          each.cliff,
        `${each.name}, window ${window}: a step from the trigger stays under ${each.cliff}`,
      );
    }

  // And on the wire, for a Haiku 5.5 run routed through the gateway: Anthropic is never asked to
  // clear, by Claude Code's rule.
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
              openbotModel: { model: HAIKU },
              openbotModelRoute: { via: "anthropic", token: "run-token" },
              openbotContextWindow: 200_000,
            },
          }),
        ),
    );
    assert.equal(provider.requests.length, 1);
    const { body, headers } = provider.requests[0]!;
    assert.equal(body.context_management, undefined);
    assert.ok(
      !String(headers["anthropic-beta"] ?? "").includes("context-management"),
    );
  } finally {
    await provider.close();
  }
});

/*
 * BEHIND THE GATEWAY, NO CLEARING ON THE ENGINE'S OWN ESTIMATE. FOUND ON STAGING
 * (candidate-20261213-123, run GE52): a clearing past the hard cap on an estimate rewrote the history
 * the gateway had compacted, the gateway sent it whole, and three requests were refused. The gateway
 * holds the window itself; a run on its own key keeps the hard cap, the only guard in front of it.
 */
test("on a route that compacts, a run routed through the gateway has no hard cap of its own; a run on its own key keeps it", () => {
  const routed = runRoomRule(
    runOf(HAIKU, { via: "anthropic", token: "run-token" }),
    { OPENBOT_MODEL_GATEWAY_URL: GATEWAY },
    1_000_000,
  );
  assert.equal(routed.kind, "compact");
  assert.equal(routed.hardCap, Number.POSITIVE_INFINITY);
  const own = runRoomRule(
    runOf(HAIKU),
    { BOT_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "sk-ant-test" },
    1_000_000,
  );
  assert.equal(own.kind, "compact");
  assert.ok(Number.isFinite(own.hardCap ?? Number.NaN));
  // The compaction point is the same either way: only the estimate's clearing stands aside.
  assert.equal(routed.compactAt, own.compactAt);
});
