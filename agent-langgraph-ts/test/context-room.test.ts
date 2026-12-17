/**
 * A long conversation is sent as it came: this engine makes no room of its own.
 *
 * Making room is three jobs with one home each (context-room.ts): compaction is OpenBot's model
 * gateway's, clearing, the harder tries after a refusal and reading a result back are the host's
 * (the room in front of every Bot), and this engine keeps none, as a stock AG-UI Bot keeps none. So
 * no request is ever cut by two layers: the 897,000-token request of GE52 was two layers acting on one
 * request, and on the recorded long run of the harness round (15 Dec 2026) this engine cut a request
 * the host had already cleared harder.
 *
 * What the leaders do (read 15 Dec 2026): Claude Code keeps one loop that compacts near the window and
 * never clears old results mid-run ("Current models with a native 1M window compact near 400K tokens",
 * code.claude.com/docs/en/model-config; 856 compactions in 4,934 of its transcripts on this Mac, no
 * clearing among them); on "Prompt is too long" it compacts and sends again
 * (code.claude.com/docs/en/errors). Codex compacts in one place (codex-rs/core/src/compact.rs).
 *
 * These runs drive the real AG-UI endpoint against a provider that speaks its real protocol behind a
 * window: any request over it gets that provider's exact refusal body.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { isRoomNote } from "../../shared/context-room.ts";
import { fakeProvider, type Recorded, type Turn } from "./fake-provider.ts";
import { conversation, type Event, run, withEngine } from "./helpers.ts";
import { assertKeepsAllThinking } from "./kept-thinking.ts";

const RESULTS = 80;
const RESULT_CHARS = 8_000;

/** The beta Anthropic's context editing goes under. */
const CONTEXT_EDITING_BETA = "context-management-2025-06-27";

type Refusal = (window: number, tokens: number) => Turn;
const ANTHROPIC_TOO_LONG: Refusal = (window, tokens) => ({
  status: 400,
  body: {
    type: "error",
    error: {
      type: "invalid_request_error",
      message: `prompt is too long: ${tokens} tokens > ${window} maximum`,
    },
  },
});
const OPENAI_TOO_LONG: Refusal = (window, tokens) => ({
  status: 400,
  body: {
    error: {
      message: `This model's maximum context length is ${window} tokens. However, your messages resulted in ${tokens} tokens. Please reduce the length of the messages.`,
      type: "invalid_request_error",
      param: "messages",
      code: "context_length_exceeded",
    },
  },
});
/** A proxy in front of Claude that passes the Messages API but not context editing. */
const PROXY_REFUSES_EDITING: Turn = {
  status: 400,
  body: {
    type: "error",
    error: {
      type: "invalid_request_error",
      message: "context_management: Extra inputs are not permitted",
    },
  },
};

const LOOKUP = {
  name: "lookup",
  description: "Look something up.",
  parameters: { type: "object", properties: { q: { type: "string" } } },
};

/** Result `i`: its own marker, padded to 8,000 characters. */
const resultBody = (i: number) =>
  `RESULT_${i}_START ${"lorem ipsum dolor sit amet ".repeat(400)}`.slice(
    0,
    RESULT_CHARS,
  );

/** `results` earlier tool calls, an 8,000-character result each, then the person's latest message. */
function longThread(results = RESULTS) {
  const messages: Record<string, unknown>[] = [
    { id: "u1", role: "user", content: "Start the long task." },
  ];
  for (let i = 0; i < results; i += 1)
    messages.push(
      {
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
      },
      {
        id: `t${i}`,
        role: "tool",
        toolCallId: `call_${i}`,
        content: resultBody(i),
      },
    );
  messages.push({ id: "u2", role: "user", content: "Keep going." });
  const base = conversation();
  return conversation({
    messages: [...(base.messages as unknown[]).slice(0, 2), ...messages],
    tools: [LOOKUP],
  });
}

/** Tokens as the fake provider counts them: three characters each, over the whole body. */
const fakeTokens = (body: unknown) =>
  Math.ceil(JSON.stringify(body).length / 3);

/** A provider behind a window of `window` tokens: over it, the refusal; under it, `answer`. */
function behindWindow(
  window: number,
  refusal: Refusal,
  answer: Turn = { text: "Done." },
  before?: (request: Recorded) => Turn | undefined,
) {
  return (request: Recorded): Turn => {
    const early = before?.(request);
    if (early) return early;
    const tokens = fakeTokens(request.body);
    return tokens > window ? refusal(window, tokens) : answer;
  };
}

type Block = Record<string, unknown>;
/** The tool results a request carried, by call id, in either provider's shape. */
function sentResults(body: Record<string, unknown>): Map<string, string> {
  const out = new Map<string, string>();
  for (const message of body.messages as Block[]) {
    if (message.role === "tool")
      out.set(String(message.tool_call_id), String(message.content));
    for (const block of Array.isArray(message.content)
      ? (message.content as Block[])
      : [])
      if (block.type === "tool_result")
        out.set(
          String(block.tool_use_id),
          typeof block.content === "string"
            ? block.content
            : (block.content as Block[]).map((part) => part.text).join(""),
        );
  }
  return out;
}

/** Every result of the thread, whole and as it came, and no note of a cut. */
function assertWhole(request: Recorded, results: number, name: string) {
  const sent = sentResults(request.body);
  assert.equal(sent.size, results, `${name}: every result`);
  for (let i = 0; i < results; i += 1)
    assert.equal(sent.get(`call_${i}`), resultBody(i), `${name}: call_${i}`);
  assert.ok(
    ![...sent.values()].some(isRoomNote),
    `${name}: nothing cleared here`,
  );
}

const runEnd = (events: Event[]) =>
  events.filter((event) => event.type.startsWith("RUN_")).at(-1)!;

const openAIEnv = (base: string) => ({
  BOT_PROVIDER: "openai",
  OPENAI_API_KEY: "sk-test",
  OPENAI_BASE_URL: `${base}/v1`,
});
const anthropicEnv = (base: string) => ({
  BOT_PROVIDER: "anthropic",
  ANTHROPIC_API_KEY: "sk-ant-test",
  ANTHROPIC_BASE_URL: base,
});

/*
 * About 210,000 tokens as the fake counts them, past every point any engine cleared at before (100,000
 * on an unknown window, 150,000 on a known one) and past Claude Code's compaction point on the 133,000
 * window named here: sent whole on every route, as a stock AG-UI Bot sends it. Making room in it is
 * the host's and the gateway's.
 */
test("A long thread is sent whole on every route, past every point the engine used to clear at, and Claude is never asked to clear", async () => {
  const routes: {
    name: string;
    env: (base: string) => Record<string, string>;
    model: string;
    refusal: Refusal;
  }[] = [
    {
      name: "a model on an OpenAI-compatible address",
      env: openAIEnv,
      model: "llama-4-maverick",
      refusal: OPENAI_TOO_LONG,
    },
    {
      name: "GPT",
      env: openAIEnv,
      model: "gpt-5.2",
      refusal: OPENAI_TOO_LONG,
    },
    {
      name: "Claude",
      env: anthropicEnv,
      model: "claude-sonnet-5-5",
      refusal: ANTHROPIC_TOO_LONG,
    },
  ];
  for (const route of routes) {
    const provider = await fakeProvider(behindWindow(1_000_000, route.refusal));
    try {
      const input = longThread();
      input.forwardedProps = {
        openbotModel: { model: route.model },
        openbotContextWindow: 133_000,
      };
      const result = await withEngine(
        { env: route.env(provider.base) },
        (base) => run(base, input),
      );
      assert.equal(runEnd(result.events).type, "RUN_FINISHED", route.name);
      assert.equal(provider.requests.length, 1, route.name);
      const request = provider.requests[0]!;
      assert.ok(fakeTokens(request.body) > 150_000, route.name);
      assertWhole(request, RESULTS, route.name);
      // Claude Code's one context edit, every earlier thought kept; never a clearing.
      if (route.env === anthropicEnv) assertKeepsAllThinking(request);
    } finally {
      await provider.close();
    }
  }
});

/*
 * A too-long refusal, in each provider's own words, ends the run with those words and status, asked
 * once: the host reads them and asks again cleared harder, as it does for any Bot. Claude Code compacts
 * and sends again on "Prompt is too long" (code.claude.com/docs/en/errors); here that is the host's
 * and the gateway's to do, never a second layer in the engine.
 */
test("Anthropic's and OpenAI's too-long refusals end the run with their own words, asked once and sent whole", async () => {
  for (const [name, env, model, refusal, words] of [
    [
      "Anthropic",
      anthropicEnv,
      "claude-sonnet-5-5",
      ANTHROPIC_TOO_LONG,
      /^Error code: 400 - prompt is too long: \d+ tokens > 128000 maximum/,
    ],
    [
      "OpenAI",
      openAIEnv,
      "llama-4-maverick",
      OPENAI_TOO_LONG,
      /^Error code: 400 - This model's maximum context length is 128000 tokens/,
    ],
  ] as const) {
    const provider = await fakeProvider(behindWindow(128_000, refusal));
    try {
      const input = longThread();
      input.forwardedProps = { openbotModel: { model } };
      const result = await withEngine({ env: env(provider.base) }, (base) =>
        run(base, input),
      );
      const end = runEnd(result.events);
      assert.equal(end.type, "RUN_ERROR", name);
      assert.equal(end.code, "OPENBOT_MODEL_REFUSED", name);
      assert.match(String(end.message), words, name);
      assert.equal(provider.requests.length, 1, `${name}: asked once`);
      assertWhole(provider.requests[0]!, RESULTS, name);
    } finally {
      await provider.close();
    }
  }
});

/*
 * Claude Code's one edit keeps every earlier thought. A proxy that refuses context editing refuses
 * that edit once: the request is asked again without it, the address is remembered for the process,
 * and every later request goes without it from the start, the history whole.
 */
test("Claude behind a proxy that refuses context editing: refused once, asked again without it, never sent it again", async () => {
  const provider = await fakeProvider(
    behindWindow(
      1_000_000,
      ANTHROPIC_TOO_LONG,
      { text: "Carried on." },
      (request) =>
        request.body.context_management ? PROXY_REFUSES_EDITING : undefined,
    ),
  );
  try {
    const input = longThread(20);
    input.forwardedProps = { openbotModel: { model: "claude-sonnet-5-5" } };
    await withEngine({ env: anthropicEnv(provider.base) }, async (base) => {
      const first = await run(base, input);
      assert.equal(runEnd(first.events).type, "RUN_FINISHED");
      const second = await run(base, { ...input, runId: "run-2" });
      assert.equal(runEnd(second.events).type, "RUN_FINISHED");
    });
    // The first request carried the edit and was refused; the two answered ever after carry none.
    assert.equal(provider.requests.length, 3, "refused once");
    assertKeepsAllThinking(provider.requests[0]!);
    for (const request of provider.requests.slice(1)) {
      assert.equal(request.body.context_management, undefined);
      assert.ok(
        !String(request.headers["anthropic-beta"] ?? "").includes(
          CONTEXT_EDITING_BETA,
        ),
      );
      assertWhole(request, 20, "without the edit");
    }
  } finally {
    await provider.close();
  }
});
