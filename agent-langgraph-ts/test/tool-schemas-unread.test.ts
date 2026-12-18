/**
 * Every tool this engine is offered reaches its model as it was offered (src/capabilities.ts).
 *
 * Which tools wait behind a search is OpenBot's to decide, and where a run's model calls go through
 * OpenBot's model gateway, each waiting tool carries OpenBot's mark in its own JSON Schema, which the
 * gateway turns into the provider's own loading. So this engine keeps no list of which wait, exactly
 * as an AG-UI agent a person connects:
 * - It declares only that it turns its own tools off and hands back every call at
 *   `GET /capabilities`, behind the run's token.
 * - Through the gateway, every offered tool goes on every call, in the order offered, its schema
 *   exactly as offered (the mark included), and none marked by the engine itself.
 *
 * The gateway is the contract's (test/model-gateway.ts), with the fake provider behind it; no test
 * calls a real provider.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { always, fakeProvider } from "./fake-provider.ts";
import { conversation, run, TOKEN, withEngine } from "./helpers.ts";
import { modelGateway, type Provider } from "./model-gateway.ts";

/** OpenBot's mark on a tool that waits, in the tool's own schema. */
const MARK = "x-openbot-deferred";

const tool = (name: string, waits = false) => ({
  name,
  description: `The ${name} tool.`,
  parameters: {
    type: "object",
    properties: { q: { type: "string" } },
    ...(waits ? { [MARK]: true } : {}),
  },
});
const OFFERED = [
  tool("call_found_tool"),
  tool("gmail_fetch_emails", true),
  tool("slack_post_message", true),
];
const WAITING = ["gmail_fetch_emails", "slack_post_message"];

type Json = Record<string, unknown>;
const nameOf = (sent: Json) =>
  (sent.name ?? (sent.function as Json | undefined)?.name) as string;
/** A sent tool's schema, wherever its wire puts it. */
const schemaOf = (sent: Json) =>
  (sent.input_schema ??
    sent.parameters ??
    (sent.function as Json | undefined)?.parameters) as Json | undefined;

test("the engine declares only that it turns its own tools off and hands back every call, behind the run's own token", async () => {
  await withEngine({}, async (base) => {
    const declared = await fetch(`${base}/capabilities`, {
      headers: { "x-openbot-agent-token": TOKEN },
    });
    assert.equal(declared.status, 200);
    assert.deepEqual(await declared.json(), {
      custom: {
        // So a step marked off keeps its tools (tools-off.test.ts turns them off).
        "openbot.toolsOff": { version: 1 },
        // So OpenBot starts each call as it is written: no tool is ever run here.
        "openbot.clientExecutedTools": { version: 1 },
      },
    });
    const stranger = await fetch(`${base}/capabilities`);
    assert.equal(stranger.status, 401);
  });
});

for (const [via, model] of [
  ["anthropic", "claude-sonnet-5-5"],
  ["openai", "gpt-5.6-terra"],
] as [Provider, string][])
  test(`through the gateway on ${via}, every offered tool goes in its order with its schema as offered, none marked by the engine`, async () => {
    const fake = await fakeProvider(always({ text: "Done." }));
    const gateway = await modelGateway(
      {
        openai: { base: fake.base, key: "sk-upstream" },
        anthropic: { base: fake.base, key: "sk-ant-upstream" },
      },
      via,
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
          const answered = await run(
            base,
            conversation({
              tools: OFFERED,
              forwardedProps: {
                openbotModel: { model },
                openbotModelRoute: { via, token: "run-token" },
              },
            }),
          );
          assert.equal(answered.events.at(-1)?.type, "RUN_FINISHED");
        },
      );
      const sent = gateway.requests.find((request) => request.status === 200);
      assert.ok(sent, "the model was asked through the gateway");
      const tools = sent.body.tools as Json[];
      // Every offered tool, in its order (the engine's own recall after them).
      assert.deepEqual(
        tools.map(nameOf).slice(0, OFFERED.length),
        OFFERED.map((offered) => offered.name),
      );
      for (const sentTool of tools) {
        // OpenBot's mark reaches the gateway where OpenBot put it, and nowhere else.
        assert.equal(
          schemaOf(sentTool)?.[MARK] === true,
          WAITING.includes(nameOf(sentTool)),
          `${nameOf(sentTool)} carries the mark as offered`,
        );
        // The engine marks nothing itself.
        assert.equal(sentTool.defer_loading, undefined);
      }
    } finally {
      await gateway.close();
      await fake.close();
    }
  });
