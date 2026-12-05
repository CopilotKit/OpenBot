/**
 * Anthropic's prompt cache marks, as Claude receives them (prompt-cache.ts): the last tool, the
 * system prompt and the request's own top-level mark for the conversation, on every step; nothing on
 * any other provider; and a proxy that refuses the field asked again without it, for good.
 *
 * test/prompt-cache.live.test.ts measures the same requests on Anthropic's own API, where the second
 * step of a turn reads its whole prefix back from the cache.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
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
  } finally {
    await provider.close();
  }
});

// Last in this file: a refusal is remembered for the life of the process, by address.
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
