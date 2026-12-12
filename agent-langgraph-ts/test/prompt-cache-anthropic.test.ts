/**
 * Anthropic's prompt cache, for a turn sent the way OpenBot's model gateway sends it
 * (`openbotModelRoute` via `anthropic`, the body passed through unchanged).
 *
 * Anthropic reads a prompt back from its cache only up to where the request before it was the same,
 * byte for byte (https://platform.claude.com/docs/en/build-with-claude/prompt-caching). So each step
 * here must send what the step before sent, unchanged, with only the new turn after it: the same
 * tools, the same system prompt, every earlier message as it was, and the cache marks.
 *
 * Anthropic's answers to these very turns were recorded from its API once
 * (test/fixtures/aimock/prompt-cache-anthropic.json) and are replayed by aimock: no test calls
 * Anthropic. The recording is the proof that a turn laid out this way is read back from the cache
 * (its usage says so, and is checked here); the requests are this engine's, sent now. To record it
 * again, outside CI (a dollar or so: the long task is three calls of about 110,000 tokens):
 *
 *   bun --env-file=.env scripts/record-model-fixtures.ts --provider anthropic --cwd agent-langgraph-ts \
 *     --fixture agent-langgraph-ts/test/fixtures/aimock/prompt-cache-anthropic.json -- \
 *     node --import ./src/json-modules.ts --test test/prompt-cache-anthropic.test.ts
 *
 * prompt-cache.test.ts holds where the marks go, for every route.
 */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { recorded, type Upstream } from "./aimock.ts";
import { conversation, run, WEATHER_TOOL, withEngine } from "./helpers.ts";

const MODEL = "claude-sonnet-5-5";
/** A fresh thread while recording, so no earlier run warms the cache; a fixed one on replay. */
const NONCE = process.env.OPENBOT_AIMOCK_RECORDING ? randomUUID() : "replay";

type Usage = {
  input_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
};

type Sent = {
  tools?: unknown[];
  system?: unknown;
  messages: unknown[];
  cache_control?: unknown;
};

/**
 * OpenBot's model gateway in miniature: `/anthropic/v1/messages` passed on to the provider byte
 * for byte, as the server forwards an API-key connection. Here the provider is aimock with
 * Anthropic's recorded answers. Each request is kept, and each answer's usage read off its
 * `message_start`.
 */
async function passthrough(provider: Upstream) {
  const usage: Usage[] = [];
  const sent: Sent[] = [];
  const server = createServer(
    async (request: IncomingMessage, response: ServerResponse) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const body = Buffer.concat(chunks);
      sent.push(JSON.parse(body.toString("utf8")) as Sent);
      const path = (request.url ?? "/").replace(/^\/anthropic/, "");
      const headers: Record<string, string> = {
        "content-type": "application/json",
        "anthropic-version": String(
          request.headers["anthropic-version"] ?? "2023-06-01",
        ),
        "x-api-key": "sk-aimock-replay",
      };
      const beta = request.headers["anthropic-beta"];
      if (beta) headers["anthropic-beta"] = String(beta);
      const upstream = await fetch(`${provider.url}${path}`, {
        method: request.method ?? "POST",
        headers,
        body,
      });
      const text = await upstream.text();
      for (const line of text.split("\n")) {
        if (!line.startsWith("data:")) continue;
        const event = JSON.parse(line.slice(5).trim()) as {
          type?: string;
          message?: { usage?: Usage };
        };
        if (event.type === "message_start" && event.message?.usage)
          usage.push(event.message.usage);
      }
      response.writeHead(upstream.status, {
        "content-type":
          upstream.headers.get("content-type") ?? "application/json",
      });
      response.end(text);
    },
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    usage,
    sent,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/**
 * `next` sends all of `before` unchanged, with only new messages after it: the prefix Anthropic
 * reads back from its cache, and the marks that tell it where that prefix ends.
 */
function extends_(before: Sent, next: Sent, label: string) {
  assert.deepEqual(next.tools, before.tools, `${label}: the same tools`);
  assert.deepEqual(next.system, before.system, `${label}: the same system`);
  assert.deepEqual(
    next.messages.slice(0, before.messages.length),
    before.messages,
    `${label}: every earlier message as it was`,
  );
  assert.ok(
    next.messages.length > before.messages.length,
    `${label}: and the new turn after them`,
  );
  assert.deepEqual(next.cache_control, before.cache_control);
  assert.ok(next.cache_control, `${label}: the conversation is marked`);
}

/** A built-in Bot's instructions are about ten thousand tokens; these are as long. */
function longRole(): string {
  const rules: string[] = [
    "You are Test Bot. Use get_weather for any question about the weather, then answer in one sentence.",
  ];
  for (let index = 1; index <= 300; index += 1)
    rules.push(
      `Rule ${index}: when a person asks about topic number ${index}, answer plainly, cite the tool you used, keep the reply short, and never invent a figure the tools did not give you.`,
    );
  return rules.join("\n");
}

const EXTRA_TOOLS = Array.from({ length: 12 }, (_, index) => ({
  name: `lookup_record_${index}`,
  description: `Look up one record in register ${index} by its id, and return its fields as JSON.`,
  parameters: {
    type: "object",
    properties: {
      id: { type: "string", description: "The record's id." },
      fields: {
        type: "array",
        items: { type: "string" },
        description: "Which fields to return; all when left out.",
      },
    },
    required: ["id"],
  },
}));

/** A long task's thread: `count` lookups, each answered with about 2,000 tokens of text. */
function longTask(count: number) {
  const messages: Record<string, unknown>[] = [
    {
      id: "standing-role:test-bot",
      role: "system",
      content: `${longRole()}\nRun ${NONCE}.`,
    },
    { id: "u1", role: "user", content: "Read every record in register 1." },
  ];
  for (let i = 0; i < count; i += 1) {
    messages.push({
      id: `a${i}`,
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: `call_${i}`,
          type: "function",
          function: {
            name: "lookup_record_1",
            arguments: JSON.stringify({ id: `r${i}` }),
          },
        },
      ],
    });
    // Ids and digests, which tokenise as densely as real tool output does.
    const rows = Array.from({ length: 60 }, (_, row) => {
      const digest = createHash("sha256")
        .update(`${NONCE}:${i}:${row}`)
        .digest("hex");
      return `{"record":"r${i}","row":${row},"etag":"${digest}","owner":"${digest.slice(0, 12)}"}`;
    }).join("\n");
    messages.push({
      id: `t${i}`,
      role: "tool",
      toolCallId: `call_${i}`,
      content: rows,
    });
  }
  return messages;
}

const total = (usage: Usage) =>
  (usage.input_tokens ?? 0) +
  (usage.cache_read_input_tokens ?? 0) +
  (usage.cache_creation_input_tokens ?? 0);

test("a long Claude task past the clearing trigger sends each step's prefix unchanged, and Anthropic read it back", async () => {
  const anthropic = await recorded("prompt-cache-anthropic");
  const gateway = await passthrough(anthropic);
  try {
    const env = { OPENBOT_MODEL_GATEWAY_URL: gateway.base };
    const forwardedProps = {
      openbotModel: { model: MODEL },
      openbotModelRoute: { via: "anthropic", token: "sk-aimock-replay" },
    };
    const tools = [WEATHER_TOOL, ...EXTRA_TOOLS];
    /** Each run's first model call: a run may also answer a recall itself and ask again. */
    const firsts: number[] = [];
    await withEngine({ env }, async (base) => {
      // Three steps of one task, each a run with one more result, as the server carries it on:
      // about 110,000 tokens, past the trigger, so Anthropic clears old results on its side.
      for (const count of [75, 76, 77]) {
        firsts.push(gateway.sent.length);
        const result = await run(
          base,
          conversation({
            runId: `run-${count}`,
            messages: longTask(count),
            tools,
            forwardedProps,
          }),
        );
        assert.ok(
          result.events.some((event) => event.type === "RUN_FINISHED"),
          JSON.stringify(
            result.events.filter((event) => event.type === "RUN_ERROR"),
          ),
        );
      }
    });
    for (const step of [1, 2]) {
      const before = firsts[step - 1]!;
      const now = firsts[step]!;
      extends_(gateway.sent[before]!, gateway.sent[now]!, `step ${step + 1}`);
      // What Anthropic said when this exact layout reached it: all the step before sent was read
      // back; only the newest result was new.
      assert.ok(
        (gateway.usage[now]!.cache_read_input_tokens ?? 0) >=
          total(gateway.usage[before]!) - 50,
        `step ${step + 1} read back what step ${step} sent: ${JSON.stringify(gateway.usage)}`,
      );
    }
  } finally {
    await gateway.close();
    await anthropic.close();
  }
});

test("a two-step tool turn sends the first step's prefix unchanged, and Anthropic read it back from its cache", async () => {
  const anthropic = await recorded("prompt-cache-anthropic");
  const gateway = await passthrough(anthropic);
  try {
    const env = { OPENBOT_MODEL_GATEWAY_URL: gateway.base };
    const forwardedProps = {
      openbotModel: { model: MODEL },
      openbotModelRoute: { via: "anthropic", token: "sk-aimock-replay" },
    };
    const messages = [
      {
        id: "standing-role:test-bot",
        role: "system",
        // Its own instructions, so the long task above never warms the cache for it.
        content: `${longRole()}\nRun ${NONCE}, a two-step turn.`,
      },
      {
        id: "u1",
        role: "user",
        content: "What is the weather in Paris right now?",
      },
    ];
    const tools = [WEATHER_TOOL, ...EXTRA_TOOLS];
    await withEngine({ env }, async (base) => {
      const first = await run(
        base,
        conversation({ messages, tools, forwardedProps }),
      );
      const start = first.events.find(
        (event) => event.type === "TOOL_CALL_START",
      );
      assert.ok(
        start,
        `the first step calls get_weather: ${JSON.stringify(first.events.filter((event) => event.type === "RUN_ERROR"))}`,
      );
      const callId = String(start.toolCallId);
      const second = await run(
        base,
        conversation({
          runId: "run-2",
          messages: [
            ...messages,
            {
              id: "a1",
              role: "assistant",
              content: "",
              toolCalls: [
                {
                  id: callId,
                  type: "function",
                  function: {
                    name: "get_weather",
                    arguments: JSON.stringify({ city: "Paris" }),
                  },
                },
              ],
            },
            {
              id: "t1",
              role: "tool",
              toolCallId: callId,
              content: "Paris: 14 C, light rain.",
            },
          ],
          tools,
          forwardedProps,
        }),
      );
      assert.ok(
        second.events.some((event) => event.type === "RUN_FINISHED"),
        "the second step finishes",
      );
    });
    assert.equal(gateway.sent.length, 2);
    extends_(gateway.sent[0]!, gateway.sent[1]!, "the second step");
    const [one, two] = gateway.usage as [Usage, Usage];
    assert.ok(
      (one.cache_creation_input_tokens ?? 0) > 5_000,
      `the first step wrote the prefix to the cache: ${JSON.stringify(one)}`,
    );
    assert.ok(
      (two.cache_read_input_tokens ?? 0) > 5_000,
      `the second step read it back: ${JSON.stringify(two)}`,
    );
  } finally {
    await gateway.close();
    await anthropic.close();
  }
});
