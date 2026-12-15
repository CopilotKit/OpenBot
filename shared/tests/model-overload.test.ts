import { describe, expect, test } from "bun:test";
import fixtures from "../fixtures/provider-answers.json";
import {
  asksAgainOnOverload,
  CALL_HEADER,
  callPriorityOf,
  isOverloadedAnswer,
  isOverloadedFailure,
  isOverloadedStreamError,
  OVERLOADS_BEFORE_FALLBACK,
  OverloadStreak,
} from "../model-overload";

/*
 * A provider at capacity, read the same way from every real answer we have met: the gateway reads
 * the answer, every engine reads the error its SDK threw. The Python twin reads the same fixtures
 * (agent-langgraph-agui/tests/test_shared_retry_policy.py). An answer read as an overload when it is
 * a limit moves a person's run to another model for nothing; one missed leaves a run asking a full
 * provider ten times while a fallback sat idle.
 */

type Fixture = (typeof fixtures.answers)[number] & { overloaded?: boolean };

function aiSdkError(answer: Fixture): Error {
  return Object.assign(new Error("Server error"), {
    name: "AI_APICallError",
    statusCode: answer.status,
    responseHeaders: answer.headers,
    responseBody: answer.body,
    isRetryable: true,
  });
}

function vendorSdkError(answer: Fixture): Error {
  let body: unknown = answer.body;
  try {
    body = JSON.parse(answer.body);
  } catch {
    // A plain-text body stays text.
  }
  return Object.assign(new Error(`${answer.status} ${answer.body}`), {
    status: answer.status,
    headers: new Headers(answer.headers as Record<string, string>),
    error: body,
  });
}

describe("which provider answers are an overload", () => {
  for (const answer of fixtures.answers as Fixture[]) {
    const overloaded = answer.overloaded === true;
    test(`${answer.name}: ${overloaded ? "an overload" : "not an overload"}`, () => {
      expect(
        isOverloadedAnswer({ status: answer.status, text: answer.body }),
      ).toBe(overloaded);
      expect(isOverloadedFailure(aiSdkError(answer))).toBe(overloaded);
      expect(isOverloadedFailure(vendorSdkError(answer))).toBe(overloaded);
    });
  }

  test("an overload sent part way through a stream that began with a 200", () => {
    // What Anthropic sends after a 200, and how the AI SDK's runtime throws it.
    const event =
      'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n';
    expect(isOverloadedStreamError(event)).toBe(true);
    expect(
      isOverloadedFailure({
        type: "error",
        error: { type: "overloaded_error", message: "Overloaded" },
      }),
    ).toBe(true);
    // The model's own words about load are not an error event.
    expect(
      isOverloadedStreamError(
        'data: {"type":"content_block_delta","delta":{"text":"the servers were overloaded"}}',
      ),
    ).toBe(false);
  });

  test("a 429 that says the provider is busy is a limit, never an overload", () => {
    expect(
      isOverloadedAnswer({
        status: 429,
        text: "Too many requests: the model is overloaded with requests from your organization",
      }),
    ).toBe(false);
  });
});

describe("whose call gives up on an overload", () => {
  test("the person's call is asked again; a background one gives up at once", () => {
    expect(asksAgainOnOverload("foreground", 0)).toBe(true);
    expect(asksAgainOnOverload("foreground", 9)).toBe(true);
    expect(asksAgainOnOverload("background", 0)).toBe(false);
  });

  test("a call says it is background in its headers, and is the person's otherwise", () => {
    expect(callPriorityOf(new Headers({ [CALL_HEADER]: "background" }))).toBe(
      "background",
    );
    expect(callPriorityOf({ "X-OpenBot-Call": "Background" })).toBe(
      "background",
    );
    expect(callPriorityOf(new Headers())).toBe("foreground");
    expect(callPriorityOf({ [CALL_HEADER]: "anything else" })).toBe(
      "foreground",
    );
  });
});

describe("overloads in a row", () => {
  test("three in a row are due a fallback; one that came through starts the count again", () => {
    expect(OVERLOADS_BEFORE_FALLBACK).toBe(3);
    const streak = new OverloadStreak();
    expect(streak.saw(true)).toBe(false);
    expect(streak.saw(true)).toBe(false);
    expect(streak.saw(false)).toBe(false);
    expect(streak.saw(true)).toBe(false);
    expect(streak.saw(true)).toBe(false);
    expect(streak.saw(true)).toBe(true);
    expect(streak.count).toBe(3);
  });
});
