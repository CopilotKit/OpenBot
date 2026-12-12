/**
 * The room counts the tools the model holds, not the waiting ones this engine sends marked deferred.
 *
 * Through OpenBot's model gateway every tool that waits behind `search_tools` goes on every step,
 * whole, marked `defer_loading` (src/deferred-tools.ts), and the provider keeps it out of the model's
 * context until a search loads it: Anthropic "excludes deferred tools from the system-prompt prefix",
 * and OpenAI's tool search loads them "at the end of the context window" (platform.claude.com and
 * developers.openai.com, tool search, read 12 Dec 2026). FOUND ON CANDIDATE 3 (12 Dec 2026): the room
 * around a connected Bot counted such tools whole, came past its trigger on a short conversation, and
 * cleared an earlier result every couple of steps, so each request's conversation changed and the
 * provider's cache was written again from there. This engine's room counted them the same way.
 *
 * The gateway is the contract's (test/model-gateway.ts), with the fake provider behind it; no test
 * calls a real provider.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { always, fakeProvider } from "./fake-provider.ts";
import { conversation, run, withEngine } from "./helpers.ts";
import { modelGateway } from "./model-gateway.ts";

const tool = (name: string, description: string) => ({
  name,
  description,
  parameters: { type: "object", properties: { q: { type: "string" } } },
});

/** 150 waiting tools with long descriptions: about 160,000 characters, past the trigger with the thread. */
const WAITING = Array.from({ length: 150 }, (_, n) =>
  tool(
    `app_action_${n}`,
    `Does action ${n}. ${"Long app description. ".repeat(46)}`,
  ),
);
const OFFERED = [
  tool("search_tools", "Find tools."),
  tool("call_found_tool", "Call a found tool."),
  tool("lookup", "Look something up."),
  ...WAITING,
];
const CONTEXT = [
  {
    description: "OpenBot deferred tools",
    value: JSON.stringify({
      version: 1,
      tools: WAITING.map((waiting) => waiting.name),
    }),
  },
];

/** Forty-two earlier lookups, each with a 5,000-character result: under the trigger alone. */
function thread(context: unknown[]) {
  const messages: Record<string, unknown>[] = [
    { id: "u1", role: "user", content: "Find my customers' emails." },
  ];
  for (let i = 0; i < 42; i += 1) {
    messages.push({
      id: `a${i}`,
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: `call_${i}`,
          type: "function",
          function: {
            name: "lookup",
            arguments: JSON.stringify({ q: `page ${i}` }),
          },
        },
      ],
    });
    messages.push({
      id: `t${i}`,
      role: "tool",
      toolCallId: `call_${i}`,
      content: `Page ${i}: ${"an email from a customer ".repeat(200)}`,
    });
  }
  messages.push({ id: "u2", role: "user", content: "Keep going." });
  const base = conversation();
  return conversation({
    messages: [...(base.messages as unknown[]).slice(0, 2), ...messages],
    tools: OFFERED,
    context,
    forwardedProps: {
      openbotModel: { model: "gpt-5.6-terra" },
      openbotModelRoute: { via: "openai", token: "run-token" },
      // A window the room clears at 100,000 tokens, whatever the catalogue says of the model.
      openbotContextWindow: 128_000,
    },
  });
}

/** The conversation the provider was sent, through the gateway, on the run's first step. */
async function sentThread(context: unknown[]): Promise<string> {
  const fake = await fakeProvider(always({ text: "Done." }));
  const gateway = await modelGateway(
    {
      openai: { base: fake.base, key: "sk-upstream" },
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
        const answered = await run(base, thread(context));
        assert.equal(answered.events.at(-1)?.type, "RUN_FINISHED");
      },
    );
    const sent = gateway.requests.find((request) => request.status === 200);
    assert.ok(sent, "the model was asked through the gateway");
    return JSON.stringify(sent.body.input ?? sent.body.messages);
  } finally {
    await gateway.close();
    await fake.close();
  }
}

const CLEARED = /cleared to make room/;

test("waiting tools marked deferred don't count: the thread goes to the provider whole", async () => {
  assert.doesNotMatch(await sentThread(CONTEXT), CLEARED);
});

test("the same tools sent unmarked do count, and the oldest results are cleared to fit", async () => {
  assert.match(await sentThread([]), CLEARED);
});
