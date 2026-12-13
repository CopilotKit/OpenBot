/**
 * A STEP STREAMS WHAT IT ADDED, NOT THE WHOLE THREAD. Found in the waste audit after 1.2.7: every run
 * ended with a MESSAGES_SNAPSHOT of the whole conversation, and every step of a long task is a run,
 * so a turn of N steps streamed about N²/2 messages back to the server. The events already carry
 * every message a step adds; the caller, applying them with @ag-ui/client as OpenBot's server and
 * the browser do, holds the same thread the snapshot used to give it.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeProvider } from "./fake-provider.ts";
import {
  conversation,
  pendingOf,
  run,
  threadAfter,
  types,
  WEATHER_TOOL,
  withEngine,
} from "./helpers.ts";

const STEPS = 150;
const RESULT = (i: number) =>
  JSON.stringify({
    page: i,
    rows: Array.from({ length: 40 }, (_, row) => ({
      id: `row-${i}-${row}`,
      city: "Paris",
      reading: (i * 31 + row) % 40,
    })),
  });

/** A long task's thread as the server sends a late step: 150 tool steps behind the latest. */
function lateStep() {
  const base = conversation();
  const messages: Record<string, unknown>[] = [
    ...(base.messages as Record<string, unknown>[]),
  ];
  for (let i = 0; i < STEPS; i += 1)
    messages.push(
      {
        id: `step-a${i}`,
        role: "assistant",
        content: i % 10 === 0 ? `Checked ${i} pages so far.` : "",
        toolCalls: [
          {
            id: `call_${i}`,
            type: "function",
            function: {
              name: "get_weather",
              arguments: JSON.stringify({ city: `Paris ${i}` }),
            },
          },
        ],
      },
      {
        id: `step-t${i}`,
        role: "tool",
        toolCallId: `call_${i}`,
        content: RESULT(i),
      },
    );
  return conversation({
    messages,
    tools: [WEATHER_TOOL],
    forwardedProps: { openbotModel: { model: "gpt-5.2" } },
  });
}

test("A late step of a long task streams only its own messages, and the caller's thread is whole", async () => {
  const provider = await fakeProvider(() => ({
    text: "One more page.",
    calls: [{ id: "call_next", name: "get_weather", args: { city: "Lyon" } }],
  }));
  try {
    const input = lateStep();
    const sent = JSON.stringify(input.messages).length;
    const result = await withEngine(
      {
        env: {
          BOT_PROVIDER: "openai",
          OPENAI_API_KEY: "sk-test",
          OPENAI_BASE_URL: `${provider.base}/v1`,
        },
      },
      (base) => run(base, input),
    );
    assert.equal(result.events.at(-1)!.type, "RUN_FINISHED");
    assert.deepEqual(
      pendingOf(result.events),
      ["call_next"],
      JSON.stringify(types(result.events)),
    );
    assert.ok(!types(result.events).includes("MESSAGES_SNAPSHOT"));
    // What came back is the step, a few hundred bytes, not the thread of several hundred thousand.
    const streamed = JSON.stringify(result.events).length;
    assert.ok(sent > 300_000, `the thread is ${sent} characters`);
    assert.ok(streamed < 5_000, `the step streamed ${streamed} characters`);

    // The caller's thread: everything it sent, unchanged, then the step's message, its words and
    // its call.
    const thread = (await threadAfter(input, result.events)) as {
      id: string;
      role: string;
      content?: string;
      toolCalls?: {
        id: string;
        function: { name: string; arguments: string };
      }[];
    }[];
    const asked = input.messages as { id: string }[];
    assert.equal(thread.length, asked.length + 1);
    assert.deepEqual(thread.slice(0, asked.length), asked);
    const step = thread.at(-1)!;
    assert.equal(step.role, "assistant");
    assert.equal(step.content, "One more page.");
    assert.deepEqual(
      step.toolCalls?.map((call) => [
        call.id,
        call.function.name,
        JSON.parse(call.function.arguments),
      ]),
      [["call_next", "get_weather", { city: "Lyon" }]],
    );
  } finally {
    await provider.close();
  }
});
