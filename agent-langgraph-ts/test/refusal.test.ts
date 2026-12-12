/**
 * A MODEL THAT DECLINES ENDS THE RUN SAYING WHY. Found on OpenBot Cloud, 10 Dec 2026: a long thread on
 * Claude Opus 5.5 was refused three times in a row by Anthropic's streaming classifiers, and each run
 * ended "Claude declined to answer this request." with the category and the explanation Anthropic
 * sent thrown away, so the server could neither say why nor choose the model Anthropic recommends
 * for trying again.
 *
 * Every answer comes from aimock. A refusal before any output and a content filter are aimock's
 * own `refusal` and `content-filter` faults, which it writes as each API does (the shapes in
 * https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/handle-streaming-refusals
 * and https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback, OpenAI's
 * `finish_reason: "content_filter"` and the Responses API's incomplete answer). A refusal after
 * words, one with no category, an error answer with its request id, and OpenBot's model gateway's
 * own error for a refusal it saw (which a Bot that knows nothing of refusals fails on) are aimock
 * raw answers: those events exactly are what is under test. Each is read by the real vendor SDK
 * under LangChain, through the real AG-UI endpoint.
 *
 * Every one ends in one RUN_ERROR with category "refusal" and the provider's category, explanation
 * and model in its metadata, after ONE model request: the same request is refused again, so this
 * engine never asks again itself (the server's run-level recovery does, without the refused answer).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type Fixture,
  type FixtureResponse,
  LLMock,
  type RawResponse,
  type SentRequest,
} from "@copilotkit/aimock";
import { OPENINGS } from "./fake-provider.ts";
import { conversation, run, withEngine } from "./helpers.ts";

const CYBER = {
  type: "refusal",
  category: "cyber",
  explanation: "This request was declined because it could enable cyber harm.",
};

type Wire = RawResponse["raw"]["wire"];

/** The wire a request came in on, by the end of its path. */
function wireOf(request: SentRequest | undefined): Wire {
  const path = request?.path.split("?")[0] ?? "";
  if (/\/v1\/messages$/.test(path)) return "anthropic";
  if (/\/responses$/.test(path)) return "openai-responses";
  return "openai-chat";
}

/** The model a request named. */
const modelOf = (request: SentRequest | undefined) =>
  String((request?.body as { model?: unknown } | undefined)?.model ?? "");

/** aimock answering every request with `answer` (a fixture's response, misbehavior and so on). */
async function serve(answer: Omit<Fixture, "match">) {
  // The refusal and content-filter faults are aimock's misbehavior, which a server turns on.
  const mock = new LLMock({
    port: 0,
    host: "127.0.0.1",
    strict: true,
    enableMisbehavior: true,
  });
  mock.addFixture({ match: { predicate: () => true }, ...answer });
  const base = await mock.start();
  return {
    base: base.replace(/\/$/, ""),
    requests: () => mock.getRequests(),
    close: () => mock.stop(),
  };
}

/** Anthropic's stream for a refusal after `text`, raw: aimock's own refusal says no words first. */
function anthropicRefusal(
  model: string,
  text: string | undefined,
  details: unknown,
): Record<string, unknown>[] {
  const start = OPENINGS.anthropic.message_start as {
    message: Record<string, unknown>;
  };
  return [
    { ...start, message: { ...start.message, model } },
    ...(text
      ? [
          {
            type: "content_block_start",
            index: 0,
            content_block: { type: "text", text: "" },
          },
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text },
          },
          { type: "content_block_stop", index: 0 },
        ]
      : []),
    {
      type: "message_delta",
      delta: {
        stop_reason: "refusal",
        stop_sequence: null,
        stop_details: details,
      },
      usage: { output_tokens: text ? 4 : 0 },
    },
    { type: "message_stop" },
  ];
}

const GATEWAY_WORDS =
  "Claude declined to answer this request. [openbot_model_declined category=cyber model=claude-opus-5-5] This request was declined because it could enable cyber harm.";

type RunError = {
  type: string;
  message: string;
  code?: string;
  metadata?: Record<string, string>;
};

async function declinedRun(
  provider: "anthropic" | "openai-chat" | "openai-responses",
  answer: Omit<Fixture, "match">,
): Promise<{ error: RunError; requests: number; model: string }> {
  const fake = await serve(answer);
  try {
    const env =
      provider === "anthropic"
        ? {
            BOT_PROVIDER: "anthropic",
            ANTHROPIC_API_KEY: "sk-ant-test",
            ANTHROPIC_BASE_URL: fake.base,
          }
        : {
            BOT_PROVIDER: "openai",
            OPENAI_API_KEY: "sk-test",
            OPENAI_BASE_URL: `${fake.base}/v1`,
            // The default model takes the Responses API; an operator's `chat` sends Chat Completions.
            ...(provider === "openai-chat"
              ? { COPILOTKIT_OPENAI_API: "chat" }
              : {}),
          };
    // Not `openbotSendOnce`: this engine's own per-call retry is on, and must not ask again.
    const result = await withEngine({ env }, (base) =>
      run(base, conversation()),
    );
    const errors = result.events.filter((event) => event.type === "RUN_ERROR");
    assert.equal(errors.length, 1, "one RUN_ERROR");
    assert.equal(result.events.at(-1)?.type, "RUN_ERROR", "and it is the end");
    const requests = fake.requests();
    return {
      error: errors[0] as unknown as RunError,
      requests: requests.length,
      model: String(
        (requests[0]?.requestBody as { model?: unknown } | undefined)?.model,
      ),
    };
  } finally {
    await fake.close();
  }
}

/** A raw answer on the wire the request came in on, built from the request. */
const raw =
  (
    build: (
      request: SentRequest | undefined,
    ) => Omit<RawResponse["raw"], "wire">,
  ) =>
  (_req: unknown, request?: SentRequest): FixtureResponse => ({
    raw: { wire: wireOf(request), ...build(request) },
  });

test("Claude declines before any output: the category, the explanation and the model are kept", async () => {
  const { error, requests, model } = await declinedRun("anthropic", {
    response: { content: "" },
    misbehavior: {
      faults: [
        { fault: "refusal", category: "cyber", message: CYBER.explanation },
      ],
    },
  });
  assert.equal(requests, 1, "never asked again by this engine");
  assert.equal(error.code, "OPENBOT_MODEL_REFUSED");
  assert.equal(error.metadata?.errorCategory, "refusal");
  assert.equal(error.metadata?.refusalCategory, "cyber");
  assert.equal(error.metadata?.refusalExplanation, CYBER.explanation);
  assert.ok(model, "the model the engine asked");
  assert.equal(error.metadata?.refusalModel, model);
  assert.match(error.message, /^Claude declined to answer this request\./);
});

test("Claude declines part way: the partial answer is not the reason, the decline is", async () => {
  const { error, requests } = await declinedRun("anthropic", {
    response: raw((request) => ({
      events: anthropicRefusal(modelOf(request), "Hello..", CYBER),
    })),
  });
  assert.equal(requests, 1);
  assert.equal(error.metadata?.errorCategory, "refusal");
  assert.equal(error.metadata?.refusalCategory, "cyber");
  assert.doesNotMatch(error.message, /Hello\.\./);
});

test("Claude declines with no named category: still a refusal, nothing invented", async () => {
  const { error } = await declinedRun("anthropic", {
    response: raw((request) => ({
      events: anthropicRefusal(modelOf(request), undefined, {
        type: "refusal",
        category: null,
        explanation: null,
      }),
    })),
  });
  assert.equal(error.metadata?.errorCategory, "refusal");
  assert.equal(error.metadata?.refusalCategory, undefined);
  assert.equal(error.metadata?.refusalExplanation, undefined);
});

test("OpenBot's model gateway saying Claude declined is read as the refusal, never asked again", async () => {
  const { error, requests } = await declinedRun("anthropic", {
    response: raw((request) => ({
      events: [
        // The answer as far as the provider sent it, then the gateway's error event.
        ...anthropicRefusal(modelOf(request), "Hello..", CYBER),
        {
          type: "error",
          error: { type: "refusal_error", message: GATEWAY_WORDS },
        },
      ],
    })),
  });
  assert.equal(requests, 1);
  assert.equal(error.metadata?.errorCategory, "refusal");
  assert.equal(error.metadata?.refusalCategory, "cyber");
  assert.equal(error.metadata?.refusalModel, "claude-opus-5-5");
  assert.equal(error.metadata?.refusalExplanation, CYBER.explanation);
});

test("OpenAI's content filter stopping a Chat Completions answer is a refusal", async () => {
  const { error, requests } = await declinedRun("openai-chat", {
    response: { content: "Here is" },
    misbehavior: { faults: [{ fault: "content-filter" }] },
  });
  assert.equal(requests, 1);
  assert.equal(error.metadata?.errorCategory, "refusal");
  assert.equal(error.metadata?.refusalCategory, "content_filter");
});

test("OpenAI's content filter leaving a Responses answer incomplete is a refusal", async () => {
  const { error, requests } = await declinedRun("openai-responses", {
    response: { content: "Here is" },
    misbehavior: { faults: [{ fault: "content-filter" }] },
  });
  assert.equal(requests, 1);
  assert.equal(error.metadata?.errorCategory, "refusal");
  assert.equal(error.metadata?.refusalCategory, "content_filter");
});

test("OpenBot's model gateway saying OpenAI's filter declined is read as the refusal", async () => {
  const { error, requests } = await declinedRun("openai-chat", {
    response: raw(() => ({
      done: false,
      events: [
        {
          error: {
            message:
              "The model declined to answer this request. [openbot_model_declined category=content_filter model=gpt-5.5]",
            type: "invalid_request_error",
            param: null,
            code: "openbot_model_declined",
          },
        },
      ],
    })),
  });
  assert.equal(requests, 1);
  assert.equal(error.metadata?.errorCategory, "refusal");
  assert.equal(error.metadata?.refusalCategory, "content_filter");
  assert.equal(error.metadata?.refusalModel, "gpt-5.5");
});

/*
 * A PROVIDER'S REFUSAL SENT AS AN ERROR. FOUND ON STAGING, 12 DEC 2026 (PX-51, run 7f01396a): a
 * ChatGPT plan answered HTTP 400 "Invalid prompt: your prompt was flagged as potentially violating
 * our usage policy", this engine relayed it as a request it could not make (`invalid_request`), the
 * server never tried again, and the person read that the run was interrupted. Staging's logs kept
 * only the message: no type, no code, no request id, and nothing said whether it came as the
 * answer's status or as an event inside its stream. The provider table's refusal shapes read it now
 * (`refusalInError`), and the failed call is logged in the one shape every engine and the gateway
 * write (shared/model-call-log.ts).
 */
const FLAGGED =
  "Invalid prompt: your prompt was flagged as potentially violating our usage policy. Please try again with a different prompt: https://platform.openai.com/docs/guides/reasoning#advice-on-prompting";

/** A run on OpenAI's default wire: its RUN_ERROR (if any), its requests, and the engine's log lines. */
async function loggedRun(answer: Omit<Fixture, "match">) {
  const fake = await serve(answer);
  const lines: string[] = [];
  const keep = (...said: unknown[]) =>
    void lines.push(said.map(String).join(" "));
  try {
    const result = await withEngine(
      {
        env: {
          BOT_PROVIDER: "openai",
          OPENAI_API_KEY: "sk-test",
          OPENAI_BASE_URL: `${fake.base}/v1`,
        },
        log: { warn: keep, error: keep },
      },
      (base) => run(base, conversation()),
    );
    const error = result.events.find((event) => event.type === "RUN_ERROR") as
      | RunError
      | undefined;
    const failed = lines
      .filter((line) => line.startsWith('{"type":"model-call-failed"'))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    return { error, failed, requests: fake.requests().length };
  } finally {
    await fake.close();
  }
}

test("OpenAI's 400 that flags a prompt (PX-51) is a refusal, logged with its status, type, code and request id", async () => {
  const { error, failed, requests } = await loggedRun({
    response: raw(() => ({
      status: 400,
      headers: { "x-request-id": "req_px51" },
      json: {
        error: {
          message: FLAGGED,
          type: "invalid_request_error",
          param: null,
          code: "invalid_prompt",
        },
      },
    })),
  });
  assert.equal(
    requests,
    1,
    "never asked again here: the server's carry-on tries once more",
  );
  assert.equal(error?.metadata?.errorCategory, "refusal");
  assert.equal(error?.metadata?.refusalCategory, "usage_policy");
  assert.equal(failed.length, 1);
  assert.deepEqual(
    {
      at: failed[0]?.at,
      status: failed[0]?.status,
      errorType: failed[0]?.errorType,
      errorCode: failed[0]?.errorCode,
      requestId: failed[0]?.requestId,
      refusal: failed[0]?.refusal,
    },
    {
      at: "status",
      status: 400,
      errorType: "invalid_request_error",
      errorCode: "invalid_prompt",
      requestId: "req_px51",
      refusal: "usage_policy",
    },
  );
});

test("the same refusal as an error event inside an open stream is a refusal too, logged as read in the stream", async () => {
  const { error, failed, requests } = await loggedRun({
    response: raw(() => ({
      events: [
        {
          type: "error",
          sequence_number: 0,
          code: "invalid_prompt",
          message: FLAGGED,
          param: null,
        },
      ],
    })),
  });
  assert.equal(requests, 1);
  assert.equal(error?.metadata?.errorCategory, "refusal");
  assert.equal(failed.length, 1);
  assert.equal(failed[0]?.at, "stream");
  assert.equal(failed[0]?.status, undefined);
  assert.equal(failed[0]?.errorCode, "invalid_prompt");
  assert.equal(failed[0]?.refusal, "usage_policy");
});

test("a call that answers logs no failure", async () => {
  const { error, failed } = await loggedRun({ response: { content: "Done." } });
  assert.equal(error, undefined);
  assert.deepEqual(failed, []);
});
