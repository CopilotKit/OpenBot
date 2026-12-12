/**
 * The model provider these tests run the engine against: aimock (`@copilotkit/aimock`,
 * CopilotKit's), on 127.0.0.1, speaking each provider's real wire: OpenAI Chat Completions and
 * Responses, Anthropic Messages (also behind a gateway's prefix), and Gemini. aimock writes every
 * stream, checks what comes back as the real APIs do (a thinking block it never signed, or one sent
 * back changed, is refused in Anthropic's words), and keeps a journal of every request as the
 * engine sent it. Nothing here writes a provider's wire format.
 *
 * A test scripts what the model answers (`Responder`), as before: words, calls, Claude's signed
 * thinking, a stop reason, a connection reset part way, a provider's error answer, or an error part
 * way through a stream. Each answer becomes an aimock fixture response; a Gemini model Google has
 * retired (as shared/model-lock.json records it) is refused as Google refuses it.
 */
import {
  type ContentWithToolCallsResponse,
  type FixtureResponse,
  type JournalEntry,
  LLMock,
  type SentRequest,
} from "@copilotkit/aimock";
import { MODEL_LOCK } from "../../shared/model-lock.ts";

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
export type Turn =
  | {
      text?: string;
      calls?: Call[];
      stop?: string;
      thinking?: Thinking[];
      /**
       * The connection is dropped part way, as on OpenBot Cloud when a provider's stream broke under
       * a call: the stream is sent up to and including the first frame that carries a call's
       * arguments (or the answer's first words, where there is no call), and then the socket is
       * destroyed. Nothing after it, not even the stream's end.
       */
      cut?: true;
    }
  /** An error answer: the provider's own status, body and headers (`retry-after`). */
  | { status: number; body: unknown; headers?: Record<string, string> }
  /**
   * A 200 whose stream begins, says `text` if there is any, and then carries the provider's error
   * as its own wire sends one part way.
   */
  | { streamError: unknown; text?: string };
export type Recorded = {
  /** The request path as it arrived, query included. */
  path: string;
  headers: Record<string, string | undefined>;
  /** The request body exactly as the engine sent it (aimock's journal `requestBody`). */
  body: Record<string, unknown>;
  /** The request body's text, byte for byte, where aimock reached the fixtures with it. */
  raw?: string;
  /** Set when aimock refused the request itself (a status of 400 or more and no fixture answered). */
  refused?: { status: number };
};
export type Responder = (request: Recorded, index: number) => Turn;

export type FakeProvider = {
  base: string;
  /** Every request aimock received, in order, as its journal holds it. */
  readonly requests: Recorded[];
  close: () => Promise<void>;
};

type Wire = "openai-chat" | "openai-responses" | "anthropic" | "gemini";

/** The wire aimock answered a request on, by the end of its path, for the raw answers it frames. */
const WIRES: [RegExp, Wire][] = [
  [/\/v1\/messages$/, "anthropic"],
  [/\/responses$/, "openai-responses"],
  [/\/chat\/completions$/, "openai-chat"],
  [/:(stream)?generateContent$/i, "gemini"],
];

function wireOf(path: string): Wire | undefined {
  const pathname = path.split("?")[0] ?? "";
  return WIRES.find(([end]) => end.test(pathname))?.[1];
}

/** The model a request names: in its body, or in a Gemini path. */
function modelOf(sent: SentRequest): string {
  const native = /\/models\/([^/:]+):/.exec(sent.path);
  if (native) return native[1] ?? "";
  return String((sent.body as { model?: unknown }).model ?? "");
}

/**
 * The Gemini models Google refuses as retired or closed to new users, with its words, from the
 * model lock: the daily check records what Google answered (`Error code: 404 - ...`).
 */
function retiredGemini(): Map<string, string> {
  const retired = new Map<string, string>();
  for (const engine of Object.values(MODEL_LOCK.engines))
    for (const [id, said] of Object.entries(
      engine.providers.google?.refused ?? {},
    )) {
      if (retired.has(id) || !/no longer available/i.test(said)) continue;
      const words =
        /This model models\/[^\s]+ is no longer available[^"]*?\(https:[^)]+\)\./.exec(
          said,
        );
      retired.set(
        id,
        words?.[0] ?? `This model models/${id} is no longer available.`,
      );
    }
  return retired;
}

const RETIRED = retiredGemini();

/** How the wire's stream opens before the answer's words, and the frames each part takes. */
function cutAfter(wire: Wire, turn: { text?: string; calls?: Call[] }): number {
  const text = turn.text ? 1 : 0;
  const calls = turn.calls?.length ? 1 : 0;
  // aimock's frames with the answer in one piece each (chunkSize past any answer here): a call's
  // head, then its arguments. Cut after the first frame with a call's arguments, or else after the
  // first words.
  switch (wire) {
    case "openai-chat":
      // role, [words], [call head, call arguments]
      return 1 + text + 2 * calls || 2;
    case "openai-responses":
      // created, in_progress, [message added, part added, words delta, ...], [call added, arguments]
      return calls ? 2 + (text ? 6 : 0) + 2 : 5;
    case "anthropic":
      // message_start, [text start, words, text stop], [tool_use start, arguments]
      return calls ? 1 + (text ? 3 : 0) + 2 : 3;
    case "gemini":
      // [words], [the calls, whole]
      return text + calls || 1;
  }
}

function calls(turn: { calls?: Call[] }) {
  return (turn.calls ?? []).map((call) => ({
    id: call.id,
    name: call.name,
    arguments: JSON.stringify(call.args),
    ...(call.signature ? { thoughtSignature: call.signature } : {}),
  }));
}

/** A scripted answer as aimock serves it on `wire`. */
function served(turn: Turn, wire: Wire): FixtureResponse {
  if ("status" in turn)
    return {
      raw: {
        wire,
        status: turn.status,
        json: turn.body,
        ...(turn.headers ? { headers: turn.headers } : {}),
      },
    };
  if ("streamError" in turn) return streamedError(turn, wire);
  // Claude's thinking blocks: every one but the last ahead of the answer's own, which is last.
  const thinking = turn.thinking ?? [];
  const last = thinking.at(-1);
  const response: ContentWithToolCallsResponse = {
    ...(turn.text !== undefined || !turn.calls?.length
      ? { content: turn.text ?? "" }
      : {}),
    ...(turn.calls?.length ? { toolCalls: calls(turn) } : {}),
    ...(thinking.length > 1 ? { thinkingBlocks: thinking.slice(0, -1) } : {}),
    ...(last
      ? { reasoning: last.thinking, reasoningSignature: last.signature }
      : {}),
    ...(turn.stop ? { finishReason: turn.stop } : {}),
  };
  return response as FixtureResponse;
}

/**
 * A stream that began with a 200 and then failed, with the provider's error as each wire sends it
 * part way: Anthropic's `event: error`, Chat Completions' `data: {"error":…}`, the Responses API's
 * `event: error`. Served as aimock's raw events, which aimock frames for the wire. Gemini's
 * `data: {"error":…}` part way is not sent: @langchain/google reads it as an empty chunk and the
 * run finishes, as the AI SDK's Google provider does, so there is no refusal to read.
 */
function streamedError(
  turn: { streamError: unknown; text?: string },
  wire: Wire,
): FixtureResponse {
  const error = turn.streamError as Record<string, unknown>;
  if (wire === "anthropic")
    return {
      raw: {
        wire,
        events: [
          {
            type: "message_start",
            message: {
              id: "msg_stream_error",
              type: "message",
              role: "assistant",
              model: "claude",
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 3, output_tokens: 0 },
            },
          },
          ...(turn.text
            ? [
                {
                  type: "content_block_start",
                  index: 0,
                  content_block: { type: "text", text: "" },
                },
                {
                  type: "content_block_delta",
                  index: 0,
                  delta: { type: "text_delta", text: turn.text },
                },
              ]
            : []),
          { type: "error", ...error },
        ],
      },
    };
  if (wire === "openai-chat") {
    const chunk = (delta: Record<string, unknown>) => ({
      id: "chatcmpl-stream-error",
      object: "chat.completion.chunk",
      created: 0,
      model: "model",
      choices: [{ index: 0, delta, finish_reason: null }],
    });
    return {
      raw: {
        wire,
        done: false,
        events: [
          chunk({ role: "assistant", content: "" }),
          ...(turn.text ? [chunk({ content: turn.text })] : []),
          error,
        ],
      },
    };
  }
  if (wire === "openai-responses")
    return {
      raw: {
        wire,
        events: [
          {
            type: "response.created",
            sequence_number: 0,
            response: {
              id: "resp_stream_error",
              object: "response",
              created_at: 0,
              model: "model",
              status: "in_progress",
              output: [],
            },
          },
          { type: "error", ...error },
        ],
      },
    };
  throw new Error(`no streamed error on ${wire}`);
}

type Truncated = { __aimock_truncated: true; originalByteSize: number };
const truncated = (value: unknown): value is Truncated =>
  typeof value === "object" &&
  value !== null &&
  (value as Truncated).__aimock_truncated === true;

/**
 * aimock's journal, each entry as the test reads it. The journal keeps a body over 64 KB as a
 * marker, so each entry is paired with the request the fixtures saw, which is whole: the same body
 * object, or for a marked one the next request of the size it names. A request aimock refused
 * before any fixture saw it (a thinking block or thought signature it never issued) keeps the
 * journal's own copy, its credentials masked. `refused` marks an error the provider answered that
 * the test did not script: aimock's own refusal, or Google's for a retired model.
 */
function recordedOf(
  entries: JournalEntry[],
  seen: SentRequest[],
  scripted: (request: SentRequest) => boolean,
): Recorded[] {
  const paired = new Set<SentRequest>();
  return entries.map((entry) => {
    const kept = entry.requestBody ?? entry.body ?? {};
    const asSent =
      seen.find((request) => !paired.has(request) && request.body === kept) ??
      (truncated(kept)
        ? seen.find(
            (request) =>
              !paired.has(request) &&
              Buffer.byteLength(request.raw) === kept.originalByteSize,
          )
        : undefined);
    if (asSent) paired.add(asSent);
    const refused =
      entry.response.status >= 400 && !(asSent && scripted(asSent))
        ? { status: entry.response.status }
        : undefined;
    return {
      path: asSent?.path ?? entry.path,
      headers: asSent?.headers ?? entry.headers,
      body: (asSent?.body ?? kept) as Record<string, unknown>,
      ...(asSent ? { raw: asSent.raw } : {}),
      ...(refused ? { refused } : {}),
    };
  });
}

export async function fakeProvider(respond: Responder): Promise<FakeProvider> {
  const mock = new LLMock({ port: 0, host: "127.0.0.1", strict: true });
  /** Every request a fixture saw, whole and as sent, in the order they came. */
  const seen: SentRequest[] = [];
  const see = (request: SentRequest) => {
    if (!seen.includes(request)) seen.push(request);
  };
  /** Each request's scripted answer, asked of the test once. */
  const turns = new WeakMap<object, Turn>();
  const turnOf = (request: SentRequest): Turn => {
    const body = request.body as object;
    let turn = turns.get(body);
    if (!turn) {
      see(request);
      const index = mock.getRequests().length;
      turn = respond(
        {
          path: request.path,
          headers: request.headers,
          body: request.body as Record<string, unknown>,
          raw: request.raw,
        },
        index,
      );
      turns.set(body, turn);
    }
    return turn;
  };
  const answer = (request: SentRequest | undefined): FixtureResponse => {
    const wire = request && wireOf(request.path);
    if (!request || !wire) throw new Error("not a provider route");
    return served(turnOf(request), wire);
  };

  // A model Google retired, on either of its wires.
  mock.addFixture({
    match: {
      predicate: (_req, request) => {
        if (!request) return false;
        see(request);
        return (
          (wireOf(request.path) === "gemini" ||
            wireOf(request.path) === "openai-chat") &&
          RETIRED.has(modelOf(request))
        );
      },
    },
    response: (_req, request) => {
      const wire = request && wireOf(request.path);
      if (!request || !wire) throw new Error("not a provider route");
      const model = modelOf(request);
      const error = {
        error: { code: 404, message: RETIRED.get(model), status: "NOT_FOUND" },
      };
      // Google's OpenAI-compatible API answers with a JSON array of one error.
      return {
        raw: {
          wire,
          status: 404,
          json: wire === "gemini" ? error : [error],
        },
      };
    },
  });
  // A connection dropped part way: one fixture per place aimock stops, its answer whole in a frame.
  for (let at = 1; at <= 12; at += 1)
    mock.addFixture({
      match: {
        predicate: (_req, request) => {
          const wire = request && wireOf(request.path);
          if (!request || !wire) return false;
          const turn = turnOf(request);
          return "cut" in turn && !!turn.cut && cutAfter(wire, turn) === at;
        },
      },
      chunkSize: 1_000_000,
      truncateAfterChunks: at,
      response: (_req, request) => answer(request),
    });
  mock.addFixture({
    match: {
      predicate: (_req, request) => !!request && !!wireOf(request.path),
    },
    response: (_req, request) => answer(request),
  });

  const base = await mock.start();
  return {
    base: base.replace(/\/$/, ""),
    get requests() {
      return recordedOf(mock.getRequests(), seen, (request) => {
        const turn = turns.get(request.body as object);
        return !!turn && ("status" in turn || "streamError" in turn);
      });
    },
    close: () => mock.stop(),
  };
}

/** Always the same answer. */
export const always =
  (turn: Turn): Responder =>
  () =>
    turn;
