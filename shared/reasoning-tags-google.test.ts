/**
 * Gemma 4 on Google's OpenAI-compatible endpoint, through `reasoningTagsFetch`: a call with thinking
 * on (`reasoning_effort: "high"`) answers with its thinking as reasoning and its answer alone as
 * text; a call with no effort is sent `minimal` and answers clean, a full tool round trip included.
 *
 * Google's answers to these very calls were recorded from its API once
 * (fixtures/aimock/reasoning-tags-google.json) and are replayed by aimock: no test calls Google. To
 * record them again, outside CI (a fraction of a cent), and see whether Google changed how Gemma's
 * thinking arrives:
 *
 *   bun --env-file=.env scripts/record-model-fixtures.ts --provider google \
 *     --fixture shared/fixtures/aimock/reasoning-tags-google.json -- \
 *     bun test shared/reasoning-tags-google.test.ts
 *
 * reasoning-tags.test.ts holds the same rules on Google's streams kept byte for byte.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { type Recorded, recorded } from "./aimock-recorded";
import { reasoningTagsFetch } from "./reasoning-tags";

const WEATHER = {
  type: "function",
  function: {
    name: "get_weather",
    description: "Get the current weather for a city",
    parameters: {
      type: "object",
      properties: { city: { type: "string" } },
      required: ["city"],
    },
  },
};

type Read = {
  content: string;
  reasoning: string;
  calls: Record<string, unknown>[];
};

let google: Recorded;

beforeAll(async () => {
  google = await recorded(
    join(import.meta.dir, "fixtures", "aimock", "reasoning-tags-google.json"),
  );
});

afterAll(() => google.close());

/** What the last call carried to Google, as aimock received it; undefined while recording. */
function lastSent(): Record<string, unknown> | undefined {
  return google.mock?.getRequests().at(-1)?.body as
    | Record<string, unknown>
    | undefined;
}

async function ask(body: Record<string, unknown>): Promise<Read> {
  const response = await reasoningTagsFetch()(
    `${google.url}/v1/chat/completions`,
    {
      method: "POST",
      headers: {
        authorization: "Bearer sk-aimock-replay",
        "content-type": "application/json",
      },
      body: JSON.stringify({ stream: true, ...body }),
    },
  );
  expect(response.status).toBe(200);
  const out: Read = { content: "", reasoning: "", calls: [] };
  for (const line of (await response.text()).split("\n")) {
    const payload = line.startsWith("data:") ? line.slice(5).trim() : "";
    if (!payload || payload === "[DONE]") continue;
    const delta = JSON.parse(payload).choices?.[0]?.delta ?? {};
    out.content += delta.content ?? "";
    out.reasoning += delta.reasoning_content ?? "";
    out.calls.push(...(delta.tool_calls ?? []));
  }
  return out;
}

describe("Gemma 4 on Google's endpoint, as Google answered", () => {
  for (const model of ["gemma-4-31b-it", "gemma-4-26b-a4b-it"]) {
    test(`${model}: thinking on, its thinking is reasoning and its answer is text`, async () => {
      const got = await ask({
        model,
        reasoning_effort: "high",
        messages: [{ role: "user", content: "Reply with the single word OK." }],
      });
      const sent = lastSent();
      if (sent) expect(sent.reasoning_effort).toBe("high");
      expect(got.content).not.toContain("<thought");
      expect(got.content).toMatch(/\bOK\b/);
      expect(got.reasoning.length).toBeGreaterThan(0);
    }, 60_000);

    test(`${model}: no effort asked, minimal sent, a tool round trip answers clean`, async () => {
      const question = [
        {
          role: "user",
          content:
            "What's the weather in Paris? Use the tool, then tell me in one sentence.",
        },
      ];
      const first = await ask({ model, messages: question, tools: [WEATHER] });
      const sent = lastSent();
      if (sent) expect(sent.reasoning_effort).toBe("minimal");
      expect(first.content).not.toContain("<thought");
      const call = first.calls[0] as {
        id?: string;
        function: Record<string, unknown>;
        extra_content?: unknown;
      };
      expect(call?.function?.name).toBe("get_weather");
      const id = call.id ?? "call_1";
      const second = await ask({
        model,
        tools: [WEATHER],
        messages: [
          ...question,
          {
            role: "assistant",
            content: first.content || null,
            tool_calls: [
              {
                id,
                type: "function",
                function: call.function,
                ...(call.extra_content
                  ? { extra_content: call.extra_content }
                  : {}),
              },
            ],
          },
          {
            role: "tool",
            tool_call_id: id,
            content: JSON.stringify({ city: "Paris", forecast: "sunny, 21C" }),
          },
        ],
      });
      expect(second.content).not.toContain("<thought");
      expect(second.content).toMatch(/Paris/);
    }, 60_000);
  }
});
