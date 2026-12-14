/**
 * Tools that wait behind `search_tools`, as this engine sends them (src/deferred-tools.ts).
 *
 * FOUND IN THE PARITY RUNS OF 11 DEC 2026: a search's finds joined the tool list the next step was
 * sent, and every provider caches that list first, so the call after a search read 39% of its input
 * from cache against 87.5% otherwise. OpenBot now keeps a step's list the same and names the tools
 * that wait in a context entry to an engine that declares `openbot.deferredTools`. This one does:
 * - It says so at `GET /capabilities`, behind the same token as a run.
 * - Through OpenBot's model gateway, every waiting tool goes on every step, in the order offered,
 *   marked `defer_loading: true`, for the gateway to load the provider's own way.
 * - On a key of its own, the waiting tools are left out, the same on every step, and a search's
 *   finds are called through `call_found_tool`, as a Bot that declares nothing does.
 * - The context entry never reaches the model.
 *
 * The gateway is the contract's (test/model-gateway.ts), with the fake provider behind it; no test
 * calls a real provider.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { always, fakeProvider } from "./fake-provider.ts";
import { conversation, run, TOKEN, withEngine } from "./helpers.ts";
import { modelGateway, type Provider } from "./model-gateway.ts";

const tool = (name: string) => ({
  name,
  description: `The ${name} tool.`,
  parameters: { type: "object", properties: { q: { type: "string" } } },
});
const OFFERED = [
  tool("search_tools"),
  tool("call_found_tool"),
  tool("gmail_fetch_emails"),
  tool("slack_post_message"),
];
const WAITING = ["gmail_fetch_emails", "slack_post_message"];
const CONTEXT = [
  {
    description: "OpenBot deferred tools",
    value: JSON.stringify({ version: 1, tools: WAITING }),
  },
];

type Json = Record<string, unknown>;
const nameOf = (sent: Json) =>
  (sent.name ?? (sent.function as Json | undefined)?.name) as string;

test("the engine declares that it loads waiting tools and turns its own tools off, behind the run's own token", async () => {
  await withEngine({}, async (base) => {
    const declared = await fetch(`${base}/capabilities`, {
      headers: { "x-openbot-agent-token": TOKEN },
    });
    assert.equal(declared.status, 200);
    assert.deepEqual(await declared.json(), {
      custom: {
        "openbot.deferredTools": { version: 1 },
        // So a step marked off keeps its tools (tools-off.test.ts turns them off).
        "openbot.toolsOff": { version: 1 },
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
  test(`through the gateway on ${via}, every waiting tool goes marked defer_loading, in the order offered`, async () => {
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
              context: CONTEXT,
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
      const names = tools.map(nameOf);
      // Every offered tool, in its order (the engine's own recall after them).
      assert.deepEqual(
        names.slice(0, OFFERED.length),
        OFFERED.map((offered) => offered.name),
      );
      for (const sentTool of tools)
        assert.equal(
          sentTool.defer_loading === true,
          WAITING.includes(nameOf(sentTool)),
          `${nameOf(sentTool)} marked as it waits`,
        );
      assert.doesNotMatch(JSON.stringify(sent.body), /OpenBot deferred tools/);
    } finally {
      await gateway.close();
      await fake.close();
    }
  });

test("on a key of its own, the waiting tools are left out of every step, and nothing is marked", async () => {
  const fake = await fakeProvider(always({ text: "Done." }));
  try {
    await withEngine(
      {
        env: {
          BOT_PROVIDER: "anthropic",
          ANTHROPIC_API_KEY: "sk-ant-test",
          ANTHROPIC_BASE_URL: fake.base,
        },
      },
      async (base) => {
        const answered = await run(
          base,
          conversation({
            tools: OFFERED,
            context: CONTEXT,
            forwardedProps: { openbotModel: { model: "claude-sonnet-5-5" } },
          }),
        );
        assert.equal(answered.events.at(-1)?.type, "RUN_FINISHED");
      },
    );
    const sent = fake.requests[0]?.body as Json | undefined;
    assert.ok(sent, "the model was asked");
    const names = (sent.tools as Json[]).map(nameOf);
    for (const waiting of WAITING) assert.ok(!names.includes(waiting));
    assert.ok(
      names.includes("search_tools") && names.includes("call_found_tool"),
    );
    assert.doesNotMatch(
      JSON.stringify(sent),
      /defer_loading|OpenBot deferred tools/,
    );
  } finally {
    await fake.close();
  }
});
