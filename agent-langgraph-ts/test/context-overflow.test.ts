/**
 * A request too big for the model, in the shapes OpenBot Cloud's runs actually met it, 22 Nov to 9
 * Dec 2026 (shared/context-overflow.ts):
 *  - Groq's output cap, below the answer budget asked for: the same step is asked again with a
 *    smaller budget, and later runs start there. The answer's budget is this engine's to set.
 *  - Groq's free tier, which caps one request at its tokens per minute, and a local model's small
 *    window in llama.cpp's words: what is over is the conversation, and this engine makes no room of
 *    its own (context-room.ts). The run ends at once with the provider's own words and status, as a
 *    stock AG-UI Bot's does, nothing cut or summarized here, so the room in front of every Bot (the
 *    host's) reads them and asks again cleared harder, or says no room can fit it. One home for the
 *    job: the 897,000-token request of GE52 came from two layers both acting on one request.
 *
 * Each drives the real AG-UI endpoint against a provider speaking OpenAI's real wire, refusing with
 * that provider's real status and body, numbers and all.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeProvider, type Turn } from "./fake-provider.ts";
import { conversation, type Event, run, withEngine } from "./helpers.ts";

const runEnd = (events: Event[]) =>
  events.filter((event) => event.type.startsWith("RUN_")).at(-1)!;

/** Tokens as the fake provider counts them: three characters each, over the whole body. */
const fakeTokens = (body: unknown) =>
  Math.ceil(JSON.stringify(body).length / 3);

/** Groq's 413 for one request over the account's tokens per minute, as Cloud's logs hold it. */
function groqTooLarge(
  per: "TPM" | "ITPM" | "OTPM",
  limit: number,
  requested: number,
): Turn {
  const on =
    per === "TPM"
      ? "tokens per minute (TPM)"
      : per === "ITPM"
        ? "input tokens per minute (ITPM)"
        : "output tokens per minute (OTPM)";
  const tail =
    per === "OTPM"
      ? ". The request's expected output tokens exceed the enforced limit; reduce max_tokens (or the request's expected output) and try again."
      : ", please reduce your message size and try again.";
  return {
    status: 413,
    body: {
      error: {
        message: `Request too large for model \`openai/gpt-oss-120b\` in organization \`org_test\` service tier \`on_demand\` on ${on}: Limit ${limit}, Requested ${requested}${tail} Need more tokens? Upgrade to Dev Tier today at https://console.groq.com/settings/billing`,
        type: "tokens",
        code: "rate_limit_exceeded",
      },
    },
  };
}

/** OpenBot's own tools, as a Bot holds them: dozens, each with a description and a schema. */
const MANY_TOOLS = Array.from({ length: 40 }, (_, i) => ({
  name: `openbot_tool_${i}`,
  description: `Does OpenBot job number ${i}. ${"It explains itself at length. ".repeat(20)}`,
  parameters: {
    type: "object",
    properties: {
      target: { type: "string", description: "What to act on." },
      detail: { type: "string", description: "How to act on it." },
    },
  },
}));

const groqEnv = (base: string) => ({
  BOT_PROVIDER: "openai",
  OPENAI_API_KEY: "gsk-test",
  OPENAI_BASE_URL: `${base}/openai/v1`,
});
const GPT_OSS = { model: "openai/gpt-oss-120b" };

test("Groq's free tier: a request past its per-minute cap ends the run at once, asked once, in Groq's words and status", async () => {
  const provider = await fakeProvider((request) =>
    groqTooLarge("TPM", 8000, fakeTokens(request.body)),
  );
  try {
    const input = conversation({
      tools: MANY_TOOLS,
      forwardedProps: { openbotModel: GPT_OSS },
    });
    const result = await withEngine({ env: groqEnv(provider.base) }, (base) =>
      run(base, input),
    );
    const end = runEnd(result.events);
    assert.equal(end.type, "RUN_ERROR");
    assert.equal(end.code, "OPENBOT_MODEL_REFUSED");
    // The status and the provider's words, numbers and all: what the host reads to make room or say
    // no room can fit it (toolkit context-room.ts `overflowIn`, `roomAfter`).
    assert.match(
      String(end.message),
      /^Error code: 413 - Request too large for model `openai\/gpt-oss-120b`.*\(TPM\): Limit 8000, Requested \d+/,
    );
    assert.equal(provider.requests.length, 1);
  } finally {
    await provider.close();
  }
});

test("Groq's output cap: the step is asked again with the answer budget it takes, and later runs start there", async () => {
  const provider = await fakeProvider((request) => {
    const asked = Number(
      request.body.max_completion_tokens ?? request.body.max_tokens ?? 2048,
    );
    return asked > 1000
      ? groqTooLarge("OTPM", 1000, asked)
      : { text: "Answered within the cap." };
  });
  try {
    const input = conversation({ forwardedProps: { openbotModel: GPT_OSS } });
    await withEngine({ env: groqEnv(provider.base) }, async (base) => {
      const first = await run(base, input);
      assert.equal(runEnd(first.events).type, "RUN_FINISHED");
      const second = await run(base, { ...input, runId: "run-2" });
      assert.equal(runEnd(second.events).type, "RUN_FINISHED");
    });
    // Refused once, asked again at the cap; the next run starts at the cap and is not refused.
    assert.equal(provider.requests.length, 3);
    const budgets = provider.requests.map(
      (request) =>
        request.body.max_completion_tokens ?? request.body.max_tokens,
    );
    assert.deepEqual(budgets.slice(1), [1000, 1000]);
  } finally {
    await provider.close();
  }
});

/** llama.cpp's refusal of a request past the context size it was started with. */
function llamaTooLong(window: number, tokens: number): Turn {
  return {
    status: 400,
    body: {
      error: {
        code: 400,
        message: `request (${tokens} tokens) exceeds the available context size (${window} tokens), try increasing it`,
        type: "exceed_context_size_error",
        n_prompt_tokens: tokens,
        n_ctx: window,
      },
    },
  };
}

/** A long conversation, turn after turn, then the person's latest message. */
function longChat(turns: number, length = 40) {
  const base = conversation();
  const messages: Record<string, unknown>[] = [
    ...(base.messages as Record<string, unknown>[]).slice(0, 2),
  ];
  for (let i = 0; i < turns; i += 1)
    messages.push(
      {
        id: `u${i}`,
        role: "user",
        content: `TURN_${i} ${"Here is more about the plan we are making together. ".repeat(length)}`,
      },
      {
        id: `a${i}`,
        role: "assistant",
        content: `Noted turn ${i}. ${"I have taken that into the plan. ".repeat(30)}`,
      },
    );
  messages.push({
    id: "latest",
    role: "user",
    content: "LATEST_ASK What is next?",
  });
  return conversation({
    messages,
    forwardedProps: { openbotModel: { model: "qwen3-8b" } },
  });
}

test("A small local window in llama.cpp's words: the run ends with llama.cpp's words, asked once, the conversation sent whole and never cut or summarized here", async () => {
  const WINDOW = 12_000;
  const provider = await fakeProvider((request) => {
    const tokens = fakeTokens(request.body);
    return tokens > WINDOW
      ? llamaTooLong(WINDOW, tokens)
      : { text: "never: the conversation is past the window" };
  });
  try {
    const env = {
      BOT_PROVIDER: "openai",
      OPENAI_API_KEY: "no-key-needed",
      OPENAI_BASE_URL: `${provider.base}/v1`,
    };
    const input = longChat(30);
    const result = await withEngine({ env }, (base) => run(base, input));
    const end = runEnd(result.events);
    assert.equal(end.type, "RUN_ERROR");
    assert.equal(end.code, "OPENBOT_MODEL_REFUSED");
    assert.match(
      String(end.message),
      /^Error code: 400 - request \(\d+ tokens\) exceeds the available context size \(12000 tokens\)/,
    );
    // One request, the whole conversation as it came: every earlier turn, no note of a cut.
    assert.equal(provider.requests.length, 1);
    const sent = JSON.stringify(provider.requests[0]!.body);
    for (const turn of ["TURN_0 ", "TURN_15 ", "TURN_29 ", "LATEST_ASK"])
      assert.ok(sent.includes(turn), `${turn} was sent`);
    assert.ok(!sent.includes("cut to make room"));
  } finally {
    await provider.close();
  }
});
