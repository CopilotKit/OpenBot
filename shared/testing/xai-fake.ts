/**
 * A FAKE OF XAI'S API, AS XAI DOCUMENTS IT, for every test of a Grok call (the engines here, and the
 * server's gateway and built-in agent, which import it as `@openbot/shared/testing/xai-fake`).
 *
 * Built from xAI's own pages, read 2026-12-11, because no live key was available to record against:
 * - The Responses API (`POST /v1/responses`), streamed or whole. A Grok reasoning model answers with
 *   a `reasoning` output item carrying `encrypted_content` "on every response, whether or not you
 *   ask for it" (docs.grok.com, Troubleshooting reasoning), then its `function_call` items or its
 *   `message`; the stream's last event, `response.completed`, holds every item (same page: "take the
 *   items from the final `response.completed` or `response.incomplete` event"). Items, events and
 *   usage in the shapes xAI's own AI SDK provider parses (`@ai-sdk/xai` 3.0.156, which OpenBot pins).
 * - WHAT IT REFUSES, as xAI says it does: a reasoning item whose `encrypted_content` was changed is a
 *   400 "Could not decrypt the provided encrypted_content"; a `previous_response_id` that points at a
 *   response created with `store: false` (or at none) is a 404 (Troubleshooting reasoning).
 * - WHAT IT ACCEPTS AND QUIETLY DOES WORSE ON, as xAI says: a follow-up that dropped a reasoning item
 *   returns 200 (counted in `droppedReasoning`), a result whose `call_id` matches no call returns 200
 *   (counted in `unmatchedResults`).
 * - PROMPT CACHING: automatic, per server, reached by `prompt_cache_key` or the `x-grok-conv-id`
 *   header, the body's key winning where both are set (Prompt caching, "Maximizing cache hits"). "A
 *   change to an earlier message breaks the cache from that message onward; everything before it is
 *   still served from cache", and "for reasoning models, the reasoning of earlier turns is part of the
 *   cached prefix" (Prompt caching, "What breaks caching"). So `cached_tokens` is the longest prefix
 *   this conversation's last request and its answer share with this one, counted in whole items;
 *   with no key, a request lands on a server that holds nothing (the docs call a hit without a key
 *   "not reliable"), so it reads nothing.
 * - Chat Completions (`POST /v1/chat/completions`), which xAI lists as deprecated: answered, with no
 *   field for reasoning at all (Chat Completions (legacy)).
 *
 * Errors in xAI's own shape: `{"code": "...", "error": "..."}`, as its API answered on 2026-11-05 and
 * 2026-12-11 (the 403 for a team out of credit).
 */
import { createHash } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

/** One function call the model makes. */
export type XaiCall = { name: string; arguments: string };

/** What the model says on one request: its thinking, then its calls or its words. */
export type XaiTurn = {
  reasoning?: string;
  calls?: readonly XaiCall[];
  text?: string;
};

export type XaiRecorded = {
  path: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  status: number;
  /** For an answered request: its usage as sent. */
  usage?: { input: number; cached: number; output: number };
};

export type XaiFake = {
  /** `https://api.x.ai/v1`'s stand-in: `<base>/responses`, `<base>/chat/completions`. */
  base: string;
  requests: XaiRecorded[];
  /** Follow-ups whose input left out a reasoning item the conversation was answered with. */
  droppedReasoning: number;
  /** Results whose `call_id` matched no call in the input. */
  unmatchedResults: number;
  close(): Promise<void>;
};

type Item = Record<string, unknown>;

/** About four characters a token, as xAI's tokenizer runs on English prose and JSON. */
const tokensOf = (value: unknown) =>
  Math.ceil(JSON.stringify(value).length / 4);

function read(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

function refuse(
  response: ServerResponse,
  status: number,
  code: string,
  error: string,
) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify({ code, error }));
}

/**
 * An item as the model reads it, for the cached prefix: what it says, whatever order a client wrote
 * its fields in, with the ids and statuses the model never reads left aside, and an empty field
 * the same as an absent one.
 */
function prefixForm(item: unknown): string {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value as Item)
        .filter(
          ([name, field]) =>
            name !== "id" &&
            name !== "status" &&
            field !== null &&
            field !== undefined,
        )
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, field]) => [name, canonical(field)]),
    );
  };
  return JSON.stringify(canonical(item));
}

/** A request's input as items: a string is one user message. */
function inputItems(input: unknown): Item[] {
  if (typeof input === "string") return [{ role: "user", content: input }];
  return Array.isArray(input) ? (input as Item[]) : [];
}

export async function xaiFake(
  respond: (body: Record<string, unknown>, index: number) => XaiTurn,
): Promise<XaiFake> {
  const requests: XaiRecorded[] = [];
  /** Every encrypted reasoning this fake handed out: only these decrypt. */
  const issued = new Set<string>();
  /** Per conversation key, what the server holding it has cached: the last request and answer. */
  const cached = new Map<string, string[]>();
  /** Per conversation key, the reasoning it was answered with, to tell a follow-up that dropped it. */
  const answeredReasoning = new Map<string, Set<string>>();
  let index = 0;
  const fake: XaiFake = {
    base: "",
    requests,
    droppedReasoning: 0,
    unmatchedResults: 0,
    close: async () => {},
  };

  const server = createServer(async (request, response) => {
    const path = new URL(request.url ?? "/", "http://fake").pathname;
    const headers = Object.fromEntries(
      Object.entries(request.headers).map(([name, value]) => [
        name,
        String(value),
      ]),
    );
    const text = await read(request);
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      refuse(
        response,
        400,
        "invalid-argument",
        "Failed to parse the request body as JSON.",
      );
      return;
    }
    const recorded: XaiRecorded = { path, headers, body, status: 200 };
    requests.push(recorded);
    const key =
      (typeof body.prompt_cache_key === "string" && body.prompt_cache_key) ||
      headers["x-grok-conv-id"] ||
      undefined;

    const chat = path.endsWith("/chat/completions");
    if (!chat && !path.endsWith("/responses")) {
      recorded.status = 404;
      refuse(response, 404, "not-found", `No route ${path}.`);
      return;
    }

    if (!chat && typeof body.previous_response_id === "string") {
      // Nothing is stored here: every response this fake makes is as if `store: false`.
      recorded.status = 404;
      refuse(
        response,
        404,
        "not-found",
        `Response with id '${body.previous_response_id}' not found.`,
      );
      return;
    }

    const items = chat
      ? Array.isArray(body.messages)
        ? (body.messages as Item[])
        : []
      : [
          ...(typeof body.instructions === "string"
            ? [{ role: "system", content: body.instructions }]
            : []),
          ...inputItems(body.input),
        ];

    if (!chat) {
      const calls = new Set(
        items
          .filter((item) => item.type === "function_call")
          .map((item) => item.call_id),
      );
      for (const item of items) {
        if (
          item.type === "reasoning" &&
          typeof item.encrypted_content === "string"
        ) {
          if (!issued.has(item.encrypted_content)) {
            recorded.status = 400;
            refuse(
              response,
              400,
              "invalid-argument",
              "Could not decrypt the provided encrypted_content",
            );
            return;
          }
        }
        if (item.type === "function_call_output" && !calls.has(item.call_id))
          fake.unmatchedResults++;
      }
      // A follow-up that left out the reasoning this conversation was answered with: 200, worse.
      const sentBack = new Set(
        items
          .filter((item) => item.type === "reasoning")
          .map((item) => item.encrypted_content),
      );
      for (const given of (key && answeredReasoning.get(key)) || [])
        if (!sentBack.has(given)) {
          fake.droppedReasoning++;
          break;
        }
    }

    const tools = Array.isArray(body.tools) ? body.tools : [];
    const sequence = [...tools.map(prefixForm), ...items.map(prefixForm)];
    const before = key ? (cached.get(key) ?? []) : [];
    let shared = 0;
    while (shared < sequence.length && sequence[shared] === before[shared])
      shared++;
    const lengths = [...tools, ...items].map(tokensOf);
    const input = lengths.reduce((sum, n) => sum + n, 0);
    const cachedTokens = lengths
      .slice(0, shared)
      .reduce((sum, n) => sum + n, 0);

    const turn = respond(body, index++);
    const responseId = `resp_${createHash("sha256").update(`${index}`).digest("hex").slice(0, 24)}`;
    const output: Item[] = [];
    if (!chat && turn.reasoning !== undefined) {
      // Bound to what came before it, as a real one is: the same thinking after another prefix differs.
      const encrypted = createHash("sha256")
        .update(`${JSON.stringify(sequence)}|${turn.reasoning}`)
        .digest("base64");
      issued.add(encrypted);
      output.push({
        type: "reasoning",
        id: `rs_${responseId.slice(5)}`,
        summary: [],
        status: "completed",
        encrypted_content: encrypted,
      });
    }
    for (const [n, call] of (turn.calls ?? []).entries())
      output.push({
        type: "function_call",
        id: `fc_${responseId.slice(5)}_${n}`,
        call_id: `call-${responseId.slice(5, 13)}-${n}`,
        name: call.name,
        arguments: call.arguments,
        status: "completed",
      });
    if (turn.text !== undefined)
      output.push({
        type: "message",
        id: `msg_${responseId.slice(5)}`,
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: turn.text, annotations: [] }],
      });
    const outputTokens = Math.max(1, tokensOf(output));
    const reasoningTokens = turn.reasoning ? tokensOf(turn.reasoning) : 0;
    recorded.usage = { input, cached: cachedTokens, output: outputTokens };
    if (key) {
      cached.set(key, [...sequence, ...output.map(prefixForm)]);
      answeredReasoning.set(
        key,
        new Set(
          output
            .filter((item) => item.type === "reasoning")
            .map((item) => String(item.encrypted_content)),
        ),
      );
    }

    if (chat) {
      const message = {
        role: "assistant",
        content: turn.text ?? null,
        ...(turn.calls?.length
          ? {
              tool_calls: turn.calls.map((call, n) => ({
                id: `call-${responseId.slice(5, 13)}-${n}`,
                type: "function",
                function: { name: call.name, arguments: call.arguments },
              })),
            }
          : {}),
      };
      const usage = {
        prompt_tokens: input,
        completion_tokens: outputTokens,
        total_tokens: input + outputTokens,
        prompt_tokens_details: { cached_tokens: cachedTokens },
      };
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          id: responseId,
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: body.model,
          choices: [
            {
              index: 0,
              message,
              finish_reason: turn.calls?.length ? "tool_calls" : "stop",
            },
          ],
          usage,
        }),
      );
      return;
    }

    const whole = {
      id: responseId,
      object: "response",
      created_at: Math.floor(Date.now() / 1000),
      model: body.model,
      status: "completed",
      output,
      usage: {
        input_tokens: input,
        input_tokens_details: { cached_tokens: cachedTokens },
        output_tokens: outputTokens,
        output_tokens_details: { reasoning_tokens: reasoningTokens },
        total_tokens: input + outputTokens,
      },
      store: body.store !== false,
    };
    if (body.stream !== true) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(whole));
      return;
    }
    response.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
    });
    let sequenceNumber = 0;
    const event = (type: string, fields: Item) =>
      response.write(
        `event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: sequenceNumber++, ...fields })}\n\n`,
      );
    const pending = {
      ...whole,
      status: "in_progress",
      output: [],
      usage: undefined,
    };
    event("response.created", { response: pending });
    event("response.in_progress", { response: pending });
    output.forEach((item, outputIndex) => {
      if (item.type === "reasoning") {
        event("response.output_item.added", {
          output_index: outputIndex,
          item: { ...item, status: "in_progress", encrypted_content: null },
        });
        event("response.output_item.done", { output_index: outputIndex, item });
      } else if (item.type === "function_call") {
        event("response.output_item.added", {
          output_index: outputIndex,
          item: { ...item, arguments: "", status: "in_progress" },
        });
        event("response.function_call_arguments.delta", {
          item_id: item.id,
          output_index: outputIndex,
          delta: item.arguments,
        });
        event("response.function_call_arguments.done", {
          item_id: item.id,
          output_index: outputIndex,
          arguments: item.arguments,
        });
        event("response.output_item.done", { output_index: outputIndex, item });
      } else {
        const words = turn.text ?? "";
        event("response.output_item.added", {
          output_index: outputIndex,
          item: { ...item, status: "in_progress", content: [] },
        });
        event("response.content_part.added", {
          item_id: item.id,
          output_index: outputIndex,
          content_index: 0,
          part: { type: "output_text", text: "", annotations: [] },
        });
        event("response.output_text.delta", {
          item_id: item.id,
          output_index: outputIndex,
          content_index: 0,
          delta: words,
        });
        event("response.output_text.done", {
          item_id: item.id,
          output_index: outputIndex,
          content_index: 0,
          text: words,
        });
        event("response.content_part.done", {
          item_id: item.id,
          output_index: outputIndex,
          content_index: 0,
          part: { type: "output_text", text: words, annotations: [] },
        });
        event("response.output_item.done", { output_index: outputIndex, item });
      }
    });
    event("response.completed", { response: whole });
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  fake.base = `http://127.0.0.1:${port}/v1`;
  fake.close = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  return fake;
}

/** The share of a request's input read from cache, as its usage said. */
export function cachedShare(recorded: XaiRecorded): number {
  return recorded.usage && recorded.usage.input > 0
    ? recorded.usage.cached / recorded.usage.input
    : 0;
}
