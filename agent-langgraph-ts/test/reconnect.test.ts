/**
 * A model call that fails for a passing reason is asked again by the engine itself, and the run
 * finishes: no RUN_ERROR, no Carry on (src/retry.ts).
 *
 * FOUND ON OPENBOT CLOUD, 2026-12-04: a Bot on the gateway's /v1/responses was 17 steps into a turn
 * when chatgpt.com reset the stream 0.6 s after it began. The engine read undici's
 * `TypeError: terminated` (read ECONNRESET) and the run ended, so the turn stopped and the person had
 * to press Carry on. Here the fake provider resets the socket the same way (a TCP RST part way
 * through its real SSE), behind the gateway's contract, which breaks its answer with it.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { inspect } from "node:util";
import { RETRIES, useRetryTiming } from "../src/retry.ts";
import {
  always,
  fakeProvider,
  type Recorded,
  type Responder,
  type Turn,
} from "./fake-provider.ts";
import {
  conversation,
  type Event,
  run,
  threadAfter,
  withEngine,
} from "./helpers.ts";
import { modelGateway } from "./model-gateway.ts";

// Ten tries at Claude Code's backoff take two minutes; the rule is the same at a millisecond.
let restore: () => void;
before(() => {
  restore = useRetryTiming({ firstWaitMs: 1, longestWaitMs: 2 });
});
after(() => restore());

const SLIDES_TOOL = {
  name: "GOOGLESLIDES_CREATE_SLIDES_MARKDOWN",
  description: "Create a Google Slides presentation from Markdown.",
  parameters: {
    type: "object",
    properties: { title: { type: "string" }, markdown: { type: "string" } },
    required: ["title", "markdown"],
  },
};

const DECK = Array.from(
  { length: 40 },
  (_, slide) =>
    `## Slide ${slide + 1}\n\n- The use case\n- Open question ${slide + 1}`,
).join("\n\n---\n\n");

const LINE = "I'll make a short call deck around the use case.";

const ask = (overrides: Record<string, unknown> = {}) =>
  conversation({
    messages: [
      {
        id: "standing-role:test-bot",
        role: "system",
        content: "You are Test Bot.",
      },
      { id: "u1", role: "user", content: "Make me a call deck." },
    ],
    ...overrides,
  });

function words(events: Event[]): string {
  return events
    .filter((event) => event.type === "TEXT_MESSAGE_CONTENT")
    .map((event) => String(event.delta))
    .join("");
}

function custom(events: Event[], name: string): Event[] {
  return events.filter(
    (event) => event.type === "CUSTOM" && event.name === name,
  );
}

/** The run's last event, which must be its one terminal event. */
function finished(events: Event[]): Event {
  const last = events.at(-1)!;
  assert.equal(last.type, "RUN_FINISHED", inspect(last, { depth: 4 }));
  assert.equal(
    events.filter((event) => event.type === "RUN_ERROR").length,
    0,
    "no RUN_ERROR: the person is never asked to carry on",
  );
  return last;
}

/** The words of every message a request sent the model, in order, by role. */
function sentText(request: Recorded): string {
  return JSON.stringify(request.body);
}

test("A stream that breaks part way through a call on the gateway's /v1/responses is asked again by itself, and the run finishes with the call", async () => {
  const fake = await fakeProvider((_, index) =>
    index === 0
      ? {
          text: LINE,
          calls: [
            {
              id: "call_slides",
              name: SLIDES_TOOL.name,
              args: { title: "Call deck", markdown: DECK },
            },
          ],
          cut: true,
        }
      : {
          calls: [
            {
              id: "call_slides_again",
              name: SLIDES_TOOL.name,
              args: { title: "Call deck", markdown: "## One slide" },
            },
          ],
        },
  );
  const gateway = await modelGateway(
    {
      openai: { base: fake.base, key: "sk-upstream" },
      anthropic: { base: fake.base, key: "sk-ant-upstream" },
    },
    "openai",
  );
  try {
    gateway.mint("run-token");
    const input = ask({
      tools: [SLIDES_TOOL],
      forwardedProps: {
        openbotModel: { model: "gpt-5.6-terra", reasoningEffort: "low" },
        openbotModelRoute: { via: "openai", token: "run-token" },
      },
    });
    const result = await withEngine(
      {
        env: {
          OPENBOT_MODEL_GATEWAY_URL: gateway.url,
          BOT_PROVIDER: "openai",
          OPENAI_API_KEY: "",
        },
      },
      (base) => run(base, input),
    );
    const done = finished(result.events);
    assert.equal(gateway.requests.length, 2, "asked once more, not more");
    assert.equal(gateway.requests[1]!.path, "/api/model-provider/v1/responses");
    // The line the person saw is said once, and the try after the break carried on from it.
    assert.equal(words(result.events), LINE);
    assert.match(
      sentText(fake.requests[1]!),
      /interrupted by a dropped connection/,
    );
    assert.ok(sentText(fake.requests[1]!).includes(LINE));
    // Reconnecting while it waited, and back once the answer came.
    const reconnecting = custom(result.events, "openbot.reconnecting");
    assert.equal(reconnecting.length, 1);
    const value = reconnecting[0]!.value as Record<string, number>;
    assert.equal(value.attempt, 1);
    assert.equal(value.attempts, RETRIES);
    assert.equal(typeof value.retryInMs, "number");
    assert.equal(custom(result.events, "openbot.reconnected").length, 1);
    // The step's one message, under one id: the line, and the call the answered try made.
    const starts = result.events.filter(
      (event) => event.type === "TEXT_MESSAGE_START",
    );
    assert.equal(starts.length, 1);
    assert.deepEqual(
      (done.outcome as { pendingToolCallIds?: string[] }).pendingToolCallIds,
      ["call_slides_again"],
    );
    // What the caller holds after applying the events, as the server and the browser apply them.
    const thread = await threadAfter(input, result.events);
    const reply = thread.at(-1) as {
      role: string;
      content?: string;
      toolCalls?: { id: string }[];
    };
    assert.equal(reply.role, "assistant");
    assert.equal(reply.content, LINE);
    assert.deepEqual(
      reply.toolCalls?.map((call) => call.id),
      ["call_slides_again"],
      "the broken try's half-written call is not kept",
    );
  } finally {
    await gateway.close();
    await fake.close();
  }
});

type Provider = "openai" | "anthropic" | "google";

function envFor(provider: Provider, base: string): Record<string, string> {
  if (provider === "anthropic")
    return {
      BOT_PROVIDER: "anthropic",
      ANTHROPIC_API_KEY: "sk-ant-test",
      ANTHROPIC_BASE_URL: base,
    };
  if (provider === "google")
    return {
      BOT_PROVIDER: "google",
      GOOGLE_API_KEY: "AIza-test",
      GOOGLE_GENERATIVE_AI_BASE_URL: `${base}/v1beta`,
    };
  return {
    BOT_PROVIDER: "openai",
    OPENAI_API_KEY: "sk-test",
    OPENAI_BASE_URL: `${base}/v1`,
  };
}

async function runOn(provider: Provider, respond: Responder) {
  const fake = await fakeProvider(respond);
  try {
    const result = await withEngine(
      { env: envFor(provider, fake.base) },
      (base) => run(base, conversation()),
    );
    return { events: result.events, requests: fake.requests };
  } finally {
    await fake.close();
  }
}

/** The first `failures` answers fail as `turn` does; then the model answers. */
const failingThen =
  (failures: number, turn: Turn): Responder =>
  (_, index) =>
    index < failures ? turn : { text: "Pineapple." };

for (const provider of ["openai", "anthropic", "google"] as const) {
  test(`${provider}: a connection reset part way through an answer is asked again, and the run finishes`, async () => {
    const result = await runOn(
      provider,
      failingThen(1, { text: "Half an answer that never arrives", cut: true }),
    );
    finished(result.events);
    assert.equal(result.requests.length, 2);
    assert.match(words(result.events), /Pineapple\.$/);
    assert.equal(custom(result.events, "openbot.reconnecting").length, 1);
  });
}

test("Anthropic overloaded part way through its stream is asked again, and the run finishes", async () => {
  const result = await runOn(
    "anthropic",
    failingThen(2, {
      streamError: {
        type: "error",
        error: { type: "overloaded_error", message: "Overloaded" },
      },
    }),
  );
  finished(result.events);
  assert.equal(result.requests.length, 3);
  assert.equal(words(result.events), "Pineapple.");
  assert.deepEqual(
    custom(result.events, "openbot.reconnecting").map(
      (event) => (event.value as { attempt: number }).attempt,
    ),
    [1, 2],
  );
});

test("A 529 and a 503 before the answer begins are asked again, and the run finishes", async () => {
  const result = await runOn("anthropic", (_, index) =>
    index === 0
      ? {
          status: 529,
          body: {
            type: "error",
            error: { type: "overloaded_error", message: "Overloaded" },
          },
        }
      : index === 1
        ? {
            status: 503,
            body: {
              type: "error",
              error: { type: "api_error", message: "Service unavailable" },
            },
          }
        : { text: "Pineapple." },
  );
  finished(result.events);
  assert.equal(result.requests.length, 3);
});

test("A passing 429 waits the time the provider asked for, then answers", async () => {
  const started = Date.now();
  const result = await runOn("openai", (_, index) =>
    index === 0
      ? {
          status: 429,
          headers: { "retry-after-ms": "300" },
          body: {
            error: {
              message:
                "Rate limit reached for gpt-4.1 on tokens per min (TPM).",
              type: "tokens",
              code: "rate_limit_exceeded",
            },
          },
        }
      : { text: "Pineapple." },
  );
  finished(result.events);
  assert.equal(result.requests.length, 2);
  assert.ok(Date.now() - started >= 300, "the provider's wait was kept to");
  assert.equal(
    (
      custom(result.events, "openbot.reconnecting")[0]!.value as {
        retryInMs: number;
      }
    ).retryInMs,
    300,
  );
});

test("A rate limit that lasts past the old three tries is ridden out, as Claude Code rides it out (ten)", async () => {
  // Before the one policy, a 429 was asked again three times and the run ended on the fourth.
  const result = await runOn("openai", (_, index) =>
    index < 6
      ? {
          status: 429,
          body: {
            error: {
              message:
                "Rate limit reached for gpt-4.1 on tokens per min (TPM).",
              type: "tokens",
              code: "rate_limit_exceeded",
            },
          },
        }
      : { text: "Pineapple." },
  );
  finished(result.events);
  assert.equal(result.requests.length, 7);
  const waits = custom(result.events, "openbot.reconnecting").map(
    (event) => event.value as { attempt: number; attempts: number },
  );
  assert.deepEqual(
    waits.map((wait) => `${wait.attempt}/${wait.attempts}`),
    ["1/10", "2/10", "3/10", "4/10", "5/10", "6/10"],
  );
});

test("Gemini's per-minute limit, which says 'billing details', waits the time in its body and answers", async () => {
  /*
   * FOUND ON OPENBOT CLOUD, 2026-12-09: Google's OpenAI-compatible endpoint answers a per-minute
   * limit with "You exceeded your current quota, please check your plan and billing details" and
   * the wait in its body. Read as out of credit, the run ended and the person was told to add credit.
   */
  const started = Date.now();
  const result = await runOn("openai", (_, index) =>
    index === 0
      ? {
          status: 429,
          body: [
            {
              error: {
                code: 429,
                message:
                  "You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. \n* Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_paid_tier_input_token_count, limit: 2000000, model: gemini-3.8-flash, description: Generate content input tokens per minute limit exceeded on Tier 1.\nPlease retry in 0.3s.",
                status: "RESOURCE_EXHAUSTED",
              },
            },
          ],
        }
      : { text: "Pineapple." },
  );
  finished(result.events);
  assert.equal(result.requests.length, 2);
  assert.ok(
    Date.now() - started >= 300,
    "the wait Google asked for was kept to",
  );
});

test("A customer's own quota (a 429 that is not a throttle) is said at once, never asked again", async () => {
  const result = await runOn(
    "openai",
    always({
      status: 429,
      body: {
        error: {
          message:
            "You exceeded your current quota, please check your plan and billing details.",
          type: "insufficient_quota",
          code: "insufficient_quota",
        },
      },
    }),
  );
  assert.equal(result.requests.length, 1);
  assert.equal(result.events.at(-1)!.type, "RUN_ERROR");
  assert.equal(result.events.at(-1)!.code, "OPENBOT_MODEL_BILLING");
  assert.equal(custom(result.events, "openbot.reconnecting").length, 0);
});

test("A 429 asking for a longer wait than a minute is said, not waited out", async () => {
  const result = await runOn(
    "openai",
    always({
      status: 429,
      headers: { "retry-after": "600" },
      body: {
        error: {
          message: "Rate limit reached for gpt-4.1 on requests per day (RPD).",
          type: "requests",
          code: "rate_limit_exceeded",
        },
      },
    }),
  );
  assert.equal(result.requests.length, 1);
  assert.equal(result.events.at(-1)!.type, "RUN_ERROR");
  assert.equal(
    (result.events.at(-1) as { metadata?: { errorCategory?: string } }).metadata
      ?.errorCategory,
    "rate_limit",
  );
});

test("A request the provider can't take is never asked again", async () => {
  const result = await runOn(
    "anthropic",
    always({
      status: 400,
      body: {
        type: "error",
        error: {
          type: "invalid_request_error",
          message:
            "messages.1.content.0.image.source.base64: invalid base64 data",
        },
      },
    }),
  );
  assert.equal(result.requests.length, 1);
  assert.equal(result.events.at(-1)!.type, "RUN_ERROR");
});

test("A connection that keeps dropping is asked again ten times, and then the run says the connection dropped, as before", async () => {
  const result = await runOn(
    "openai",
    always({ text: "Half an answer that never arrives", cut: true }),
  );
  assert.equal(
    result.requests.length,
    RETRIES + 1,
    "the first ask and ten more",
  );
  assert.equal(custom(result.events, "openbot.reconnecting").length, RETRIES);
  const error = result.events.at(-1) as {
    type: string;
    message: string;
    code?: string;
  };
  assert.equal(error.type, "RUN_ERROR");
  assert.equal(error.code, "OPENBOT_MODEL_REFUSED");
  assert.match(
    error.message,
    /^Connection dropped \((ECONNRESET|terminated|other side closed|UND_ERR_SOCKET)\) before your model provider finished answering\.$/,
  );
  assert.equal(
    result.events.filter((event) => event.type === "RUN_ERROR").length,
    1,
  );
});

test("A run the server retries itself (openbotSendOnce) is asked once, as before", async () => {
  const fake = await fakeProvider(
    always({ text: "Half an answer that never arrives", cut: true }),
  );
  try {
    const result = await withEngine(
      { env: envFor("openai", fake.base) },
      (base) =>
        run(base, conversation({ forwardedProps: { openbotSendOnce: true } })),
    );
    assert.equal(fake.requests.length, 1);
    assert.equal(result.events.at(-1)!.type, "RUN_ERROR");
    assert.equal(custom(result.events, "openbot.reconnecting").length, 0);
  } finally {
    await fake.close();
  }
});
