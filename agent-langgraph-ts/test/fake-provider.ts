/**
 * A model provider on 127.0.0.1 that speaks each provider's real streaming wire format, records
 * every request body, and answers what a test scripts.
 *
 * The formats follow shared/harness_contract.py's `fake_provider` (which the Python harnesses are
 * tested against) and the providers' own documentation, with tool calls added:
 *  - OpenAI Chat Completions: `chat.completion.chunk` SSE, a call's id and name in its first delta
 *    and its arguments in later ones, `data: [DONE]`.
 *  - OpenAI Responses: `response.*` SSE events, a `function_call` output item.
 *  - Anthropic Messages: `message_start` ... `message_stop`, `tool_use` blocks with `input_json_delta`.
 *  - Gemini: `:streamGenerateContent?alt=sse`, `functionCall` parts.
 * An error answer is the status and the provider's own error body. A Gemini model, on either of
 * Google's wires, is held to Gemini's thought-signature rule and to the models Google has retired,
 * and refused as Google refuses (`geminiRefusal`).
 */
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

export type Call = {
  id: string;
  name: string;
  args: Record<string, unknown>;
  /** Gemini's `thoughtSignature` on the call's part. */
  signature?: string;
};
/**
 * Anthropic's thinking blocks, each before the step's text and calls, with its signature. Under
 * `display: "omitted"` or `"updates"` a reasoning block's text is empty; under `"updates"` a
 * progress update carries its summary.
 */
export type Thinking = { thinking: string; signature: string };
/**
 * A Responses API reasoning item, before the step's words and calls. Its `encrypted_content` is
 * sent only when the request asked for it (`include: ["reasoning.encrypted_content"]`), as OpenAI
 * sends it.
 */
export type Reasoning = { id: string; encrypted: string; summary?: string };
export type Turn =
  | {
      text?: string;
      calls?: Call[];
      stop?: string;
      thinking?: Thinking[];
      reasoning?: Reasoning[];
      /**
       * Responses API: a message marked `phase: "commentary"` (a line about the work, such as a
       * preamble before a call), after the reasoning and before the step's words and calls, as
       * OpenAI's models answer.
       */
      commentary?: string;
      /** Responses API: the `phase` the step's words (`text`) are marked with; none by default. */
      phase?: "commentary" | "final_answer";
      /**
       * The connection is reset part way (a TCP RST, so the engine's fetch reads `ECONNRESET`, as on
       * OpenBot Cloud when a provider's stream broke under a call): the stream is sent up to and
       * including the first frame that carries a call's arguments, or half its frames where there
       * is no call, and then the socket is reset. Nothing after it, not even the stream's end.
       */
      cut?: Cut;
      /**
       * Where the stream is cut, the provider's own error in its place, as its wire sends one part
       * way through an answer that began with a 200 (`streamedError` says how), and the stream ends
       * cleanly after it: an overload or a 5xx mid-answer rather than a reset. This is the frame's
       * payload as the provider sends it.
       */
      cutWith?: unknown;
      /**
       * Responses API: each call's arguments sent only on its `.done` events, with no deltas, and
       * `response.completed` with an empty `output`, as the ChatGPT plan's Codex backend answers with
       * several calls (TauricResearch/TradingAgents#1672, pydantic/pydantic-ai#9996).
       */
      argumentsOnlyOnDone?: boolean;
      /**
       * Anthropic: tool searches run on Anthropic's side before the step's words and calls, each a
       * `server_tool_use` block and its `tool_search_tool_result`, as Anthropic streams them.
       */
      serverSearches?: number;
      /**
       * Anthropic: the usage `message_start` and `message_delta` carry, in place of the defaults. A
       * call that ran server-side tools says one sampling's input on `message_start` and the sum of
       * every sampling on `message_delta` (staging, 12 Dec 2026: 6,708 and 14,025 for three searches).
       */
      usage?: {
        start?: Record<string, unknown>;
        delta?: Record<string, unknown>;
      };
    }
  /** An error answer, with the headers the provider sends beside it (`retry-after`). */
  | { status: number; body: unknown; headers?: Record<string, string> }
  /**
   * A 200 whose stream begins, says `text` if there is any, and then carries the provider's error
   * as its own wire sends one part way (`streamedError`).
   */
  | {
      streamError: unknown;
      text?: string;
      /**
       * Responses API: the event the failure is sent as. `error` by default; `response.failed` as
       * OpenAI sends a response that failed part way (a context too long, on OpenBot Cloud
       * 2026-12-15), its error under `response.error`.
       */
      streamEvent?: "error" | "response.failed";
    }
  /** No answer at all: not a header, not a byte, until the caller gives up and closes. */
  | { silent: true };
export type Recorded = {
  path: string;
  headers: IncomingMessage["headers"];
  body: Record<string, unknown>;
  /** The request body byte for byte, as it came off the wire. */
  raw: string;
  /** Gemini's refusal of the request, where the thought-signature rule refused it. */
  refused?: unknown;
};
export type Responder = (request: Recorded, index: number) => Turn;

export type FakeProvider = {
  base: string;
  requests: Recorded[];
  close: () => Promise<void>;
};

/** How a stream is cut part way (see `sse`). */
export type Cut = true | "after-first-call";

/** Where a cut stream stops: after the first frame with a call's arguments in it. */
const ARGUMENTS_FRAME =
  /function_call_arguments\.delta|input_json_delta|"arguments":"(?!")/;

/**
 * `cut`: `true` resets the socket after the first frame with a call's arguments in it;
 * `"after-first-call"` after the frames that finish the first call and begin the next one
 * (`afterFirstCall`, the last frame to send, as each wire's writer counts it).
 */
function sse(
  response: ServerResponse,
  frames: string[],
  cut?: Cut,
  afterFirstCall?: number,
  /** Sent where the stream is cut, and the stream ended cleanly, in place of a reset. */
  failure?: string,
) {
  response.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
  });
  const end = () => {
    if (failure !== undefined) {
      response.write(failure);
      response.end();
      return;
    }
    // Let what was sent reach the reader before the reset, which would throw away anything unsent.
    setTimeout(() => response.socket?.resetAndDestroy(), 50);
  };
  if (cut === "after-first-call") {
    if (afterFirstCall === undefined)
      throw new Error("This wire has no first call to cut after.");
    for (const frame of frames.slice(0, afterFirstCall + 1))
      response.write(frame);
    end();
    return;
  }
  if (cut) {
    const at = frames.findIndex((frame) => ARGUMENTS_FRAME.test(frame));
    const sent = frames.slice(
      0,
      at >= 0 ? at + 1 : Math.ceil(frames.length / 2),
    );
    for (const frame of sent) response.write(frame);
    end();
    return;
  }
  for (const frame of frames) response.write(frame);
  response.end();
}

const data = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
const named = (name: string, value: unknown) =>
  `event: ${name}\ndata: ${JSON.stringify(value)}\n\n`;

function chatCompletions(
  response: ServerResponse,
  body: Record<string, unknown>,
  turn: { text?: string; calls?: Call[]; cut?: Cut; cutWith?: unknown },
) {
  const model = String(body.model ?? "model");
  const base = {
    id: "chatcmpl-fake",
    object: "chat.completion.chunk",
    created: 0,
    model,
  };
  const frames: string[] = [];
  frames.push(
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
  );
  if (turn.text) {
    for (const piece of turn.text.match(/.{1,8}/gs) ?? []) {
      frames.push(
        data({
          ...base,
          choices: [
            { index: 0, delta: { content: piece }, finish_reason: null },
          ],
        }),
      );
    }
  }
  const calls = turn.calls ?? [];
  // Every call's head first, then their arguments interleaved: the parallel shape that broke one
  // tool slot in the Python integration.
  for (const [index, call] of calls.entries()) {
    frames.push(
      data({
        ...base,
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index,
                  id: call.id,
                  type: "function",
                  function: { name: call.name, arguments: "" },
                  // Gemini's OpenAI-compatible API: the thought signature on the call's delta.
                  ...(call.signature
                    ? {
                        extra_content: {
                          google: { thought_signature: call.signature },
                        },
                      }
                    : {}),
                },
              ],
            },
            finish_reason: null,
          },
        ],
      }),
    );
  }
  const pieces = calls.map(
    (call) => JSON.stringify(call.args).match(/.{1,5}/gs) ?? [],
  );
  for (
    let round = 0;
    round < Math.max(0, ...pieces.map((p) => p.length));
    round += 1
  ) {
    for (const [index, parts] of pieces.entries()) {
      if (parts[round] !== undefined)
        frames.push(
          data({
            ...base,
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    { index, function: { arguments: parts[round] } },
                  ],
                },
                finish_reason: null,
              },
            ],
          }),
        );
    }
  }
  frames.push(
    data({
      ...base,
      choices: [
        {
          index: 0,
          delta: {},
          finish_reason: calls.length ? "tool_calls" : "stop",
        },
      ],
    }),
  );
  frames.push(
    data({
      ...base,
      choices: [],
      usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
    }),
  );
  frames.push("data: [DONE]\n\n");
  sse(
    response,
    frames,
    turn.cut,
    undefined,
    turn.cutWith === undefined ? undefined : data(turn.cutWith),
  );
}

function responses(
  response: ServerResponse,
  body: Record<string, unknown>,
  turn: {
    text?: string;
    calls?: Call[];
    reasoning?: Reasoning[];
    commentary?: string;
    phase?: "commentary" | "final_answer";
    cut?: Cut;
    cutWith?: unknown;
    argumentsOnlyOnDone?: boolean;
  },
) {
  const model = String(body.model ?? "model");
  const output: Record<string, unknown>[] = [];
  const events: Record<string, unknown>[] = [];
  let afterFirstCall: number | undefined;
  const shell = {
    id: "resp_fake",
    object: "response",
    created_at: 0,
    model,
    parallel_tool_calls: true,
    tool_choice: "auto",
    tools: [],
  };
  events.push({
    type: "response.created",
    response: { ...shell, status: "in_progress", output: [] },
  });
  const encrypted =
    Array.isArray(body.include) &&
    body.include.includes("reasoning.encrypted_content");
  for (const reasoning of turn.reasoning ?? []) {
    const index = output.length;
    const summary = reasoning.summary
      ? [{ type: "summary_text", text: reasoning.summary }]
      : [];
    const item = {
      id: reasoning.id,
      type: "reasoning",
      summary,
      ...(encrypted ? { encrypted_content: reasoning.encrypted } : {}),
    };
    events.push({
      type: "response.output_item.added",
      output_index: index,
      item: { id: reasoning.id, type: "reasoning", summary: [] },
    });
    events.push({
      type: "response.output_item.done",
      output_index: index,
      item,
    });
    output.push(item);
  }
  const messages: { id: string; text: string; phase?: string }[] = [
    ...(turn.commentary
      ? [
          {
            id: "msg_fake_commentary",
            text: turn.commentary,
            phase: "commentary",
          },
        ]
      : []),
    ...(turn.text
      ? [
          {
            id: "msg_fake",
            text: turn.text,
            ...(turn.phase ? { phase: turn.phase } : {}),
          },
        ]
      : []),
  ];
  for (const message of messages) {
    const item = {
      id: message.id,
      type: "message",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text: message.text, annotations: [] }],
      ...(message.phase ? { phase: message.phase } : {}),
    };
    const index = output.length;
    events.push({
      type: "response.output_item.added",
      output_index: index,
      item: { ...item, status: "in_progress", content: [] },
    });
    events.push({
      type: "response.content_part.added",
      output_index: index,
      item_id: message.id,
      content_index: 0,
      part: { type: "output_text", text: "", annotations: [] },
    });
    events.push({
      type: "response.output_text.delta",
      output_index: index,
      item_id: message.id,
      content_index: 0,
      delta: message.text,
    });
    events.push({
      type: "response.output_text.done",
      output_index: index,
      item_id: message.id,
      content_index: 0,
      text: message.text,
    });
    events.push({
      type: "response.output_item.done",
      output_index: index,
      item,
    });
    output.push(item);
  }
  for (const call of turn.calls ?? []) {
    const index = output.length;
    const id = `fc_${call.id}`;
    const args = JSON.stringify(call.args);
    const item = {
      id,
      type: "function_call",
      status: "completed",
      call_id: call.id,
      name: call.name,
      arguments: args,
    };
    events.push({
      type: "response.output_item.added",
      output_index: index,
      item: { ...item, status: "in_progress", arguments: "" },
    });
    // In pieces, as OpenAI streams a call's arguments: a cut after the first is a call half written.
    if (!turn.argumentsOnlyOnDone)
      for (const piece of args.match(/.{1,12}/gs) ?? [""])
        events.push({
          type: "response.function_call_arguments.delta",
          output_index: index,
          item_id: id,
          delta: piece,
        });
    events.push({
      type: "response.function_call_arguments.done",
      output_index: index,
      item_id: id,
      arguments: args,
    });
    events.push({
      type: "response.output_item.done",
      output_index: index,
      item,
    });
    output.push(item);
    // Cut after the first call is done and the next one is added, before any of its arguments.
    if (afterFirstCall === undefined) afterFirstCall = events.length;
  }
  events.push({
    type: "response.completed",
    response: {
      ...shell,
      status: "completed",
      // The Codex backend's `response.completed` lists nothing: each item came on its own events.
      output: turn.argumentsOnlyOnDone ? [] : output,
      usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
    },
  });
  sse(
    response,
    events.map((event, index) =>
      named(String(event.type), { ...event, sequence_number: index }),
    ),
    turn.cut,
    afterFirstCall,
    // The Responses API's own `event: error` part way through an answer.
    turn.cutWith === undefined ? undefined : named("error", turn.cutWith),
  );
}

function anthropic(
  response: ServerResponse,
  body: Record<string, unknown>,
  turn: {
    text?: string;
    calls?: Call[];
    stop?: string;
    thinking?: Thinking[];
    cut?: Cut;
    cutWith?: unknown;
    serverSearches?: number;
    usage?: {
      start?: Record<string, unknown>;
      delta?: Record<string, unknown>;
    };
  },
) {
  const message = {
    id: "msg_fake",
    type: "message",
    role: "assistant",
    model: String(body.model ?? "claude"),
    stop_sequence: null,
  };
  const frames: string[] = [];
  frames.push(
    named("message_start", {
      type: "message_start",
      message: {
        ...message,
        content: [],
        stop_reason: null,
        usage: turn.usage?.start ?? { input_tokens: 3, output_tokens: 0 },
      },
    }),
  );
  let index = 0;
  // As Anthropic streams its own tool search: the call, then its result, each a whole block.
  for (let search = 0; search < (turn.serverSearches ?? 0); search += 1) {
    const id = `srvtoolu_fake_${search}`;
    frames.push(
      named("content_block_start", {
        type: "content_block_start",
        index,
        content_block: {
          type: "server_tool_use",
          id,
          name: "tool_search_tool_bm25",
          input: {},
        },
      }),
      named("content_block_delta", {
        type: "content_block_delta",
        index,
        delta: {
          type: "input_json_delta",
          partial_json: JSON.stringify({ query: `lookup ${search}` }),
        },
      }),
      named("content_block_stop", { type: "content_block_stop", index }),
    );
    index += 1;
    frames.push(
      named("content_block_start", {
        type: "content_block_start",
        index,
        content_block: {
          type: "tool_search_tool_result",
          tool_use_id: id,
          content: {
            type: "tool_search_tool_search_result",
            tool_references: [{ type: "tool_reference", tool_name: "lookup" }],
          },
        },
      }),
      named("content_block_stop", { type: "content_block_stop", index }),
    );
    index += 1;
  }
  // As Anthropic streams a thinking block: opened empty, its text as `thinking_delta` (one empty
  // delta for a block with none), then its `signature_delta`.
  for (const block of turn.thinking ?? []) {
    frames.push(
      named("content_block_start", {
        type: "content_block_start",
        index,
        content_block: { type: "thinking", thinking: "", signature: "" },
      }),
    );
    for (const piece of block.thinking.match(/.{1,12}/gs) ?? [""])
      frames.push(
        named("content_block_delta", {
          type: "content_block_delta",
          index,
          delta: { type: "thinking_delta", thinking: piece },
        }),
      );
    frames.push(
      named("content_block_delta", {
        type: "content_block_delta",
        index,
        delta: { type: "signature_delta", signature: block.signature },
      }),
    );
    frames.push(
      named("content_block_stop", { type: "content_block_stop", index }),
    );
    index += 1;
  }
  if (turn.text) {
    frames.push(
      named("content_block_start", {
        type: "content_block_start",
        index,
        content_block: { type: "text", text: "" },
      }),
    );
    for (const piece of turn.text.match(/.{1,8}/gs) ?? [])
      frames.push(
        named("content_block_delta", {
          type: "content_block_delta",
          index,
          delta: { type: "text_delta", text: piece },
        }),
      );
    frames.push(
      named("content_block_stop", { type: "content_block_stop", index }),
    );
    index += 1;
  }
  let afterFirstCall: number | undefined;
  for (const call of turn.calls ?? []) {
    frames.push(
      named("content_block_start", {
        type: "content_block_start",
        index,
        content_block: {
          type: "tool_use",
          id: call.id,
          name: call.name,
          input: {},
        },
      }),
    );
    for (const piece of JSON.stringify(call.args).match(/.{1,6}/gs) ?? [])
      frames.push(
        named("content_block_delta", {
          type: "content_block_delta",
          index,
          delta: { type: "input_json_delta", partial_json: piece },
        }),
      );
    frames.push(
      named("content_block_stop", { type: "content_block_stop", index }),
    );
    index += 1;
    // Cut after the first call's block stops and the next one starts with its first piece.
    if (afterFirstCall === undefined) afterFirstCall = frames.length + 1;
  }
  const stop = turn.stop ?? (turn.calls?.length ? "tool_use" : "end_turn");
  frames.push(
    named("message_delta", {
      type: "message_delta",
      delta: { stop_reason: stop, stop_sequence: null },
      usage: turn.usage?.delta ?? { output_tokens: 2 },
    }),
  );
  frames.push(named("message_stop", { type: "message_stop" }));
  sse(
    response,
    frames,
    turn.cut,
    afterFirstCall,
    // Anthropic's own `event: error` part way through a message (an `overloaded_error`).
    turn.cutWith === undefined ? undefined : named("error", turn.cutWith),
  );
}

function gemini(
  response: ServerResponse,
  turn: { text?: string; calls?: Call[]; stop?: string; cut?: Cut },
) {
  const frames: string[] = [];
  if (turn.text) {
    for (const piece of turn.text.match(/.{1,8}/gs) ?? [])
      frames.push(
        data({
          candidates: [
            { content: { role: "model", parts: [{ text: piece }] }, index: 0 },
          ],
          modelVersion: "gemini-fake",
        }),
      );
  }
  if (turn.calls?.length) {
    frames.push(
      data({
        candidates: [
          {
            content: {
              role: "model",
              // Gemini 2.5 sends no call id; Gemini 3 sends one. Both may carry a thought signature,
              // which must come back with the call on the next request.
              parts: turn.calls.map((call) => ({
                functionCall: {
                  ...(call.id ? { id: call.id } : {}),
                  name: call.name,
                  args: call.args,
                },
                ...(call.signature ? { thoughtSignature: call.signature } : {}),
              })),
            },
            index: 0,
          },
        ],
        modelVersion: "gemini-fake",
      }),
    );
  }
  frames.push(
    data({
      candidates: [
        {
          content: { role: "model", parts: [{ text: "" }] },
          finishReason: turn.stop ?? "STOP",
          index: 0,
        },
      ],
      usageMetadata: {
        promptTokenCount: 3,
        candidatesTokenCount: 2,
        totalTokenCount: 5,
      },
      modelVersion: "gemini-fake",
    }),
  );
  sse(response, frames, turn.cut);
}

/**
 * A stream that began with a 200 and then failed, with the provider's error as each wire sends it
 * part way: Anthropic's `event: error`, Chat Completions' `data: {"error":…}` and the Responses
 * API's `event: error`. `streamError` is the frame's payload as the provider sends it.
 */
function streamedError(
  response: ServerResponse,
  path: string,
  body: Record<string, unknown>,
  turn: {
    streamError: unknown;
    text?: string;
    streamEvent?: "error" | "response.failed";
  },
) {
  const model = String(body.model ?? "model");
  const frames: string[] = [];
  if (path.endsWith("/messages")) {
    frames.push(
      named("message_start", {
        type: "message_start",
        message: {
          id: "msg_fake",
          type: "message",
          role: "assistant",
          model,
          stop_sequence: null,
          content: [],
          stop_reason: null,
          usage: { input_tokens: 3, output_tokens: 0 },
        },
      }),
    );
    if (turn.text) {
      frames.push(
        named("content_block_start", {
          type: "content_block_start",
          index: 0,
          content_block: { type: "text", text: "" },
        }),
        named("content_block_delta", {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: turn.text },
        }),
      );
    }
    frames.push(named("error", turn.streamError));
  } else if (path.endsWith("/chat/completions")) {
    const chunk = (delta: Record<string, unknown>) => ({
      id: "chatcmpl-fake",
      object: "chat.completion.chunk",
      created: 0,
      model,
      choices: [{ index: 0, delta, finish_reason: null }],
    });
    frames.push(data(chunk({ role: "assistant", content: "" })));
    if (turn.text) frames.push(data(chunk({ content: turn.text })));
    frames.push(data(turn.streamError));
  } else if (path.endsWith("/responses")) {
    frames.push(
      named("response.created", {
        type: "response.created",
        sequence_number: 0,
        response: {
          id: "resp_fake",
          object: "response",
          created_at: 0,
          model,
          status: "in_progress",
          output: [],
        },
      }),
      named(turn.streamEvent ?? "error", turn.streamError),
    );
  } else {
    /*
     * Gemini's `data: {"error":…}` part way is not sent here: @langchain/google reads it as an empty
     * chunk and the run finishes, as the AI SDK's Google provider does for a built-in Bot. Neither
     * throws it, so there is no refusal to read.
     */
    throw new Error(`no streamed error for ${path}`);
  }
  sse(response, frames);
}

/*
 * GEMINI'S THOUGHT-SIGNATURE RULE, as the real API enforces it on Gemini 3 and later
 * (https://ai.google.dev/gemini-api/docs/thought-signatures), on both of Google's wires:
 *  - The current turn is everything after the latest user message with text in it (a function
 *    response is not one). Earlier turns are not checked.
 *  - The first function call of each model step in the current turn must carry the signature
 *    Gemini gave it: natively the part's `thoughtSignature`, on the OpenAI-compatible API the tool
 *    call's `extra_content.google.thought_signature`. Missing: 400, in Google's words. One Gemini
 *    never gave: 400. Google's two documented placeholders for calls it did not make pass.
 *  - Gemini 1 and 2 check nothing.
 * The error body is Google's as its OpenAI-compatible API sends it: a JSON array of one error.
 */
const GEMINI_PLACEHOLDERS = new Set([
  "skip_thought_signature_validator",
  "context_engineering_is_the_way_to_go",
]);

function checksSignatures(model: string): boolean {
  return (
    /^(models\/)?gemini-/i.test(model) && !/gemini-[12](\.|-)/i.test(model)
  );
}

export type Issued = { byId: Map<string, string>; all: Set<string> };

const googleError = (message: string) => [
  { error: { code: 400, message, status: "INVALID_ARGUMENT" } },
];

function missing(name: string, position: number) {
  return googleError(
    `Function call is missing a thought_signature in functionCall parts. This is required for tools to work correctly, and missing thought_signature may lead to degraded model performance. Additional data, function call \`default_api:${name}\` , position ${position}. Please refer to https://aistudio.google.com/docs/thought-signatures for more details.`,
  );
}

const INVALID = googleError("Thought signature is not valid.");

/** One step's first call, as either wire sends it back. */
type Step = {
  position: number;
  name: string;
  id?: string;
  signature?: string;
};

function checkSteps(steps: Step[], issued: Issued): unknown | undefined {
  for (const step of steps) {
    if (!step.signature) return missing(step.name, step.position);
    if (GEMINI_PLACEHOLDERS.has(step.signature)) continue;
    const given = step.id ? issued.byId.get(step.id) : undefined;
    if (given ? given !== step.signature : !issued.all.has(step.signature))
      return INVALID;
  }
  return undefined;
}

/** The OpenAI-compatible request's current-turn steps. */
function chatSteps(body: Record<string, unknown>): Step[] {
  const contents = ((body.messages ?? []) as Record<string, unknown>[]).filter(
    (message) => message.role !== "system" && message.role !== "developer",
  );
  const start = contents.findLastIndex((message) => message.role === "user");
  const steps: Step[] = [];
  for (const [position, message] of contents.entries()) {
    if (position <= start || message.role !== "assistant") continue;
    const first = (
      message.tool_calls as
        | {
            id?: string;
            function?: { name?: string };
            extra_content?: { google?: { thought_signature?: string } };
          }[]
        | undefined
    )?.[0];
    if (!first) continue;
    steps.push({
      position,
      name: String(first.function?.name ?? ""),
      id: first.id,
      signature: first.extra_content?.google?.thought_signature,
    });
  }
  return steps;
}

/** The native request's current-turn steps. */
function nativeSteps(body: Record<string, unknown>): Step[] {
  const contents = (body.contents ?? []) as {
    role?: string;
    parts?: Record<string, unknown>[];
  }[];
  const start = contents.findLastIndex(
    (content) =>
      content.role === "user" &&
      (content.parts ?? []).some(
        (part) => typeof part.text === "string" && part.text,
      ),
  );
  const steps: Step[] = [];
  for (const [position, content] of contents.entries()) {
    if (position <= start || content.role !== "model") continue;
    const first = (content.parts ?? []).find((part) => "functionCall" in part);
    if (!first) continue;
    const call = first.functionCall as { id?: string; name?: string };
    steps.push({
      position,
      name: String(call.name ?? ""),
      id: call.id,
      signature:
        typeof first.thoughtSignature === "string"
          ? first.thoughtSignature
          : undefined,
    });
  }
  return steps;
}

/**
 * Models Google no longer serves to new keys, with how it words the 404 and the model it names
 * instead, as both wires send it (seen live on 2026-11-27 and again on 2026-12-10: "This model
 * models/gemini-2.5-flash is no longer available to new users", and for a model shut down for
 * everyone, "This model models/gemini-2.0-flash is no longer available").
 */
const RETIRED_GEMINI = new Map<string, { to: string; forNewUsers: boolean }>([
  ["gemini-2.5-flash", { to: "gemini-3.5-flash-lite", forNewUsers: true }],
  ["gemini-2.5-flash-lite", { to: "gemini-3.5-flash-lite", forNewUsers: true }],
  ["gemini-2.5-pro", { to: "gemini-3.8-flash", forNewUsers: true }],
  ["gemini-2.0-flash", { to: "gemini-3.8-flash", forNewUsers: false }],
  [
    "gemini-3-pro-preview",
    { to: "gemini-3.1-pro-preview", forNewUsers: false },
  ],
]);

function retired(model: string, wire: "chat" | "native") {
  const { to, forNewUsers } = RETIRED_GEMINI.get(model) ?? {
    to: "gemini-3.8-flash",
    forNewUsers: true,
  };
  const error = {
    error: {
      code: 404,
      message: `This model models/${model} is no longer available${forNewUsers ? " to new users" : ""}. Please update your code to use models/${to} for the latest features and improvements. We recommend you to use the Interactions API (https://aistudio.google.com/docs/get-started).`,
      status: "NOT_FOUND",
    },
  };
  return { status: 404, body: wire === "chat" ? [error] : error };
}

/** Gemini's refusal of this request, or undefined where Gemini would take it. */
function geminiRefusal(
  recorded: Recorded,
  issued: Issued,
): { status: number; body: unknown } | undefined {
  const path = recorded.path;
  const refusedBy = (body: unknown) =>
    body === undefined ? undefined : { status: 400, body };
  if (path.endsWith("/chat/completions")) {
    const model = String(recorded.body.model ?? "");
    if (RETIRED_GEMINI.has(model)) return retired(model, "chat");
    if (!checksSignatures(model)) return undefined;
    return refusedBy(checkSteps(chatSteps(recorded.body), issued));
  }
  const native = /\/models\/([^/:]+):streamGenerateContent/.exec(path);
  if (native) {
    const model = native[1] ?? "";
    if (RETIRED_GEMINI.has(model)) return retired(model, "native");
    if (!checksSignatures(model)) return undefined;
    return refusedBy(checkSteps(nativeSteps(recorded.body), issued));
  }
  return undefined;
}

/**
 * OpenAI's refusal of a stateless Responses request (`store: false`) that sends a reasoning item
 * back by id alone: nothing was kept, so there is nothing for the id to name. OpenAI's words.
 */
function responsesRefusal(
  recorded: Recorded,
): { status: number; body: unknown } | undefined {
  if (!recorded.path.endsWith("/responses")) return undefined;
  if (recorded.body.store !== false) return undefined;
  const bare = ((recorded.body.input ?? []) as Record<string, unknown>[]).find(
    (item) => item.type === "reasoning" && !item.encrypted_content,
  );
  if (!bare) return undefined;
  return {
    status: 404,
    body: {
      error: {
        message: `Item with id '${String(bare.id)}' not found. Items are not persisted when \`store\` is set to false. Try again with \`store\` set to true, or remove this item from your input.`,
        type: "invalid_request_error",
        param: "input",
        code: null,
      },
    },
  };
}

/**
 * Anthropic's refusal of a thinking block sent back with a signature it never issued, in its words:
 * a block must come back complete and unmodified.
 */
function anthropicRefusal(
  recorded: Recorded,
  signed: ReadonlySet<string>,
): { status: number; body: unknown } | undefined {
  if (!recorded.path.endsWith("/messages")) return undefined;
  for (const [index, message] of (
    (recorded.body.messages ?? []) as {
      role?: string;
      content?: unknown;
    }[]
  ).entries()) {
    if (message.role !== "assistant" || !Array.isArray(message.content))
      continue;
    for (const [at, block] of (
      message.content as Record<string, unknown>[]
    ).entries()) {
      if (block.type !== "thinking") continue;
      if (signed.has(String(block.signature))) continue;
      return {
        status: 400,
        body: {
          type: "error",
          error: {
            type: "invalid_request_error",
            message: `messages.${index}.content.${at}: Invalid \`signature\` in \`thinking\` block`,
          },
        },
      };
    }
  }
  return undefined;
}

export async function fakeProvider(
  respond: Responder,
  /**
   * Thinking signatures this account issued before this provider started (an earlier model's, on a
   * switch): Anthropic takes them on any of its models, dropping what the new one can't read.
   */
  earlier: { signatures?: readonly string[] } = {},
): Promise<FakeProvider> {
  const requests: Recorded[] = [];
  const issued: Issued = { byId: new Map(), all: new Set() };
  /** Every thinking signature this provider gave out. */
  const signed = new Set<string>(earlier.signatures ?? []);
  const server: Server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    const path = request.url ?? "/";
    const recorded: Recorded = {
      path,
      headers: request.headers,
      body: raw ? JSON.parse(raw) : {},
      raw,
    };
    requests.push(recorded);
    const refused =
      geminiRefusal(recorded, issued) ??
      responsesRefusal(recorded) ??
      anthropicRefusal(recorded, signed);
    if (refused) {
      recorded.refused = refused.body;
      response.writeHead(refused.status, {
        "content-type": "application/json",
      });
      response.end(JSON.stringify(refused.body));
      return;
    }
    const turn = respond(recorded, requests.length - 1);
    if ("silent" in turn) return;
    if ("status" in turn) {
      response.writeHead(turn.status, {
        "content-type": "application/json",
        ...(turn.headers ?? {}),
      });
      // A proxy's own page (Cloudflare's 530) is HTML, sent as it is; a provider's error is JSON.
      const page =
        typeof turn.body === "string" &&
        /text\/html/.test(turn.headers?.["content-type"] ?? "");
      response.end(page ? (turn.body as string) : JSON.stringify(turn.body));
      return;
    }
    if ("streamError" in turn)
      return streamedError(response, path, recorded.body, turn);
    for (const block of turn.thinking ?? []) signed.add(block.signature);
    for (const call of turn.calls ?? []) {
      if (!call.signature) continue;
      issued.all.add(call.signature);
      if (call.id) issued.byId.set(call.id, call.signature);
    }
    if (path.endsWith("/chat/completions"))
      return chatCompletions(response, recorded.body, turn);
    if (path.endsWith("/responses"))
      return responses(response, recorded.body, turn);
    if (path.endsWith("/messages"))
      return anthropic(response, recorded.body, turn);
    if (path.includes(":streamGenerateContent")) return gemini(response, turn);
    response.writeHead(404, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: { message: `no route ${path}` } }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        // A request left unanswered on purpose (`silent`) holds its connection open.
        server.closeAllConnections();
      }),
  };
}

/** Always the same answer. */
export const always =
  (turn: Turn): Responder =>
  () =>
    turn;
