/**
 * A SERVER TOOL'S CALL AND ITS RESULT TRAVEL TOGETHER, on every request after the one that made them.
 *
 * FOUND ON STAGING (PX-57, Claude Opus 5.5 on a Claude plan, 12 Dec 2026): Claude called one of the
 * Bot's own tools (update_plan) and Anthropic's tool search in the same step. Anthropic doesn't run a
 * server tool called beside a client tool: the response holds the `server_tool_use` with no result,
 * and the result is the first block of the NEXT response, once the client results are sent ("A
 * server_tool_use block and its result block pair up by tool_use_id, not by position: in this flow
 * they arrive in two different responses ... keep the whole exchange in your messages array in
 * order", platform.claude.com/docs/en/agents-and-tools/tool-use/server-tools, "Mixing server tools and
 * client tools in one turn", read 12 Dec 2026). The step after that was refused with a 400:
 * "`tool_search_tool_bm25` tool use with id `srvtoolu_...` was found without a corresponding
 * `tool_search_tool_result` block", and every try after it too.
 *
 * The cause: past the room's trigger the room left out the step that opened with the result and kept
 * the step that searched (each step goes by its own calls).
 *
 * Here the whole exchange runs through the engine as the server drives it, one run per step, each
 * rebuilt from the AG-UI thread and its reasoning values: every request after the split carries the
 * call, the client results alone in the user turn after it, and the result opening the next
 * assistant turn; and where a step holding one half is left out, the other half goes too. Anthropic
 * is replayed by aimock (strict), on 127.0.0.1: no test calls Anthropic.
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
import { serverToolPairsBroken } from "../../shared/server-tool-pairs.ts";
import {
  conversation,
  run,
  threadAfter,
  WEATHER_TOOL,
  withEngine,
} from "./helpers.ts";

const MODEL = "claude-opus-5-5";
const SERVER_CALL = "srvtoolu_01FhjhVQFXgcc1zGhiGa22SV";
const PLAN_CALL = "toolu_0113FhE28hjL7YvijChQVSr9";
const FOUND_CALL = "toolu_01RzC5LoMMvCJf6pymmPcgk1";
const NEXT_CALL = "toolu_01WLPGWXKXHWLCeh1hcECzUK";

const PLAN_TOOL = {
  name: "update_plan",
  description: "Write or update the plan.",
  parameters: {
    type: "object",
    properties: { plan: { type: "string" } },
  },
};

type Json = Record<string, unknown>;

function start(id: string): Json {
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

function thinking(index: number, signature: string): Json[] {
  return [
    {
      type: "content_block_start",
      index,
      content_block: { type: "thinking", thinking: "", signature: "" },
    },
    {
      type: "content_block_delta",
      index,
      delta: { type: "signature_delta", signature },
    },
    { type: "content_block_stop", index },
  ];
}

function call(index: number, id: string, name: string, input: Json): Json[] {
  return [
    {
      type: "content_block_start",
      index,
      content_block: { type: "tool_use", id, name, input: {} },
    },
    {
      type: "content_block_delta",
      index,
      delta: { type: "input_json_delta", partial_json: JSON.stringify(input) },
    },
    { type: "content_block_stop", index },
  ];
}

function end(stop: string): Json[] {
  return [
    {
      type: "message_delta",
      delta: { stop_reason: stop, stop_sequence: null },
      usage: { output_tokens: 40 },
    },
    { type: "message_stop" },
  ];
}

const SEARCH_RESULT = {
  type: "tool_search_tool_result",
  tool_use_id: SERVER_CALL,
  content: {
    type: "tool_search_tool_search_result",
    tool_references: [{ type: "tool_reference", tool_name: "get_weather" }],
  },
};

/** Step 1, as staging got it: thinking, the Bot's own call, then the search, not run. */
const PLANNED_AND_SEARCHING: Json[] = [
  start("msg_01"),
  ...thinking(0, "sig-1"),
  ...call(1, PLAN_CALL, "update_plan", { plan: "1. weather" }),
  {
    type: "content_block_start",
    index: 2,
    content_block: {
      type: "server_tool_use",
      id: SERVER_CALL,
      name: "tool_search_tool_bm25",
      input: {},
    },
  },
  {
    type: "content_block_delta",
    index: 2,
    delta: { type: "input_json_delta", partial_json: '{"query":"weather"}' },
  },
  { type: "content_block_stop", index: 2 },
  ...end("tool_use"),
];

/** Step 2: the search's result first, then thinking and the call to what it found. */
const FOUND_AND_CALLED: Json[] = [
  start("msg_02"),
  { type: "content_block_start", index: 0, content_block: SEARCH_RESULT },
  { type: "content_block_stop", index: 0 },
  ...thinking(1, "sig-2"),
  ...call(2, FOUND_CALL, "get_weather", { city: "Lima" }),
  ...end("tool_use"),
];

/** Step 3: the plan ticked and another call. */
const NEXT_STEP: Json[] = [
  start("msg_03"),
  ...thinking(0, "sig-3"),
  ...call(1, NEXT_CALL, "get_weather", { city: "Quito" }),
  ...end("tool_use"),
];

const ANSWERED: Json[] = [
  start("msg_04"),
  {
    type: "content_block_start",
    index: 0,
    content_block: { type: "text", text: "" },
  },
  {
    type: "content_block_delta",
    index: 0,
    delta: { type: "text_delta", text: "Rain in Lima, sun in Quito." },
  },
  { type: "content_block_stop", index: 0 },
  ...end("end_turn"),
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

/** The last tool result a request carries, as aimock reads the request: which step it asks for. */
const lastResult = (request: unknown) =>
  String(
    (
      (request as { messages?: { role?: string; content?: unknown }[] })
        .messages ?? []
    )
      .filter((entry) => entry.role === "tool")
      .at(-1)?.content ?? "",
  );

/** Every block type a request's messages carry, in order. */
const blockTypes = (request: Json) =>
  ((request.messages ?? []) as { content: unknown }[])
    .flatMap((entry) =>
      Array.isArray(entry.content) ? (entry.content as Json[]) : [],
    )
    .map((block) => block.type);

/** Each call's answer: it names the call, so the replay knows which step is asked for. */
const answerOf = (callId: string) =>
  callId === PLAN_CALL
    ? `Plan updated. Carry on. ${callId}`
    : `{"for":"${callId}"}`;

/**
 * The staging exchange, step by step, as the server drives it: each step a run of its own, rebuilt
 * from the thread the run before handed back. `between` is what happens to the thread before a step
 * (the room the server makes, a resume, a carried turn). What each model call was sent, at OpenBot's
 * model gateway.
 */
async function splitExchange(
  between: (step: number, messages: Message[]) => Message[] = (_, m) => m,
): Promise<Json[]> {
  const mock = new LLMock({ port: 0, strict: true, logLevel: "silent" });
  mock.on(
    { predicate: (request) => lastResult(request) === "" },
    { raw: { wire: "anthropic", events: PLANNED_AND_SEARCHING } },
  );
  for (const [call, events] of [
    [PLAN_CALL, FOUND_AND_CALLED],
    [FOUND_CALL, NEXT_STEP],
    [NEXT_CALL, ANSWERED],
  ] as const)
    mock.on(
      { predicate: (request) => lastResult(request).includes(call) },
      { raw: { wire: "anthropic", events } },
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
        let input: Record<string, unknown> = conversation({
          tools: [PLAN_TOOL, WEATHER_TOOL],
          forwardedProps,
        });
        for (let step = 0; step < 4; step += 1) {
          input = {
            ...input,
            messages: between(step, input.messages as Message[]),
          };
          const done = await run(base, { ...input, runId: `run-${step}` });
          assert.equal(
            done.events.find((event) => event.type === "RUN_ERROR")?.message,
            undefined,
            `step ${step + 1} ran`,
          );
          const thread: Message[] = await threadAfter(input, done.events);
          const asked = thread
            .flatMap((message) =>
              message.role === "assistant"
                ? ((message as { toolCalls?: { id: string }[] }).toolCalls ??
                  [])
                : [],
            )
            .map((toolCall) => toolCall.id)
            .filter(
              (id) =>
                !thread.some(
                  (message) =>
                    message.role === "tool" &&
                    (message as { toolCallId?: string }).toolCallId === id,
                ),
            );
          input = {
            ...input,
            messages: [
              ...thread,
              ...asked.map((id) => ({
                id: `result-${id}`,
                role: "tool" as const,
                toolCallId: id,
                content: answerOf(id),
              })),
            ],
          };
        }
      },
    );
    return gateway.sent;
  } finally {
    await gateway.close();
    await mock.stop();
  }
}

function assertPairsWhole(sent: Json[]): void {
  assert.equal(sent.length, 4, "four model calls in all");
  for (const [index, request] of sent.entries())
    assert.deepEqual(
      serverToolPairsBroken(
        (request.messages ?? []) as Parameters<typeof serverToolPairsBroken>[0],
      ),
      [],
      `request ${index + 1} keeps every server tool's call with its result, or neither`,
    );
}

/** The thread without the step that made `callId`, and its results: as a room leaves a step out. */
function withoutStepOf(messages: Message[], callId: string): Message[] {
  const step = messages.find((message) =>
    ((message as { toolCalls?: { id: string }[] }).toolCalls ?? []).some(
      (toolCall) => toolCall.id === callId,
    ),
  ) as { id: string; toolCalls?: { id: string }[] } | undefined;
  if (!step) return messages;
  const calls = new Set((step.toolCalls ?? []).map((toolCall) => toolCall.id));
  return messages.filter(
    (message) =>
      message.id !== step.id &&
      !(
        message.role === "tool" &&
        calls.has(String((message as { toolCallId?: string }).toolCallId))
      ),
  );
}

test("Claude: a search called beside the Bot's own tool keeps its call and its later result whole on every later step", async () => {
  const sent = await splitExchange();
  assertPairsWhole(sent);
  // Nothing made room: every request after the split carries the search, unchanged, and its result.
  for (const request of sent.slice(1))
    assert.ok(blockTypes(request).includes("server_tool_use"));
  for (const request of sent.slice(2)) {
    const opened = (
      (request.messages ?? []) as { role: string; content: unknown }[]
    ).find(
      (entry) =>
        entry.role === "assistant" &&
        Array.isArray(entry.content) &&
        (entry.content as Json[])[0]?.type === "tool_search_tool_result",
    );
    assert.deepEqual(
      (opened?.content as Json[] | undefined)?.[0],
      SEARCH_RESULT,
      "the next turn opens with the search's result, unchanged",
    );
  }
});

/*
 * THE STAGING SHAPE (PX-57): past the room's trigger, old steps are left out of what is sent, each by
 * its own calls (shared/context-room.ts on the server, context-room.ts here). The step that searched
 * and the step its result opened are two steps: the room left one out and kept the other, and the
 * request broke the pair. Here the step that opened with the result is left out before the last
 * step, and in the other case the step that searched.
 */
test("Claude: where the step holding a search's result is left out, its call goes too", async () => {
  const sent = await splitExchange((step, messages) =>
    step === 3 ? withoutStepOf(messages, FOUND_CALL) : messages,
  );
  assertPairsWhole(sent);
  assert.ok(!blockTypes(sent[3] ?? {}).includes("server_tool_use"));
});

test("Claude: where the step holding a search's call is left out, its result goes too", async () => {
  const sent = await splitExchange((step, messages) =>
    step === 3 ? withoutStepOf(messages, PLAN_CALL) : messages,
  );
  assertPairsWhole(sent);
  assert.ok(!blockTypes(sent[3] ?? {}).includes("tool_search_tool_result"));
});
