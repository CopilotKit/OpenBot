/**
 * Anthropic's prompt cache marks, as Claude receives them (prompt-cache.ts): the last tool, the
 * system prompt and the request's own top-level mark for the conversation, on every step; nothing on
 * any other provider; and a proxy that refuses the field asked again without it, for good.
 *
 * test/prompt-cache-anthropic.test.ts holds the same requests against Anthropic's own answers,
 * recorded from its API, where the second step of a turn read its whole prefix back from the cache.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { ChatAnthropic } from "@langchain/anthropic";
import { ChatOpenAI } from "@langchain/openai";
import { keysPromptCache, promptCacheKey } from "../src/prompt-cache-key.ts";
import { always, fakeProvider } from "./fake-provider.ts";
import { conversation, run, WEATHER_TOOL, withEngine } from "./helpers.ts";

const EPHEMERAL = { type: "ephemeral" };

type Block = { type?: string; text?: string; cache_control?: unknown };

/** Every cache mark in a request, by where it sits. */
function marks(body: Record<string, unknown>): string[] {
  const found: string[] = [];
  if (body.cache_control) found.push("top-level");
  for (const tool of (body.tools as {
    name: string;
    cache_control?: unknown;
  }[]) ?? [])
    if (tool.cache_control) found.push(`tool:${tool.name}`);
  if (Array.isArray(body.system))
    for (const block of body.system as Block[])
      if (block.cache_control) found.push("system");
  for (const message of (body.messages as { content: unknown }[]) ?? [])
    if (Array.isArray(message.content))
      for (const block of message.content as Block[])
        if (block.cache_control) found.push("message");
  return found;
}

const claude = (base: string) => ({
  BOT_PROVIDER: "anthropic",
  ANTHROPIC_API_KEY: "sk-ant-test",
  ANTHROPIC_BASE_URL: base,
});

test("Claude: the last tool, the system prompt and the conversation are marked for the cache", async () => {
  const provider = await fakeProvider(always({ text: "ok" }));
  try {
    await withEngine({ env: claude(provider.base) }, async (base) => {
      const result = await run(
        base,
        conversation({
          tools: [WEATHER_TOOL],
          forwardedProps: { openbotModel: { model: "claude-sonnet-5-5" } },
        }),
      );
      assert.equal(result.events.at(-1)!.type, "RUN_FINISHED");
    });
    const { body } = provider.requests[0]!;
    assert.deepEqual(marks(body), [
      "top-level",
      "tool:recall_earlier_results",
      "system",
    ]);
    assert.deepEqual(body.cache_control, EPHEMERAL);
    // The instructions are the same words, now a block that carries the mark.
    const system = body.system as Block[];
    assert.equal(system.length, 1);
    assert.ok(system[0]!.text!.includes("STANDING_ROLE_MARKER"));
    assert.deepEqual(system[0]!.cache_control, EPHEMERAL);
  } finally {
    await provider.close();
  }
});

test("Claude without tools: the system prompt and the conversation are marked", async () => {
  const provider = await fakeProvider(always({ text: "ok" }));
  try {
    await withEngine({ env: claude(provider.base) }, async (base) => {
      await run(
        base,
        conversation({
          forwardedProps: { openbotModel: { model: "claude-sonnet-5-5" } },
        }),
      );
    });
    assert.deepEqual(marks(provider.requests[0]!.body), [
      "top-level",
      "system",
    ]);
  } finally {
    await provider.close();
  }
});

test("OpenAI is sent no cache marks: it caches a prefix by itself", async () => {
  const provider = await fakeProvider(always({ text: "ok" }));
  try {
    const env = {
      BOT_PROVIDER: "openai",
      OPENAI_API_KEY: "sk-test",
      OPENAI_BASE_URL: `${provider.base}/v1`,
    };
    await withEngine({ env }, async (base) => {
      await run(
        base,
        conversation({
          tools: [WEATHER_TOOL],
          forwardedProps: { openbotModel: { model: "gpt-5.2" } },
        }),
      );
    });
    assert.ok(
      !JSON.stringify(provider.requests[0]!.body).includes("cache_control"),
    );
    // An address of its own: no key either.
    assert.ok(
      !JSON.stringify(provider.requests[0]!.body).includes("prompt_cache_key"),
    );
  } finally {
    await provider.close();
  }
});

/*
 * OpenAI's prompt cache key (prompt-cache-key.ts). FOUND ON OPENBOT CLOUD, 8 DEC 2026: no call of
 * this engine carried one, so a conversation's steps were not sent to the machine holding their
 * prefix. Through OpenBot's model gateway (the run's `openai` route), as Cloud runs every Bot.
 */
const routed = (gateway: string) => ({
  OPENBOT_MODEL_GATEWAY_URL: gateway,
  BOT_PROVIDER: "openai",
  OPENAI_API_KEY: "",
});

const keysOf = (provider: { requests: { body: Record<string, unknown> }[] }) =>
  provider.requests.map((request) => request.body.prompt_cache_key);

for (const [api, model] of [
  ["Responses", "gpt-5.6-terra"],
  ["Chat Completions", "gpt-4.1-mini"],
] as const)
  test(`OpenAI through the gateway (${api}): every run of a thread carries the thread's key, another thread its own`, async () => {
    const provider = await fakeProvider(always({ text: "ok" }));
    try {
      await withEngine({ env: routed(provider.base) }, async (base) => {
        for (const [runId, threadId] of [
          ["run-1", "thread-a"],
          ["run-2", "thread-a"],
          ["run-3", "thread-b"],
        ]) {
          const result = await run(
            base,
            conversation({
              runId,
              threadId,
              tools: [WEATHER_TOOL],
              forwardedProps: {
                openbotModel: { model },
                openbotModelRoute: { via: "openai", token: `token-${runId}` },
              },
            }),
          );
          assert.equal(result.events.at(-1)!.type, "RUN_FINISHED");
        }
      });
      assert.ok(
        provider.requests.every((request) =>
          request.path.endsWith(
            api === "Responses" ? "/v1/responses" : "/v1/chat/completions",
          ),
        ),
      );
      const keys = keysOf(provider);
      assert.equal(keys.length, 3);
      assert.equal(typeof keys[0], "string");
      assert.equal(keys[0], keys[1]);
      assert.notEqual(keys[0], keys[2]);
      // A hash of the thread, never its id, inside the 64 characters a key may be.
      assert.ok(!String(keys[0]).includes("thread-a"));
      assert.ok(String(keys[0]).length <= 64);
    } finally {
      await provider.close();
    }
  });

test("which runs carry the key: OpenAI's own API and the gateway's openai route", () => {
  const openai = new ChatOpenAI({ model: "gpt-5.6", apiKey: "sk-test" });
  const claude = new ChatAnthropic({
    model: "claude-sonnet-5-5",
    apiKey: "sk-ant-test",
  });
  const route = { via: "openai", token: "t" } as const;
  assert.equal(keysPromptCache(openai, undefined, {}), true);
  assert.equal(
    keysPromptCache(openai, undefined, {
      OPENAI_BASE_URL: "https://api.openai.com/v1",
    }),
    true,
  );
  assert.equal(keysPromptCache(openai, route, {}), true);
  // Gemini's OpenAI endpoint, a local model server, an unreadable address, Claude.
  for (const base of [
    "https://generativelanguage.googleapis.com/v1beta/openai",
    "http://localhost:11434/v1",
    "not a url",
  ])
    assert.equal(
      keysPromptCache(openai, undefined, { OPENAI_BASE_URL: base }),
      false,
      base,
    );
  assert.equal(keysPromptCache(claude, undefined, {}), false);
  // The same key for a thread every time, and the same as OpenBot's built-in Bots send.
  assert.equal(promptCacheKey("thread-a"), promptCacheKey("thread-a"));
  assert.match(promptCacheKey("thread-a"), /^openbot-[0-9a-f]{32}$/);
});

test("another OpenAI-compatible address is sent no key", async () => {
  const provider = await fakeProvider(always({ text: "ok" }));
  try {
    const env = {
      BOT_PROVIDER: "openai",
      OPENAI_API_KEY: "sk-test",
      OPENAI_BASE_URL: `${provider.base}/v1`,
    };
    await withEngine({ env }, async (base) => {
      await run(
        base,
        conversation({
          forwardedProps: { openbotModel: { model: "gpt-5.2" } },
        }),
      );
    });
    assert.equal(provider.requests.length, 1);
    assert.ok(
      !JSON.stringify(provider.requests[0]!.body).includes("prompt_cache_key"),
    );
  } finally {
    await provider.close();
  }
});

test("a gateway that refuses prompt_cache_key has the step asked again without it", async () => {
  const provider = await fakeProvider((request) =>
    request.body.prompt_cache_key
      ? {
          status: 400,
          body: {
            error: {
              message:
                "Unrecognized request argument supplied: prompt_cache_key",
              type: "invalid_request_error",
            },
          },
        }
      : { text: "ok" },
  );
  try {
    await withEngine({ env: routed(provider.base) }, async (base) => {
      const result = await run(
        base,
        conversation({
          forwardedProps: {
            openbotModel: { model: "gpt-4.1-mini" },
            openbotModelRoute: { via: "openai", token: "token-refused" },
          },
        }),
      );
      assert.equal(result.events.at(-1)!.type, "RUN_FINISHED");
    });
    assert.deepEqual(
      keysOf(provider).map((key) => typeof key),
      ["string", "undefined"],
    );
  } finally {
    await provider.close();
  }
});

/*
 * FOUND IN CODE, 11 DEC 2026: a refusal was remembered for the address, and every Claude run through
 * OpenBot's model gateway calls the same one (`${gateway}/anthropic`), so one connection's proxy
 * refusing a mark switched caching off for every Bot and organization on this engine. Remembered for
 * the connection (address and credential), another connection's runs keep their marks.
 */
test("a refusal of cache_control on one connection through the gateway leaves another connection's runs marked", async () => {
  const provider = await fakeProvider((request) =>
    // The run's pass, as the engine presents it to the gateway.
    request.headers.authorization === "Bearer token-refusing" &&
    JSON.stringify(request.body).includes("cache_control")
      ? {
          status: 400,
          body: {
            type: "error",
            error: {
              type: "invalid_request_error",
              message: "cache_control: Extra inputs are not permitted",
            },
          },
        }
      : { text: "ok" },
  );
  try {
    await withEngine({ env: routed(provider.base) }, async (base) => {
      for (const [runId, token] of [
        ["run-a", "token-refusing"],
        ["run-b", "token-taking"],
      ] as const) {
        const result = await run(
          base,
          conversation({
            runId,
            tools: [WEATHER_TOOL],
            forwardedProps: {
              openbotModel: { model: "claude-sonnet-5-5" },
              openbotModelRoute: { via: "anthropic", token },
            },
          }),
        );
        assert.equal(result.events.at(-1)!.type, "RUN_FINISHED");
      }
    });
    // The refusing connection: marked, refused, asked again unmarked. The other: still marked.
    assert.deepEqual(
      provider.requests.map((request) => marks(request.body).length > 0),
      [true, false, true],
    );
  } finally {
    await provider.close();
  }
});

// Last in this file: a refusal is remembered for the life of the process, by connection.
test("a proxy that refuses cache_control is asked again without it, and never sent it again", async () => {
  const provider = await fakeProvider((request) =>
    JSON.stringify(request.body).includes("cache_control")
      ? {
          status: 400,
          body: {
            type: "error",
            error: {
              type: "invalid_request_error",
              message: "cache_control: Extra inputs are not permitted",
            },
          },
        }
      : { text: "ok" },
  );
  try {
    await withEngine({ env: claude(provider.base) }, async (base) => {
      for (const runId of ["run-1", "run-2"]) {
        const result = await run(
          base,
          conversation({
            runId,
            tools: [WEATHER_TOOL],
            forwardedProps: { openbotModel: { model: "claude-sonnet-5-5" } },
          }),
        );
        assert.equal(result.events.at(-1)!.type, "RUN_FINISHED");
      }
    });
    // Refused once, asked again unmarked, and the second run was never marked.
    assert.deepEqual(
      provider.requests.map((request) => marks(request.body).length > 0),
      [true, false, false],
    );
  } finally {
    await provider.close();
  }
});
