/**
 * CLAUDE'S SERVER-SIDE TOOL SEARCH GOES BACK WITH ITS STEP, on every later step.
 *
 * Anthropic runs its tool search on its own servers, inside the model's response: the turn holds a
 * `server_tool_use` block and a `tool_search_tool_result` block before the call to the tool it found,
 * so the model searches and calls in one step instead of two. "On the next request, pass the
 * assistant's content back unchanged, including the server_tool_use and tool_search_tool_result
 * blocks" (platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool, read 12 Dec 2026).
 * Every step here is a run of its own, rebuilt from the AG-UI thread, which keeps a step's words and
 * calls; the step's provider-run blocks ride on its message's encrypted value, as its thinking does,
 * and the next run puts them back in place.
 *
 * Anthropic is replayed by aimock (strict), on 127.0.0.1: no test calls Anthropic. Its turn is the
 * one the tool search doc shows, streamed as Anthropic streams it.
 */
import assert from "node:assert/strict";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import type { Message } from "@ag-ui/client";
import { LLMock } from "@copilotkit/aimock";
import {
  conversation,
  pendingOf,
  run,
  threadAfter,
  WEATHER_TOOL,
  withEngine,
} from "./helpers.ts";

const MODEL = "claude-opus-5-5";
const SERVER_CALL = "srvtoolu_01ABC123";
const FOUND_CALL = "toolu_01XYZ789";
const SERVER_USE = {
  type: "server_tool_use",
  id: SERVER_CALL,
  name: "tool_search_tool_bm25",
  input: { query: "weather" },
};
const SEARCH_RESULT = {
  type: "tool_search_tool_result",
  tool_use_id: SERVER_CALL,
  content: {
    type: "tool_search_tool_search_result",
    tool_references: [{ type: "tool_reference", tool_name: "get_weather" }],
  },
};

type Json = Record<string, unknown>;

function message(id: string): Json {
  return {
    type: "message_start",
    message: {
      id,
      type: "message",
      role: "assistant",
      content: [],
      model: MODEL,
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 900, output_tokens: 1 },
    },
  };
}

/** The doc's turn: the search on Anthropic's servers, what it found, and the call to it. */
const SEARCHED_AND_CALLED: Json[] = [
  message("msg_01"),
  {
    type: "content_block_start",
    index: 0,
    content_block: { ...SERVER_USE, input: {} },
  },
  {
    type: "content_block_delta",
    index: 0,
    delta: { type: "input_json_delta", partial_json: '{"query":"weather"}' },
  },
  { type: "content_block_stop", index: 0 },
  { type: "content_block_start", index: 1, content_block: SEARCH_RESULT },
  { type: "content_block_stop", index: 1 },
  {
    type: "content_block_start",
    index: 2,
    content_block: {
      type: "tool_use",
      id: FOUND_CALL,
      name: "get_weather",
      input: {},
    },
  },
  {
    type: "content_block_delta",
    index: 2,
    delta: { type: "input_json_delta", partial_json: '{"city":"Lima"}' },
  },
  { type: "content_block_stop", index: 2 },
  {
    type: "message_delta",
    delta: { stop_reason: "tool_use", stop_sequence: null },
    usage: { output_tokens: 60 },
  },
  { type: "message_stop" },
];

const ANSWERED: Json[] = [
  message("msg_02"),
  {
    type: "content_block_start",
    index: 0,
    content_block: { type: "text", text: "" },
  },
  {
    type: "content_block_delta",
    index: 0,
    delta: { type: "text_delta", text: "Rain in Lima." },
  },
  { type: "content_block_stop", index: 0 },
  {
    type: "message_delta",
    delta: { stop_reason: "end_turn", stop_sequence: null },
    usage: { output_tokens: 5 },
  },
  { type: "message_stop" },
];

/** OpenBot's model gateway in miniature: `/anthropic/v1/messages` passed on byte for byte. */
async function passthrough(upstream: string) {
  const sent: Json[] = [];
  const server = createServer(
    async (request: IncomingMessage, response: ServerResponse) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const body = Buffer.concat(chunks);
      sent.push(JSON.parse(body.toString("utf8")) as Json);
      const answer = await fetch(
        `${upstream}${(request.url ?? "/").replace(/^\/anthropic/, "")}`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "anthropic-version": "2023-06-01",
            "x-api-key": "sk-aimock-replay",
          },
          body,
        },
      );
      response.writeHead(answer.status, {
        "content-type":
          answer.headers.get("content-type") ?? "text/event-stream",
      });
      response.end(await answer.text());
    },
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    sent,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

const carriesResult = (request: { messages?: unknown[] }) =>
  (request.messages ?? []).some(
    (entry) => (entry as { role?: string }).role === "tool",
  );

test("Claude: a step that searched on Anthropic's servers sends its search back unchanged, before its call, on the next step", async () => {
  const mock = new LLMock({ port: 0, strict: true, logLevel: "silent" });
  mock.on(
    {
      predicate: (request) =>
        !carriesResult(request as { messages?: unknown[] }),
    },
    { raw: { wire: "anthropic", events: SEARCHED_AND_CALLED } },
  );
  mock.on(
    {
      predicate: (request) =>
        carriesResult(request as { messages?: unknown[] }),
    },
    { raw: { wire: "anthropic", events: ANSWERED } },
  );
  await mock.start();
  const gateway = await passthrough(mock.url);
  try {
    const forwardedProps = {
      openbotModel: { model: MODEL },
      openbotModelRoute: { via: "anthropic", token: "token-run" },
    };
    await withEngine(
      {
        env: {
          BOT_PROVIDER: "anthropic",
          ANTHROPIC_API_KEY: "sk-ant-test",
          OPENBOT_MODEL_GATEWAY_URL: gateway.base,
        },
      },
      async (base) => {
        const opening = conversation({
          tools: [WEATHER_TOOL],
          forwardedProps,
        });
        const first = await run(base, opening);
        assert.equal(
          first.events.find((event) => event.type === "RUN_ERROR")?.message,
          undefined,
        );
        const pending = pendingOf(first.events) ?? [];
        assert.deepEqual(pending, [FOUND_CALL], "one step searched and called");
        const thread: Message[] = await threadAfter(opening, first.events);
        const second = await run(base, {
          ...opening,
          runId: "run-2",
          messages: [
            ...thread,
            {
              id: "result-1",
              role: "tool",
              toolCallId: FOUND_CALL,
              content: '{"temp_c":11,"conditions":"light rain"}',
            },
          ],
        });
        assert.equal(
          second.events.find((event) => event.type === "RUN_ERROR")?.message,
          undefined,
        );
      },
    );
    assert.equal(gateway.sent.length, 2, "two model calls in all");
    const step = (
      (gateway.sent[1]?.messages ?? []) as { role: string; content: unknown }[]
    ).findLast((entry) => entry.role === "assistant");
    const blocks = (step?.content ?? []) as Json[];
    assert.deepEqual(
      blocks.map((block) => block.type),
      ["server_tool_use", "tool_search_tool_result", "tool_use"],
    );
    // Unchanged, exactly as Anthropic gave them.
    assert.deepEqual(blocks[0], SERVER_USE);
    assert.deepEqual(blocks[1], SEARCH_RESULT);
    assert.equal(blocks[2]?.id, FOUND_CALL);
    // Never an answer to the search's own call: Anthropic refuses one.
    const answeredIds = (
      (gateway.sent[1]?.messages ?? []) as { content: unknown }[]
    )
      .flatMap((entry) =>
        Array.isArray(entry.content) ? (entry.content as Json[]) : [],
      )
      .filter((block) => block.type === "tool_result")
      .map((block) => block.tool_use_id);
    assert.deepEqual(answeredIds, [FOUND_CALL]);
  } finally {
    await gateway.close();
    await mock.stop();
  }
});
