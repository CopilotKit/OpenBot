/**
 * A run says what its model calls used on its own RUN_FINISHED, as AG-UI 1.0 defines `usage`: one
 * entry per provider and model, inputs counting the cache, the cache read and write as parts of it
 * (https://docs.ag-ui.com/spec/draft/events/lifecycle). Any AG-UI client reads it; nothing here is
 * OpenBot's alone.
 *
 * The provider on loopback answers with answers recorded from Anthropic's and OpenAI's own APIs on
 * 7 December 2026 (test/fixtures/provider-usage): Anthropic writing a 7,201-token prompt cache, and
 * OpenAI's Chat Completions reading 6,656 tokens from its cache, each answer's usage block as sent.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { conversation, run, withEngine } from "./helpers.ts";

const FIXTURES = new URL("./fixtures/provider-usage/", import.meta.url);

/** A provider that answers every call with one recorded answer, byte for byte. */
async function recorded(
  file: string,
  edit: (text: string) => string = (text) => text,
): Promise<{ base: string; close: () => Promise<void> }> {
  const body = edit(readFileSync(new URL(file, FIXTURES), "utf8"));
  const server: Server = createServer(async (request, response) => {
    for await (const _ of request) {
      // Read the request to its end.
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test("Claude: RUN_FINISHED carries the call's usage, the cache write inside the input", async () => {
  const provider = await recorded("anthropic-messages-stream-cache-write.sse");
  try {
    await withEngine(
      {
        env: {
          BOT_PROVIDER: "anthropic",
          ANTHROPIC_API_KEY: "sk-ant-test",
          ANTHROPIC_BASE_URL: provider.base,
        },
      },
      async (base) => {
        const result = await run(
          base,
          conversation({
            forwardedProps: { openbotModel: { model: "claude-sonnet-4-6" } },
          }),
        );
        const finished = result.events.at(-1)!;
        assert.equal(finished.type, "RUN_FINISHED");
        assert.deepEqual(finished.usage, [
          {
            provider: "anthropic",
            model: "claude-sonnet-4-6",
            // Anthropic's 13 uncached + 7,201 written to the cache + 0 read from it.
            inputTokens: 7214,
            outputTokens: 4,
            totalTokens: 7218,
            cachedInputTokens: 0,
            cacheWriteInputTokens: 7201,
          },
        ]);
      },
    );
  } finally {
    await provider.close();
  }
});

test("OpenAI Chat Completions: the cached part as a part of the input", async () => {
  const provider = await recorded("openai-chat-stream.sse");
  try {
    await withEngine(
      {
        env: {
          BOT_PROVIDER: "openai",
          OPENAI_API_KEY: "sk-test",
          OPENAI_BASE_URL: `${provider.base}/v1`,
          COPILOTKIT_OPENAI_API: "chat",
        },
      },
      async (base) => {
        const result = await run(
          base,
          conversation({
            forwardedProps: { openbotModel: { model: "gpt-4.1-mini" } },
          }),
        );
        const finished = result.events.at(-1)!;
        assert.equal(finished.type, "RUN_FINISHED");
        const [entry, ...rest] = finished.usage as Record<string, unknown>[];
        assert.equal(rest.length, 0);
        assert.equal(entry!.provider, "openai");
        assert.equal(entry!.model, "gpt-5.4-mini-2026-03-17");
        assert.equal(entry!.inputTokens, 6817);
        assert.equal(entry!.cachedInputTokens, 6656);
        assert.equal(entry!.outputTokens, 4);
        assert.equal(entry!.totalTokens, 6821);
      },
    );
  } finally {
    await provider.close();
  }
});

test("a provider that said nothing of its usage: no usage on RUN_FINISHED, never zeros", async () => {
  // The same recorded answer without its last chunk, as Chat Completions answers a stream that
  // didn't ask for usage.
  const provider = await recorded("openai-chat-stream.sse", (text) =>
    text
      .split("\n\n")
      .filter((frame) => !frame.includes('"usage":{'))
      .join("\n\n"),
  );
  try {
    await withEngine(
      {
        env: {
          BOT_PROVIDER: "openai",
          OPENAI_API_KEY: "sk-test",
          OPENAI_BASE_URL: `${provider.base}/v1`,
          COPILOTKIT_OPENAI_API: "chat",
        },
      },
      async (base) => {
        const result = await run(
          base,
          conversation({
            forwardedProps: { openbotModel: { model: "gpt-4.1-mini" } },
          }),
        );
        const finished = result.events.at(-1)!;
        assert.equal(finished.type, "RUN_FINISHED");
        assert.equal("usage" in finished, false);
      },
    );
  } finally {
    await provider.close();
  }
});
