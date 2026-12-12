/**
 * Anthropic's prompt cache, measured on Anthropic's real API: a two-step tool turn, sent the way
 * OpenBot's model gateway sends it (`openbotModelRoute` via `anthropic`, the body passed through
 * unchanged), must read the second step's prefix back from the cache.
 *
 * Runs only with OPENBOT_LIVE_ANTHROPIC_KEY set (it spends a few cents); skipped otherwise. The request-shape
 * test in prompt-cache.test.ts holds the same rule in CI without a key.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { conversation, run, WEATHER_TOOL, withEngine } from "./helpers.ts";

// A by-hand check only: CI never reaches a real provider, whatever its environment holds.
const KEY = process.env.CI
  ? undefined
  : process.env.OPENBOT_LIVE_ANTHROPIC_KEY?.trim();
const MODEL = "claude-sonnet-5-5";

type Usage = {
  input_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
};

/**
 * OpenBot's model gateway in miniature: `/anthropic/v1/messages` passed on to Anthropic byte for
 * byte, as the server forwards an API-key connection, with each answer's usage read
 * off its `message_start`.
 */
async function passthrough() {
  const usage: Usage[] = [];
  const server = createServer(
    async (request: IncomingMessage, response: ServerResponse) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const path = (request.url ?? "/").replace(/^\/anthropic/, "");
      const headers: Record<string, string> = {
        "content-type": "application/json",
        "anthropic-version": String(
          request.headers["anthropic-version"] ?? "2023-06-01",
        ),
        "x-api-key": String(request.headers["x-api-key"] ?? ""),
      };
      const authorization = request.headers.authorization;
      if (authorization) headers.authorization = String(authorization);
      if (!headers["x-api-key"]) delete headers["x-api-key"];
      const beta = request.headers["anthropic-beta"];
      if (beta) headers["anthropic-beta"] = String(beta);
      const upstream = await fetch(`https://api.anthropic.com${path}`, {
        method: request.method ?? "POST",
        headers,
        body: Buffer.concat(chunks),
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
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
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
function longTask(count: number, nonce: string) {
  const messages: Record<string, unknown>[] = [
    {
      id: "standing-role:test-bot",
      role: "system",
      content: `${longRole()}\nRun ${nonce}.`,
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
        .update(`${nonce}:${i}:${row}`)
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

test("a long Claude task past the clearing trigger reads its prefix back on every step", {
  skip: !KEY && "OPENBOT_LIVE_ANTHROPIC_KEY is not set",
}, async () => {
  const gateway = await passthrough();
  try {
    const env = { OPENBOT_MODEL_GATEWAY_URL: gateway.base };
    const forwardedProps = {
      openbotModel: { model: MODEL },
      openbotModelRoute: { via: "anthropic", token: KEY },
    };
    const nonce = `${Date.now()}-${Math.random()}`;
    const tools = [WEATHER_TOOL, ...EXTRA_TOOLS];
    /** Each run's first model call: a run may also answer a recall itself and ask again. */
    const firsts: number[] = [];
    await withEngine({ env }, async (base) => {
      // Three steps of one task, each a run with one more result, as the server carries it on:
      // about 110,000 tokens, past the trigger, so Anthropic clears old results on its side.
      for (const count of [75, 76, 77]) {
        firsts.push(gateway.usage.length);
        const result = await run(
          base,
          conversation({
            runId: `run-${count}`,
            messages: longTask(count, nonce),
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
    console.log("long task usage", JSON.stringify(gateway.usage));
    const total = (usage: Usage) =>
      (usage.input_tokens ?? 0) +
      (usage.cache_read_input_tokens ?? 0) +
      (usage.cache_creation_input_tokens ?? 0);
    for (const step of [1, 2]) {
      const before = gateway.usage[firsts[step - 1]!]!;
      const now = gateway.usage[firsts[step]!]!;
      // All the step before sent is read back; only the newest result is new.
      assert.ok(
        (now.cache_read_input_tokens ?? 0) >= total(before) - 50,
        `step ${step + 1} reads back what step ${step} sent: ${JSON.stringify({ before, now })}`,
      );
    }
  } finally {
    await gateway.close();
  }
});

test("a two-step tool turn reads its prefix back from Anthropic's cache on the second step", {
  skip: !KEY && "OPENBOT_LIVE_ANTHROPIC_KEY is not set",
}, async () => {
  const gateway = await passthrough();
  try {
    const env = { OPENBOT_MODEL_GATEWAY_URL: gateway.base };
    const forwardedProps = {
      openbotModel: { model: MODEL },
      openbotModelRoute: { via: "anthropic", token: KEY },
    };
    // A fresh thread each time, so no earlier run of this test warms the cache for it.
    const nonce = `${Date.now()}-${Math.random()}`;
    const messages = [
      {
        id: "standing-role:test-bot",
        role: "system",
        content: `${longRole()}\nRun ${nonce}.`,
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
    assert.equal(gateway.usage.length, 2);
    const [one, two] = gateway.usage as [Usage, Usage];
    console.log("step usage", JSON.stringify(gateway.usage));
    assert.ok(
      (one.cache_creation_input_tokens ?? 0) > 5_000,
      `the first step writes the prefix to the cache: ${JSON.stringify(one)}`,
    );
    assert.ok(
      (two.cache_read_input_tokens ?? 0) > 5_000,
      `the second step reads it back: ${JSON.stringify(two)}`,
    );
  } finally {
    await gateway.close();
  }
});
