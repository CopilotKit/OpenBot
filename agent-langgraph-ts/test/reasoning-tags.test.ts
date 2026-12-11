/**
 * Gemma 4 on Google's OpenAI-compatible endpoint starts its answer with `<thought>…</thought>` in
 * `delta.content`. The endpoint below answers with what Google really sent
 * (shared/fixtures/reasoning-tags, recorded 10 Dec 2026), and the run's reply is the answer alone:
 * a text step and a tool step whose call carries its thinking. See shared/reasoning-tags.ts.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import {
  conversation,
  type Event,
  run,
  WEATHER_TOOL,
  withEngine,
} from "./helpers.ts";

const FIXTURES = join(
  import.meta.dirname,
  "..",
  "..",
  "shared",
  "fixtures",
  "reasoning-tags",
);

/** Google's endpoint, answering each call with the next recorded stream. */
async function google(answers: string[]) {
  const asked: Record<string, unknown>[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      asked.push(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      const file = answers[Math.min(asked.length - 1, answers.length - 1)]!;
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(readFileSync(join(FIXTURES, file)));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    asked,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const said = (events: Event[], type: string) =>
  events
    .filter((event) => event.type === type)
    .map((event) => String(event.delta ?? ""))
    .join("");

for (const [label, answer, words] of [
  ["a reply", "gemma-4-31b-it.stream.sse", "OK"],
  [
    "a reply after a tool's result",
    "gemma-4-26b-a4b-it.tool-result.stream.sse",
    "The weather in Paris",
  ],
] as const) {
  test(`Gemma 4 on Google's endpoint, with a key: ${label} without its thinking`, async () => {
    const endpoint = await google([answer]);
    try {
      const env = {
        BOT_PROVIDER: "openai",
        OPENAI_API_KEY: "AIza-test",
        OPENAI_BASE_URL: `${endpoint.base}/v1beta/openai/`,
      };
      await withEngine({ env }, async (base) => {
        const result = await run(
          base,
          conversation({
            forwardedProps: { openbotModel: { model: "gemma-4-31b-it" } },
          }),
        );
        assert.equal(result.events.at(-1)?.type, "RUN_FINISHED");
        const text = said(result.events, "TEXT_MESSAGE_CONTENT");
        assert.ok(text.startsWith(words), text);
        assert.ok(!text.includes("<thought"), text);
        assert.ok(!text.includes("The user"), text);
      });
      assert.equal(endpoint.asked[0]?.reasoning_effort, "minimal");
    } finally {
      await endpoint.close();
    }
  });
}

test("Gemma 4 on Google's endpoint: a tool call whose step began with thinking", async () => {
  const endpoint = await google(["gemma-4-31b-it.tool-call.stream.sse"]);
  try {
    const env = {
      BOT_PROVIDER: "openai",
      OPENAI_API_KEY: "AIza-test",
      OPENAI_BASE_URL: `${endpoint.base}/v1beta/openai/`,
    };
    await withEngine({ env }, async (base) => {
      const result = await run(
        base,
        conversation({
          tools: [WEATHER_TOOL],
          forwardedProps: { openbotModel: { model: "gemma-4-31b-it" } },
        }),
      );
      const text = said(result.events, "TEXT_MESSAGE_CONTENT");
      assert.ok(!text.includes("<thought") && !text.includes("The user"), text);
      assert.ok(
        result.events.some((event) => event.type === "TOOL_CALL_START"),
        "the call still reaches the person's side",
      );
    });
  } finally {
    await endpoint.close();
  }
});

test("A caller's own reasoning effort for Gemma 4 is kept", async () => {
  const endpoint = await google(["gemma-4-31b-it.stream.sse"]);
  try {
    const env = {
      BOT_PROVIDER: "openai",
      OPENAI_API_KEY: "AIza-test",
      OPENAI_BASE_URL: `${endpoint.base}/v1beta/openai/`,
    };
    await withEngine({ env }, (base) =>
      run(
        base,
        conversation({
          forwardedProps: {
            openbotModel: { model: "gemma-4-31b-it", reasoningEffort: "high" },
          },
        }),
      ),
    );
    assert.equal(endpoint.asked[0]?.reasoning_effort, "high");
  } finally {
    await endpoint.close();
  }
});
