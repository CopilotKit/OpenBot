import { describe, expect, test } from "bun:test";
import fixtures from "../fixtures/provider-answers.json";
import {
  askedWaitMs,
  passingFailure,
  RETRIES,
  Retries,
  sortModelFailure,
  sortProviderAnswer,
  triesFor,
} from "../model-retry";

/*
 * The one retry policy, held to real provider answers. Every reader of model-retry.json gives each
 * answer in fixtures/provider-answers.json the same class: this file for TypeScript (the built-in
 * Bot, the LangGraph TypeScript engine, the model gateway), agent-langgraph-agui's
 * test_shared_retry_policy.py for Python. A wrong class here is a run that fails when it could have
 * waited, or a run that hammers a provider that will never say yes.
 */

type Fixture = (typeof fixtures.answers)[number];
const NOW = () => Date.parse("2026-12-09T12:00:00Z");

function withoutUndefined<T extends object>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** The answer as the AI SDK throws it under a built-in Bot: `APICallError`. */
function aiSdkError(answer: Fixture): Error {
  return Object.assign(new Error("Too Many Requests"), {
    name: "AI_APICallError",
    statusCode: answer.status,
    responseHeaders: answer.headers,
    responseBody: answer.body,
    isRetryable: true,
  });
}

/** The answer as OpenAI's and Anthropic's JS SDKs throw it under the LangGraph engine: `APIError`. */
function vendorSdkError(answer: Fixture): Error {
  let body: unknown = answer.body;
  try {
    body = JSON.parse(answer.body);
  } catch {
    // A plain-text body stays text.
  }
  const error = Object.assign(new Error(`${answer.status} ${answer.body}`), {
    status: answer.status,
    headers: new Headers(answer.headers as Record<string, string>),
    error: body,
  });
  return error;
}

describe("every provider answer we have met is sorted the same way", () => {
  for (const answer of fixtures.answers) {
    test(answer.name, () => {
      const expected = withoutUndefined(answer.expect);
      expect(
        sortProviderAnswer(
          { status: answer.status, headers: answer.headers, text: answer.body },
          NOW,
        ),
      ).toEqual(expected as never);
      // The same answer, as each SDK throws it.
      expect(sortModelFailure(aiSdkError(answer), NOW)).toEqual(
        expected as never,
      );
      expect(sortModelFailure(vendorSdkError(answer), NOW)).toEqual(
        expected as never,
      );
    });
  }
});

describe("the connection itself", () => {
  test("Bun's own idle timer on a call that never got an answer is a stall, asked again once", () => {
    /*
     * What Bun 1.4's fetch throws when a server sends nothing for its idle limit (five minutes unless
     * `BUN_CONFIG_HTTP_IDLE_TIMEOUT` says otherwise): a DOMException named TimeoutError, code 23,
     * "The operation timed out." (read from a fetch to a server that never answers, with the
     * `timeout` option; this repository's test preload replaces fetch, so it is built here). Found
     * on OpenBot Cloud as "[BuiltInAgent] The model call failed: TimeoutError: The operation timed
     * out." on Gemini, five minutes into a call, and never asked again.
     */
    const thrown = new DOMException("The operation timed out.", "TimeoutError");
    expect(
      sortModelFailure(new Error("The model call failed", { cause: thrown })),
    ).toEqual({
      class: "temporary",
      kind: "stalled",
    });
    expect(triesFor("stalled")).toBe(1);
  });

  test("a stop the caller asked for is never asked again", () => {
    const stop = new DOMException("The operation was aborted.", "AbortError");
    expect(passingFailure(stop)).toBeUndefined();
  });

  test("a connection reset part way through is asked again", () => {
    const reset = Object.assign(new TypeError("terminated"), {
      cause: Object.assign(new Error("read ECONNRESET"), {
        code: "ECONNRESET",
      }),
    });
    expect(passingFailure(reset)).toEqual({ kind: "dropped" });
  });

  test("an address that does not resolve is the person's to fix, not a moment to wait out", () => {
    const missing = Object.assign(new Error("getaddrinfo ENOTFOUND"), {
      code: "ENOTFOUND",
    });
    expect(passingFailure(missing)).toBeUndefined();
  });

  test("Anthropic's overloaded error part way through a stream, with no status", () => {
    const streamed = {
      type: "error",
      error: { type: "overloaded_error", message: "Overloaded" },
    };
    expect(sortModelFailure(streamed)).toEqual({
      class: "temporary",
      kind: "server",
    });
  });

  /*
   * OpenAI's Responses API says a failure part way through an answer as an `error` event whose code
   * sits on the event itself, and the AI SDK hands that event on as the error, as it is (seen 18 Dec
   * 2026 under the built-in Bot: read as no kind at all, never asked again). A server error passes;
   * the same event saying the account is out of credit is the person's to fix.
   */
  test("OpenAI Responses' server error part way through a stream, with no status", () => {
    const streamed = {
      type: "error",
      sequence_number: 8,
      code: "server_error",
      message:
        "The server had an error processing your request. Sorry about that! You can retry your request.",
      param: null,
    };
    expect(sortModelFailure(streamed)).toEqual({
      class: "temporary",
      kind: "server",
    });
    expect(
      sortModelFailure({
        type: "error",
        sequence_number: 8,
        code: "insufficient_quota",
        message:
          "You exceeded your current quota, please check your plan and billing details.",
        param: null,
      }).class,
    ).toBe("needs_person");
  });

  test("an error part way through a stream that gives its status as its code, in each provider's shape", () => {
    const passing = [
      // Google's error object, as the AI SDK's OpenAI-compatible adapter keeps it (`status` dropped).
      {
        message: "The model is overloaded. Please try again later.",
        code: 503,
      },
      // The same, whole, as OpenAI's Node SDK throws it from a stream: no status of its own.
      {
        status: undefined,
        error: {
          code: 503,
          message: "The model is overloaded. Please try again later.",
          status: "UNAVAILABLE",
        },
      },
      // OpenRouter's.
      { error: { code: 502, message: "Provider returned error" } },
      // LiteLLM's proxy: the status as a string, the type as the word None.
      {
        error: {
          message: "litellm.InternalServerError: upstream connect error",
          type: "None",
          param: "None",
          code: "500",
        },
      },
      // As the AI SDK's runtime throws a stream's error part.
      new Error(
        'AI SDK stream error: {"message":"Internal error encountered.","code":500}',
      ),
    ];
    for (const failure of passing)
      expect(sortModelFailure(failure).class).toBe("temporary");
    expect(
      sortModelFailure({
        message: "Resource has been exhausted (e.g. check quota).",
        code: 429,
      }),
    ).toMatchObject({ class: "temporary", kind: "throttled" });
    // A request the provider can't serve is the same the next time.
    expect(
      sortModelFailure({
        message: "Request contains an invalid argument.",
        code: 400,
      }).class,
    ).not.toBe("temporary");
  });
});

describe("the numbers are Claude Code's", () => {
  test("a rate limit is asked again ten times, as every other passing failure", () => {
    expect(RETRIES).toBe(10);
    expect(triesFor("throttled")).toBe(10);
    const tries = new Retries("attended", () => 0.5);
    const waits: number[] = [];
    for (;;) {
      const next = tries.next({ kind: "throttled" });
      if (!next) break;
      waits.push(next.waitMs);
      expect(next.attempts).toBe(10);
    }
    // From half a second, doubling, never more than 32 seconds apart.
    expect(waits).toEqual([
      500, 1000, 2000, 4000, 8000, 16000, 32000, 32000, 32000, 32000,
    ]);
  });

  test("the wait the provider asks for is kept to; a person watching is told of one over a minute", () => {
    const attended = new Retries("attended");
    expect(attended.next({ kind: "throttled", askedMs: 45_000 })?.waitMs).toBe(
      45_000,
    );
    expect(
      attended.next({ kind: "throttled", askedMs: 90_000 }),
    ).toBeUndefined();
  });

  test("a wait of zero is no wait asked for: the call backs off, never asks again at once", () => {
    /*
     * FOUND IN THE END-TO-END RUN, 2026-12-10: Google's per-minute token limit answers
     * `"retryDelay": "0s"`, and ten tries went in about a second. OpenAI's SDK keeps to a
     * retry-after only above zero (openai-node, `retryRequest`), and backs off otherwise.
     */
    const tries = new Retries("attended", () => 0.5);
    expect(tries.next({ kind: "throttled", askedMs: 0 })?.waitMs).toBe(500);
    expect(tries.next({ kind: "throttled", askedMs: 0 })?.waitMs).toBe(1000);
  });

  test("a run nobody watches waits out a longer one, up to five minutes", () => {
    const unattended = new Retries("unattended");
    expect(
      unattended.next({ kind: "throttled", askedMs: 90_000 })?.waitMs,
    ).toBe(90_000);
    expect(
      unattended.next({ kind: "throttled", askedMs: 301_000 }),
    ).toBeUndefined();
  });

  test("a provider's wait is read from its headers and from its words", () => {
    expect(askedWaitMs({ "retry-after": "12" }, "")).toBe(12_000);
    expect(askedWaitMs(new Headers({ "retry-after-ms": "250" }), "")).toBe(250);
    expect(askedWaitMs({}, "Please retry in 326.436226ms.")).toBe(327);
    expect(askedWaitMs({}, "Please try again in 7m12s.")).toBe(432_000);
    expect(
      askedWaitMs({}, "please slow down and try again after 2 seconds."),
    ).toBe(2000);
  });
});
