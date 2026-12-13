/**
 * A MODEL THAT DECLINES ENDS THE RUN SAYING WHY. Found on OpenBot Cloud, 10 Dec 2026: a long thread on
 * Claude Opus 5.5 was refused three times in a row by Anthropic's streaming classifiers, and each run
 * ended "Claude declined to answer this request." with the category and the explanation Anthropic
 * sent thrown away, so the server could neither say why nor choose the model Anthropic recommends
 * for trying again.
 *
 * Each answer here is the provider's stream byte for byte as its API sends it (the shapes in
 * https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/handle-streaming-refusals
 * and https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback, and OpenAI's
 * `finish_reason: "content_filter"`), read by the real vendor SDK under LangChain, through the real
 * AG-UI endpoint. And OpenBot's model gateway's own error for a refusal it saw,
 * which a Bot that knows nothing of refusals fails on.
 *
 * Every one ends in one RUN_ERROR with category "refusal" and the provider's category, explanation
 * and model in its metadata, after ONE model request: the same request is refused again, so this
 * engine never asks again itself (the server's run-level recovery does, without the refused answer).
 */
import assert from "node:assert/strict";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { conversation, run, withEngine } from "./helpers.ts";

const named = (name: string, value: unknown) =>
  `event: ${name}\ndata: ${JSON.stringify(value)}\n\n`;
const data = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;

const CYBER = {
  type: "refusal",
  category: "cyber",
  explanation: "This request was declined because it could enable cyber harm.",
};

/** Anthropic's stream for a refusal, after `text` (none: before any output). */
function anthropicRefusal(
  model: string,
  text: string | undefined,
  details: unknown,
): string[] {
  const frames = [
    named("message_start", {
      type: "message_start",
      message: {
        id: "msg_01XFUDYJgAACzvnptvVoYEL",
        type: "message",
        role: "assistant",
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 412, output_tokens: 1 },
      },
    }),
  ];
  if (text) {
    frames.push(
      named("content_block_start", {
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "" },
      }),
      named("content_block_delta", {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text },
      }),
      named("content_block_stop", { type: "content_block_stop", index: 0 }),
    );
  }
  frames.push(
    named("message_delta", {
      type: "message_delta",
      delta: {
        stop_reason: "refusal",
        stop_sequence: null,
        stop_details: details,
      },
      usage: { output_tokens: text ? 4 : 0 },
    }),
    named("message_stop", { type: "message_stop" }),
  );
  return frames;
}

const GATEWAY_WORDS =
  "Claude declined to answer this request. [openbot_model_declined category=cyber model=claude-opus-5-5] This request was declined because it could enable cyber harm.";

type Answer = (body: Record<string, unknown>) => string[];

async function recorded(answer: Answer) {
  const requests: Record<string, unknown>[] = [];
  const server = createServer((request, response: ServerResponse) => {
    let raw = "";
    request.on("data", (piece) => {
      raw += piece;
    });
    request.on("end", () => {
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      requests.push(body);
      response.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
      });
      for (const frame of answer(body)) response.write(frame);
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

type RunError = {
  type: string;
  message: string;
  code?: string;
  metadata?: Record<string, string>;
};

async function declinedRun(
  provider: "anthropic" | "openai-chat" | "openai-responses",
  answer: Answer,
): Promise<{ error: RunError; requests: number }> {
  const fake = await recorded(answer);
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
    return {
      error: errors[0] as unknown as RunError,
      requests: fake.requests.length,
    };
  } finally {
    await fake.close();
  }
}

const anthropicModel = (body: Record<string, unknown>) =>
  String(body.model ?? "claude");

test("Claude declines before any output: the category, the explanation and the model are kept", async () => {
  let model = "";
  const { error, requests } = await declinedRun("anthropic", (body) => {
    model = anthropicModel(body);
    return anthropicRefusal(model, undefined, CYBER);
  });
  assert.equal(requests, 1, "never asked again by this engine");
  assert.equal(error.code, "OPENBOT_MODEL_REFUSED");
  assert.equal(error.metadata?.errorCategory, "refusal");
  assert.equal(error.metadata?.refusalCategory, "cyber");
  assert.equal(error.metadata?.refusalExplanation, CYBER.explanation);
  assert.equal(error.metadata?.refusalModel, model);
  assert.match(error.message, /^Claude declined to answer this request\./);
});

test("Claude declines part way: the partial answer is not the reason, the decline is", async () => {
  const { error, requests } = await declinedRun("anthropic", (body) =>
    anthropicRefusal(anthropicModel(body), "Hello..", CYBER),
  );
  assert.equal(requests, 1);
  assert.equal(error.metadata?.errorCategory, "refusal");
  assert.equal(error.metadata?.refusalCategory, "cyber");
  assert.doesNotMatch(error.message, /Hello\.\./);
});

test("Claude declines with no named category: still a refusal, nothing invented", async () => {
  const { error } = await declinedRun("anthropic", (body) =>
    anthropicRefusal(anthropicModel(body), undefined, {
      type: "refusal",
      category: null,
      explanation: null,
    }),
  );
  assert.equal(error.metadata?.errorCategory, "refusal");
  assert.equal(error.metadata?.refusalCategory, undefined);
  assert.equal(error.metadata?.refusalExplanation, undefined);
});

test("OpenBot's model gateway saying Claude declined is read as the refusal, never asked again", async () => {
  const { error, requests } = await declinedRun("anthropic", (body) => [
    // The answer as far as the provider sent it, then the gateway's error event.
    ...anthropicRefusal(anthropicModel(body), "Hello..", CYBER),
    named("error", {
      type: "error",
      error: { type: "refusal_error", message: GATEWAY_WORDS },
    }),
  ]);
  assert.equal(requests, 1);
  assert.equal(error.metadata?.errorCategory, "refusal");
  assert.equal(error.metadata?.refusalCategory, "cyber");
  assert.equal(error.metadata?.refusalModel, "claude-opus-5-5");
  assert.equal(error.metadata?.refusalExplanation, CYBER.explanation);
});

/** OpenAI's Chat Completions stream ending on its content filter, after `text`. */
function openAIFiltered(model: string, text: string): string[] {
  const base = {
    id: "chatcmpl-e2e",
    object: "chat.completion.chunk",
    created: 0,
    model,
  };
  return [
    data({
      ...base,
      choices: [
        {
          index: 0,
          delta: { role: "assistant", content: "" },
          finish_reason: null,
        },
      ],
    }),
    data({
      ...base,
      choices: [{ index: 0, delta: { content: text }, finish_reason: null }],
    }),
    data({
      ...base,
      choices: [{ index: 0, delta: {}, finish_reason: "content_filter" }],
    }),
    "data: [DONE]\n\n",
  ];
}

test("OpenAI's content filter stopping a Chat Completions answer is a refusal", async () => {
  const { error, requests } = await declinedRun("openai-chat", (body) =>
    openAIFiltered(String(body.model ?? "gpt"), "Here is"),
  );
  assert.equal(requests, 1);
  assert.equal(error.metadata?.errorCategory, "refusal");
  assert.equal(error.metadata?.refusalCategory, "content_filter");
});

/** The Responses API's stream for an answer its filter left incomplete, after `text`. */
function responsesFiltered(model: string, text: string): string[] {
  const shell = {
    id: "resp_e2e",
    object: "response",
    created_at: 0,
    model,
    output: [] as unknown[],
    parallel_tool_calls: true,
    tool_choice: "auto",
    tools: [],
  };
  const item = {
    id: "msg_e2e",
    type: "message",
    role: "assistant",
    status: "incomplete",
    content: [{ type: "output_text", text, annotations: [] }],
  };
  return [
    named("response.created", {
      type: "response.created",
      sequence_number: 0,
      response: { ...shell, status: "in_progress" },
    }),
    named("response.output_item.added", {
      type: "response.output_item.added",
      sequence_number: 1,
      output_index: 0,
      item: { ...item, status: "in_progress", content: [] },
    }),
    named("response.output_text.delta", {
      type: "response.output_text.delta",
      sequence_number: 2,
      output_index: 0,
      item_id: "msg_e2e",
      content_index: 0,
      delta: text,
    }),
    named("response.incomplete", {
      type: "response.incomplete",
      sequence_number: 3,
      response: {
        ...shell,
        status: "incomplete",
        incomplete_details: { reason: "content_filter" },
        output: [item],
        usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
      },
    }),
  ];
}

test("OpenAI's content filter leaving a Responses answer incomplete is a refusal", async () => {
  const { error, requests } = await declinedRun("openai-responses", (body) =>
    responsesFiltered(String(body.model ?? "gpt"), "Here is"),
  );
  assert.equal(requests, 1);
  assert.equal(error.metadata?.errorCategory, "refusal");
  assert.equal(error.metadata?.refusalCategory, "content_filter");
});

test("OpenBot's model gateway saying OpenAI's filter declined is read as the refusal", async () => {
  const { error, requests } = await declinedRun("openai-chat", () => [
    data({
      error: {
        message:
          "The model declined to answer this request. [openbot_model_declined category=content_filter model=gpt-5.5]",
        type: "invalid_request_error",
        param: null,
        code: "openbot_model_declined",
      },
    }),
  ]);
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

/** A fake OpenAI endpoint answering every request with `status`, `headers` and `body`. */
async function answering(
  status: number,
  headers: Record<string, string>,
  body: string,
) {
  let requests = 0;
  const server = createServer((request, response: ServerResponse) => {
    request.resume();
    request.on("end", () => {
      requests += 1;
      response.writeHead(status, headers);
      response.end(body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    requests: () => requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** A run on that endpoint: its RUN_ERROR (if any), its requests, and the engine's log lines. */
async function loggedRun(fake: Awaited<ReturnType<typeof answering>>) {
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
    return { error, failed, requests: fake.requests() };
  } finally {
    await fake.close();
  }
}

test("OpenAI's 400 that flags a prompt (PX-51) is a refusal, logged with its status, type, code and request id", async () => {
  const fake = await answering(
    400,
    { "content-type": "application/json", "x-request-id": "req_px51" },
    JSON.stringify({
      error: {
        message: FLAGGED,
        type: "invalid_request_error",
        param: null,
        code: "invalid_prompt",
      },
    }),
  );
  const { error, failed, requests } = await loggedRun(fake);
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
  const fake = await answering(
    200,
    { "content-type": "text/event-stream" },
    named("error", {
      type: "error",
      sequence_number: 0,
      code: "invalid_prompt",
      message: FLAGGED,
      param: null,
    }),
  );
  const { error, failed, requests } = await loggedRun(fake);
  assert.equal(requests, 1);
  assert.equal(error?.metadata?.errorCategory, "refusal");
  assert.equal(failed.length, 1);
  assert.equal(failed[0]?.at, "stream");
  assert.equal(failed[0]?.status, undefined);
  assert.equal(failed[0]?.errorCode, "invalid_prompt");
  assert.equal(failed[0]?.refusal, "usage_policy");
});

test("a call that answers logs no failure", async () => {
  const fake = await answering(
    200,
    { "content-type": "text/event-stream" },
    responsesAnswer("Done."),
  );
  const { error, failed } = await loggedRun(fake);
  assert.equal(error, undefined);
  assert.deepEqual(failed, []);
});

/** The Responses API's stream for a short answer. */
function responsesAnswer(text: string): string {
  const shell = {
    id: "resp_ok",
    object: "response",
    created_at: 0,
    model: "gpt-6.1-sol",
    output: [] as unknown[],
    parallel_tool_calls: true,
    tool_choice: "auto",
    tools: [],
  };
  const item = {
    id: "msg_ok",
    type: "message",
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text, annotations: [] }],
  };
  return [
    named("response.created", {
      type: "response.created",
      sequence_number: 0,
      response: { ...shell, status: "in_progress" },
    }),
    named("response.output_item.added", {
      type: "response.output_item.added",
      sequence_number: 1,
      output_index: 0,
      item: { ...item, status: "in_progress", content: [] },
    }),
    named("response.output_text.delta", {
      type: "response.output_text.delta",
      sequence_number: 2,
      output_index: 0,
      item_id: "msg_ok",
      content_index: 0,
      delta: text,
    }),
    named("response.output_item.done", {
      type: "response.output_item.done",
      sequence_number: 3,
      output_index: 0,
      item,
    }),
    named("response.completed", {
      type: "response.completed",
      sequence_number: 4,
      response: {
        ...shell,
        status: "completed",
        output: [item],
        usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
      },
    }),
  ].join("");
}
