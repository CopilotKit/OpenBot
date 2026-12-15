/**
 * THE MODEL'S REASONING GOES BACK WITH EACH STEP, on every later step of the turn and on the next
 * turn. Every step is a run of its own: the caller runs the step's calls and sends the whole thread
 * back. Driven here exactly so: each run's events applied by @ag-ui/client itself (`threadAfter`),
 * the calls' results added, and the next run sent that thread. What is asserted is what the
 * provider receives, on fakes that refuse what the real APIs refuse (a thinking block whose
 * signature they never issued; a stateless reasoning item with no encrypted content).
 *
 * Before: each later step was sent the earlier ones' words and calls alone, so it planned again from
 * nothing (2.6x slower on GPT-6.1 Sol and 2.2x on Claude Opus 5.5, measured live on 11 Dec 2026).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Message } from "@ag-ui/client";
import { fakeProvider, type Responder, type Turn } from "./fake-provider.ts";
import {
  conversation,
  type Event,
  pendingOf,
  run,
  threadAfter,
  WEATHER_TOOL,
  withEngine,
} from "./helpers.ts";

type Run = { input: Record<string, unknown>; events: Event[] };

/**
 * One turn from `input`, carried as the server carries it: run, apply the events, answer the calls
 * left, run again, until a run leaves none.
 */
async function turn(
  base: string,
  input: Record<string, unknown>,
): Promise<{ thread: Message[]; runs: Run[] }> {
  const runs: Run[] = [];
  let current = input;
  for (let step = 0; step < 10; step += 1) {
    const result = await run(base, current);
    runs.push({ input: current, events: result.events });
    assert.equal(
      result.events.find((event) => event.type === "RUN_ERROR")?.message,
      undefined,
      "the run ended without an error",
    );
    const thread = await threadAfter(current, result.events);
    const pending = pendingOf(result.events) ?? [];
    if (pending.length === 0) return { thread, runs };
    current = {
      ...current,
      runId: `${String(input.runId)}-${step + 1}`,
      messages: [
        ...thread,
        ...pending.map((id) => ({
          id: `result-${id}`,
          role: "tool",
          toolCallId: id,
          content: '{"temp_c":11,"conditions":"light rain"}',
        })),
      ],
    };
  }
  throw new Error("the turn never ended");
}

/** A three-step tool turn, then a second turn, on one provider. */
async function twoTurns(
  env: Record<string, string>,
  model: string,
  steps: Turn[],
) {
  const respond: Responder = (_, index) =>
    steps[index] ?? { status: 500, body: { error: "no more steps" } };
  const provider = await fakeProvider(respond);
  try {
    let first: Message[] = [];
    let second: Message[] = [];
    // Through OpenBot's model gateway, as every Bot on a connection is run: the provider's own route.
    await withEngine(
      { env: { ...env, OPENBOT_MODEL_GATEWAY_URL: provider.base } },
      async (base) => {
        const props = {
          openbotModel: { model, reasoningEffort: "high" },
          openbotModelRoute: {
            via: env.BOT_PROVIDER === "anthropic" ? "anthropic" : "openai",
            token: "token-run",
          },
        };
        const opening = await turn(
          base,
          conversation({ tools: [WEATHER_TOOL], forwardedProps: props }),
        );
        first = opening.thread;
        const next = await turn(base, {
          ...conversation({ tools: [WEATHER_TOOL], forwardedProps: props }),
          runId: "run-2",
          messages: [
            ...first,
            { id: "u3", role: "user", content: "And tomorrow?" },
          ],
        });
        second = next.thread;
      },
    );
    return { requests: provider.requests, first, second };
  } finally {
    await provider.close();
  }
}

const call = (id: string) => ({
  id,
  name: "get_weather",
  args: { city: "Lima" },
});

test("Claude: every step's signed thinking goes back, unchanged and in order, on later steps and the next turn", async () => {
  const { requests, first } = await twoTurns(
    { BOT_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "sk-ant-test" },
    "claude-opus-5-5",
    [
      { thinking: [{ thinking: "", signature: "sig-1" }], calls: [call("c1")] },
      { thinking: [{ thinking: "", signature: "sig-2" }], calls: [call("c2")] },
      { thinking: [{ thinking: "", signature: "sig-3" }], text: "Rain." },
      { thinking: [{ thinking: "", signature: "sig-4" }], text: "Dry." },
    ],
  );
  assert.equal(requests.length, 4);
  assert.equal(
    requests.filter((request) => request.refused).length,
    0,
    "no request was refused",
  );

  /** The signatures each request sends back, in the order it sends them. */
  const sentBack = (index: number) =>
    (
      (requests[index]?.body.messages ?? []) as {
        role: string;
        content: unknown;
      }[]
    )
      .filter((message) => message.role === "assistant")
      .flatMap((message) =>
        Array.isArray(message.content)
          ? (message.content as { type: string; signature?: string }[])
          : [],
      )
      .filter((block) => block.type === "thinking")
      .map((block) => block.signature);
  assert.deepEqual(sentBack(0), []);
  assert.deepEqual(sentBack(1), ["sig-1"]);
  assert.deepEqual(sentBack(2), ["sig-1", "sig-2"]);
  assert.deepEqual(sentBack(3), ["sig-1", "sig-2", "sig-3"]);

  // Thinking first in its message, then the step's call, as Claude answered it.
  const step = (
    (requests[1]?.body.messages ?? []) as { role: string; content: unknown }[]
  ).findLast((message) => message.role === "assistant");
  assert.deepEqual(
    ((step?.content ?? []) as { type: string }[]).map((block) => block.type),
    ["thinking", "tool_use"],
  );

  // The thread holds it the AG-UI way: on the step's message, as an encrypted value.
  const carried = first.filter(
    (message) =>
      message.role === "assistant" &&
      typeof (message as { encryptedValue?: unknown }).encryptedValue ===
        "string",
  );
  assert.equal(carried.length, 3);

  // Append-only, as Anthropic recommends: no request needs the binding control (thinking-binding.ts).
  for (const request of requests) {
    assert.doesNotMatch(
      String(request.headers["anthropic-beta"] ?? ""),
      /thinking-binding-controls-2026-08-01/,
    );
    assert.equal(
      (request.body.thinking as { block_binding?: unknown }).block_binding,
      undefined,
    );
  }
});

test("Claude: a block refused as bound to a different conversation recovers with the control, on that step and the conversation's later ones", async () => {
  const bound = {
    status: 400,
    body: {
      type: "error",
      error: {
        type: "invalid_request_error",
        message:
          "messages.3.content.0: The block is bound to a different conversation.",
      },
    },
  };
  const { requests } = await twoTurns(
    { BOT_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "sk-ant-test" },
    "claude-opus-5-5",
    [
      { thinking: [{ thinking: "", signature: "sig-1" }], calls: [call("c1")] },
      bound,
      { thinking: [{ thinking: "", signature: "sig-2" }], text: "Rain." },
      { thinking: [{ thinking: "", signature: "sig-3" }], text: "Dry." },
    ],
  );
  const binds = (index: number) =>
    (requests[index]?.body.thinking as { block_binding?: unknown })
      ?.block_binding !== undefined &&
    /thinking-binding-controls-2026-08-01/.test(
      String(requests[index]?.headers["anthropic-beta"] ?? ""),
    );
  assert.deepEqual(
    requests.map((_, index) => binds(index)),
    [false, false, true, true],
    "none until refused; then the step asked again, and the next turn, with it",
  );
});

test("OpenAI Responses: stateless, and every step's encrypted reasoning goes back before its calls, on later steps and the next turn", async () => {
  const { requests } = await twoTurns(
    { BOT_PROVIDER: "openai", OPENAI_API_KEY: "sk-test" },
    "gpt-6.1-sol",
    [
      { reasoning: [{ id: "rs_1", encrypted: "enc-1" }], calls: [call("c1")] },
      { reasoning: [{ id: "rs_2", encrypted: "enc-2" }], calls: [call("c2")] },
      { reasoning: [{ id: "rs_3", encrypted: "enc-3" }], text: "Rain." },
      { reasoning: [{ id: "rs_4", encrypted: "enc-4" }], text: "Dry." },
    ],
  );
  assert.equal(requests.length, 4);
  for (const request of requests) {
    assert.equal(request.path, "/v1/responses");
    assert.equal(request.body.store, false, "nothing kept at the provider");
    assert.ok(
      (request.body.include as string[]).includes(
        "reasoning.encrypted_content",
      ),
    );
    assert.equal(request.refused, undefined);
  }
  const input = (index: number) =>
    (requests[index]?.body.input ?? []) as Record<string, unknown>[];
  const sentBack = (index: number) =>
    input(index)
      .filter((item) => item.type === "reasoning")
      .map((item) => item.encrypted_content);
  assert.deepEqual(sentBack(0), []);
  assert.deepEqual(sentBack(1), ["enc-1"]);
  assert.deepEqual(sentBack(2), ["enc-1", "enc-2"]);
  assert.deepEqual(sentBack(3), ["enc-1", "enc-2", "enc-3"]);
  // Each step's reasoning right before the call it planned.
  const order = input(2)
    .filter(
      (item) => item.type === "reasoning" || item.type === "function_call",
    )
    .map((item) =>
      item.type === "reasoning" ? item.encrypted_content : item.call_id,
    );
  assert.deepEqual(order, ["enc-1", "c1", "enc-2", "c2"]);
});

test("a reasoning value from another provider is never sent on: a Claude step's thinking stays off a GPT request", async () => {
  const claude = await twoTurns(
    { BOT_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "sk-ant-test" },
    "claude-opus-5-5",
    [
      { thinking: [{ thinking: "", signature: "sig-1" }], calls: [call("c1")] },
      { thinking: [{ thinking: "", signature: "sig-2" }], text: "Rain." },
      { text: "Dry." },
    ],
  );
  const provider = await fakeProvider(() => ({ text: "ok" }));
  try {
    await withEngine(
      {
        env: {
          BOT_PROVIDER: "openai",
          OPENBOT_MODEL_GATEWAY_URL: provider.base,
        },
      },
      async (base) => {
        const result = await run(base, {
          ...conversation({
            forwardedProps: {
              openbotModel: { model: "gpt-6.1-sol" },
              openbotModelRoute: { via: "openai", token: "token-run" },
            },
          }),
          messages: [
            ...claude.first,
            { id: "u3", role: "user", content: "Switch models." },
          ],
        });
        assert.equal(
          result.events.some((event) => event.type === "RUN_ERROR"),
          false,
        );
      },
    );
    const body = JSON.stringify(provider.requests[0]?.body);
    assert.equal(body.includes("sig-1"), false);
    assert.equal(body.includes("openbot.reasoning"), false);
  } finally {
    await provider.close();
  }
});

/** The first request of one run on `model`, after a thread another model wrote, and whether it ran clean. */
async function afterSwitch(
  thread: Message[],
  provider: "openai" | "anthropic",
  model: string,
  /** Signatures the same account issued on the model before the switch. */
  signatures: string[] = [],
) {
  const fake = await fakeProvider(() => ({ text: "ok" }), { signatures });
  try {
    let clean = false;
    await withEngine(
      {
        env: { BOT_PROVIDER: provider, OPENBOT_MODEL_GATEWAY_URL: fake.base },
      },
      async (base) => {
        const result = await run(base, {
          ...conversation({
            tools: [WEATHER_TOOL],
            forwardedProps: {
              openbotModel: { model, reasoningEffort: "high" },
              openbotModelRoute: { via: provider, token: "token-run" },
            },
          }),
          messages: [
            ...thread,
            { id: "u3", role: "user", content: "Switch models." },
          ],
        });
        clean = !result.events.some((event) => event.type === "RUN_ERROR");
      },
    );
    return {
      body: JSON.stringify(fake.requests[0]?.body),
      refused: fake.requests.some((request) => request.refused),
      clean,
    };
  } finally {
    await fake.close();
  }
}

/**
 * A THREAD WHOSE BOT CHANGED MODEL: another maker's reasoning never goes, the same maker's does, and
 * the provider drops what the new model can't read with no error (OpenAI: "When you switch model
 * families, the API omits incompatible reasoning", https://developers.openai.com/api/docs/guides/reasoning;
 * Anthropic: "keep sending the whole conversation", https://platform.claude.com/docs/en/build-with-claude/preserved-thinking;
 * both read 12 Dec 2026). GPT to Claude, Claude to GPT, Grok after GPT: nothing of the other maker's.
 * GPT-6.1 Sol to GPT-6.1 Terra, Claude Opus to Claude Sonnet: their own goes back.
 */
test("a model switch: another maker's reasoning never goes, the same maker's goes back", async () => {
  const gpt = await twoTurns(
    { BOT_PROVIDER: "openai", OPENAI_API_KEY: "sk-test" },
    "gpt-6.1-sol",
    [
      { reasoning: [{ id: "rs_1", encrypted: "enc-1" }], calls: [call("c1")] },
      { reasoning: [{ id: "rs_2", encrypted: "enc-2" }], text: "Rain." },
      { text: "Dry." },
    ],
  );
  const claude = await twoTurns(
    { BOT_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "sk-ant-test" },
    "claude-opus-5-5",
    [
      { thinking: [{ thinking: "", signature: "sig-1" }], calls: [call("c1")] },
      { thinking: [{ thinking: "", signature: "sig-2" }], text: "Rain." },
      { text: "Dry." },
    ],
  );

  const gptToClaude = await afterSwitch(
    gpt.first,
    "anthropic",
    "claude-opus-5-5",
  );
  assert.equal(gptToClaude.clean, true);
  assert.equal(gptToClaude.body.includes("enc-1"), false);
  assert.equal(gptToClaude.body.includes("openbot.reasoning"), false);

  const claudeToGpt = await afterSwitch(claude.first, "openai", "gpt-6.1-sol");
  assert.equal(claudeToGpt.clean, true);
  assert.equal(claudeToGpt.body.includes("sig-1"), false);

  const gptToGrok = await afterSwitch(gpt.first, "openai", "grok-4.7");
  assert.equal(gptToGrok.clean, true);
  assert.equal(gptToGrok.body.includes("enc-1"), false);

  const gptToGpt = await afterSwitch(gpt.first, "openai", "gpt-6.1-terra");
  assert.equal(gptToGpt.clean, true);
  assert.equal(gptToGpt.refused, false);
  assert.equal(gptToGpt.body.includes("enc-1"), true, "GPT's own goes back");

  const opusToSonnet = await afterSwitch(
    claude.first,
    "anthropic",
    "claude-sonnet-5-5",
    ["sig-1", "sig-2"],
  );
  assert.equal(opusToSonnet.clean, true);
  assert.equal(
    opusToSonnet.body.includes("sig-1"),
    true,
    "Claude's own goes back",
  );
});
