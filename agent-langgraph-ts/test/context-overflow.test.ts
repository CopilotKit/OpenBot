/**
 * A request too big for the model, in the shapes OpenBot Cloud's runs actually met it, 22 Nov to 9
 * Dec 2026 (shared/context-overflow.ts):
 *  - Groq's free tier caps one request at its tokens per minute, below what a Bot's instructions and
 *    tools alone come to. No room made can fit it: the run says so at once, with Groq's words.
 *  - Groq's output cap, below the answer budget asked for: the same step is asked again with a
 *    smaller budget, and later runs start there.
 *  - A local model's small window, in llama.cpp's words, which no engine read as too long before:
 *    the run makes room, summarizing what came before the person's latest message, and finishes;
 *    the next run starts inside the window the refusal named.
 *
 * Each drives the real AG-UI endpoint against a provider speaking OpenAI's real wire, refusing with
 * that provider's real status and body, numbers and all.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  forgetSummaries,
  MOST_FAILED_SUMMARIES,
  SUMMARY_INSTRUCTIONS,
  useSummaryTiming,
} from "../../shared/context-summary.ts";
import { fakeProvider, type Recorded, type Turn } from "./fake-provider.ts";
import { conversation, type Event, run, withEngine } from "./helpers.ts";

const runEnd = (events: Event[]) =>
  events.filter((event) => event.type.startsWith("RUN_")).at(-1)!;

/** Tokens as the fake provider counts them: three characters each, over the whole body. */
const fakeTokens = (body: unknown) =>
  Math.ceil(JSON.stringify(body).length / 3);

const isSummary = (request: Recorded) =>
  JSON.stringify(request.body.messages).includes(
    SUMMARY_INSTRUCTIONS.slice(0, 60),
  );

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

test("Groq's free tier: a request its per-minute cap can never take ends at once, with Groq's words, not three retries", async () => {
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
    assert.equal(end.code, "OPENBOT_MODEL_WINDOW_TOO_SMALL");
    assert.match(
      String(end.message),
      /^Request too large for model `openai\/gpt-oss-120b`.*\(TPM\): Limit 8000, Requested \d+/,
    );
    // Asked once: clearing the conversation three times harder could never bring it under 8,000.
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
        content: `TURN_${i} ${i === 0 ? "PROJECT_CODENAME_ORCHID. " : ""}${"Here is more about the plan we are making together. ".repeat(length)}`,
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
    content: "LATEST_ASK What is the codename, and what is next?",
  });
  return conversation({
    messages,
    forwardedProps: { openbotModel: { model: "qwen3-8b" } },
  });
}

test("A small local window in llama.cpp's words: earlier turns are summarized and the run finishes, and so does the next message's", async () => {
  const WINDOW = 12_000;
  const provider = await fakeProvider((request) => {
    const tokens = fakeTokens(request.body);
    if (tokens > WINDOW) return llamaTooLong(WINDOW, tokens);
    return isSummary(request)
      ? { text: "SUMMARY_MARKER The person is planning project ORCHID." }
      : { text: "The codename is ORCHID. FINAL_WORDS" };
  });
  try {
    const env = {
      BOT_PROVIDER: "openai",
      OPENAI_API_KEY: "no-key-needed",
      OPENAI_BASE_URL: `${provider.base}/v1`,
    };
    const input = longChat(30);
    await withEngine({ env }, async (base) => {
      const first = await run(base, input);
      assert.equal(runEnd(first.events).type, "RUN_FINISHED");
      const said = first.events
        .filter((event) => event.type === "TEXT_MESSAGE_CONTENT")
        .map((event) => event.delta)
        .join("");
      assert.equal(said, "The codename is ORCHID. FINAL_WORDS");

      const steps = provider.requests.filter((request) => !isSummary(request));
      const summaries = provider.requests.filter(isSummary);
      // Refused, made room for, and answered: the summary stands where the earlier turns were.
      assert.ok(summaries.length >= 1, "the earlier turns were summarized");
      const answered = steps.at(-1)!.body;
      const sent = JSON.stringify(answered);
      assert.ok(sent.includes("SUMMARY_MARKER"));
      assert.ok(sent.includes("LATEST_ASK"), "the latest message is whole");
      assert.ok(sent.includes("STANDING_ROLE_MARKER"), "the instructions stay");
      assert.ok(!sent.includes("TURN_3 "), "earlier turns are not sent");
      assert.ok(fakeTokens(answered) <= WINDOW);
      // What the summarizer read was the earlier turns, never the latest message.
      for (const request of summaries)
        assert.ok(!JSON.stringify(request.body).includes("LATEST_ASK"));

      // Refused once, then straight to summarizing: this chat has no tool results to clear.
      assert.equal(steps.length, 2);

      // The person's next message: refused at most once again, summarized, answered.
      const before = provider.requests.length;
      const next = longChat(30);
      next.messages = [
        ...(input.messages as unknown[]),
        {
          id: "a-latest",
          role: "assistant",
          content: "The codename is ORCHID.",
        },
        { id: "next", role: "user", content: "LATEST_ASK And after that?" },
      ];
      const second = await run(base, { ...next, runId: "run-2" });
      assert.equal(runEnd(second.events).type, "RUN_FINISHED");
      const asked = provider.requests.slice(before);
      assert.ok(
        asked.filter((request) => !isSummary(request)).length <= 2,
        "refused once at most",
      );
    });
  } finally {
    await provider.close();
  }
});

test("A summary the model won't make: each earlier message is cut to its start instead, and the run still finishes", async () => {
  const WINDOW = 12_000;
  const provider = await fakeProvider((request) => {
    if (isSummary(request))
      return {
        status: 400,
        body: { error: { message: "Summaries are not allowed here." } },
      };
    const tokens = fakeTokens(request.body);
    if (tokens > WINDOW) return llamaTooLong(WINDOW, tokens);
    return { text: "Answered. FINAL_WORDS" };
  });
  try {
    const env = {
      BOT_PROVIDER: "openai",
      OPENAI_API_KEY: "no-key-needed",
      OPENAI_BASE_URL: `${provider.base}/v1`,
    };
    // Six long messages from the person: cut to their start, they fit.
    const input = longChat(6, 200);
    const result = await withEngine({ env }, (base) => run(base, input));
    assert.equal(runEnd(result.events).type, "RUN_FINISHED");
    const answered = provider.requests
      .filter((request) => !isSummary(request))
      .at(-1)!.body;
    const sent = JSON.stringify(answered);
    assert.ok(
      sent.includes(
        "The rest of this message was cut to make room in the conversation.",
      ),
    );
    assert.ok(sent.includes("LATEST_ASK"));
  } finally {
    await provider.close();
  }
});

/*
 * A SUMMARY THAT NEVER COMES, OR FAILS AGAIN AND AGAIN, NEVER HOLDS THE PERSON'S STEP. Claude Code
 * ends a request that sends no response headers within its watchdog (code.claude.com/docs/en/
 * network-config, "Streaming idle watchdogs", read 15 Dec 2026) and, after three failed compactions
 * in a row, stops trying (code.claude.com/docs/en/troubleshooting, read 14 Dec 2026). The same here,
 * on every summary path (shared/context-summary.ts): one try per attempt within one bound, the step
 * goes on cut, and after three failures in a row the conversation asks for no more.
 */
const llamaEnv = (base: string) => ({
  BOT_PROVIDER: "openai",
  OPENAI_API_KEY: "no-key-needed",
  OPENAI_BASE_URL: `${base}/v1`,
});

test("A summarizer that never answers holds the step no longer than the summary's bound, asked once, and the run finishes cut instead", {
  timeout: 30_000,
}, async () => {
  forgetSummaries();
  const restore = useSummaryTiming({ attemptMs: 1_000 });
  const WINDOW = 12_000;
  const provider = await fakeProvider((request) => {
    if (isSummary(request)) return { silent: true };
    const tokens = fakeTokens(request.body);
    if (tokens > WINDOW) return llamaTooLong(WINDOW, tokens);
    return { text: "Answered. FINAL_WORDS" };
  });
  try {
    const input = { ...longChat(6, 200), threadId: "thread-silent" };
    const started = Date.now();
    const result = await withEngine({ env: llamaEnv(provider.base) }, (base) =>
      run(base, input),
    );
    const took = Date.now() - started;
    assert.equal(runEnd(result.events).type, "RUN_FINISHED");
    // Asked once, never again inside the step, and the step moved on at the bound.
    assert.equal(provider.requests.filter(isSummary).length, 1);
    assert.ok(took < 6_000, `the step waited ${took} ms`);
    const sent = JSON.stringify(
      provider.requests.filter((request) => !isSummary(request)).at(-1)!.body,
    );
    assert.ok(
      sent.includes(
        "The rest of this message was cut to make room in the conversation.",
      ),
    );
  } finally {
    restore();
    await provider.close();
  }
});

test("Three failed summaries in a row and the conversation asks for no more, with one log line; each failure asked once", async () => {
  forgetSummaries();
  const WINDOW = 12_000;
  const provider = await fakeProvider((request) => {
    if (isSummary(request))
      return {
        status: 529,
        body: { type: "error", error: { type: "overloaded_error" } },
      };
    const tokens = fakeTokens(request.body);
    if (tokens > WINDOW) return llamaTooLong(WINDOW, tokens);
    return { text: "Answered. FINAL_WORDS" };
  });
  const warned: Record<string, unknown>[] = [];
  const log = {
    warn: (line: unknown) => {
      try {
        warned.push(JSON.parse(String(line)) as Record<string, unknown>);
      } catch {
        // Not a JSON line.
      }
    },
    error: () => {},
  };
  try {
    await withEngine({ env: llamaEnv(provider.base), log }, async (base) => {
      const asked: number[] = [];
      // Each turn one more exchange long, so each asks for a summary of a different earlier part.
      for (let turn = 0; turn < MOST_FAILED_SUMMARIES + 2; turn += 1) {
        const before = provider.requests.filter(isSummary).length;
        const input = longChat(6 + turn, 200);
        const result = await run(base, {
          ...input,
          threadId: "thread-breaker",
          runId: `run-${turn}`,
        });
        assert.equal(runEnd(result.events).type, "RUN_FINISHED");
        asked.push(provider.requests.filter(isSummary).length - before);
      }
      // One try per failed summary (overloaded is not asked again), three in all, then none.
      assert.deepEqual(asked, [1, 1, 1, 0, 0]);
    });
    const stopped = warned.filter(
      (line) => line.type === "context-summary-stopped",
    );
    assert.equal(stopped.length, 1);
    assert.equal(stopped[0]!.failures, MOST_FAILED_SUMMARIES);
  } finally {
    await provider.close();
  }
});
