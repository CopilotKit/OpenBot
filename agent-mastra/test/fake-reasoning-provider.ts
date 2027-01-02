/**
 * A model provider on 127.0.0.1 that streams each wire's reasoning as the real API does, records
 * every request, and refuses what the real API refuses when reasoning comes back wrong.
 *
 * The same wire shapes as the TypeScript engine's fake (agent-langgraph-ts/test/fake-provider.ts),
 * for the two wires this Bot reasons on:
 *  - Anthropic Messages: a thinking block opened empty, its text as `thinking_delta`, then its
 *    `signature_delta`; then the step's words and `tool_use` blocks. A thinking block sent back with
 *    a signature this provider never gave out is refused, in Anthropic's words: a block comes back
 *    complete and unmodified
 *    (https://platform.claude.com/docs/en/build-with-claude/extended-thinking#preserving-thinking-blocks).
 *  - OpenAI Responses: a reasoning item before the step's words and calls, with `encrypted_content`
 *    only when the request asked for it (`include: ["reasoning.encrypted_content"]`). A stateless
 *    request (`store: false`) that names a reasoning item by id alone, with nothing for the id to
 *    name, is refused in OpenAI's words; so is encrypted content it never issued
 *    (https://developers.openai.com/cookbook/examples/responses_api/reasoning_items).
 */

export type Call = { id: string; name: string; args: Record<string, unknown> };
export type Step = {
  text?: string;
  calls?: Call[];
  /** Claude's thinking blocks, each with its signature; empty text, as Opus 5.5 sends by default. */
  thinking?: { thinking: string; signature: string }[];
  /** Responses reasoning items. */
  reasoning?: { id: string; encrypted: string }[];
  /**
   * Responses API: a message marked `phase: "commentary"` (a line about the work, such as the
   * preamble before a call), after the reasoning and before the step's words and calls.
   */
  commentary?: string;
  /** Responses API: the `phase` the step's words (`text`) are marked with; none by default. */
  phase?: "commentary" | "final_answer";
};
export type Recorded = {
  path: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  refused?: unknown;
};

const named = (name: string, value: unknown) =>
  `event: ${name}\ndata: ${JSON.stringify(value)}\n\n`;

function stream(frames: string[]): Response {
  return new Response(frames.join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

function anthropic(body: Record<string, unknown>, step: Step): Response {
  const frames = [
    named("message_start", {
      type: "message_start",
      message: {
        id: "msg_fake",
        type: "message",
        role: "assistant",
        model: String(body.model),
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 3, output_tokens: 0 },
      },
    }),
  ];
  let index = 0;
  const block = (start: unknown, deltas: unknown[]) => {
    frames.push(
      named("content_block_start", {
        type: "content_block_start",
        index,
        content_block: start,
      }),
      ...deltas.map((delta) =>
        named("content_block_delta", {
          type: "content_block_delta",
          index,
          delta,
        }),
      ),
      named("content_block_stop", { type: "content_block_stop", index }),
    );
    index += 1;
  };
  for (const thought of step.thinking ?? [])
    block({ type: "thinking", thinking: "", signature: "" }, [
      { type: "thinking_delta", thinking: thought.thinking },
      { type: "signature_delta", signature: thought.signature },
    ]);
  if (step.text)
    block({ type: "text", text: "" }, [
      { type: "text_delta", text: step.text },
    ]);
  for (const call of step.calls ?? [])
    block({ type: "tool_use", id: call.id, name: call.name, input: {} }, [
      { type: "input_json_delta", partial_json: JSON.stringify(call.args) },
    ]);
  frames.push(
    named("message_delta", {
      type: "message_delta",
      delta: {
        stop_reason: step.calls?.length ? "tool_use" : "end_turn",
        stop_sequence: null,
      },
      usage: { output_tokens: 2 },
    }),
    named("message_stop", { type: "message_stop" }),
  );
  return stream(frames);
}

function responses(body: Record<string, unknown>, step: Step): Response {
  const encrypted =
    Array.isArray(body.include) &&
    body.include.includes("reasoning.encrypted_content");
  const shell = {
    id: "resp_fake",
    object: "response",
    created_at: 0,
    model: String(body.model),
    parallel_tool_calls: true,
    tool_choice: "auto",
    tools: [],
  };
  const events: Record<string, unknown>[] = [
    {
      type: "response.created",
      response: { ...shell, status: "in_progress", output: [] },
    },
  ];
  const output: Record<string, unknown>[] = [];
  /** An output item opened; its index. */
  const item = (added: Record<string, unknown>) => {
    const output_index = output.length;
    events.push({
      type: "response.output_item.added",
      output_index,
      item: added,
    });
    return output_index;
  };
  for (const reasoning of step.reasoning ?? []) {
    const done = {
      id: reasoning.id,
      type: "reasoning",
      summary: [],
      ...(encrypted ? { encrypted_content: reasoning.encrypted } : {}),
    };
    const output_index = item({
      id: reasoning.id,
      type: "reasoning",
      summary: [],
    });
    events.push({
      type: "response.output_item.done",
      output_index,
      item: done,
    });
    output.push(done);
  }
  // Each message item marked with its phase when it has one, on the item as it opens and as it is
  // done, as the Responses API streams it.
  const messages: { id: string; text: string; phase?: string }[] = [
    ...(step.commentary
      ? [
          {
            id: "msg_fake_commentary",
            text: step.commentary,
            phase: "commentary",
          },
        ]
      : []),
    ...(step.text
      ? [
          {
            id: "msg_fake",
            text: step.text,
            ...(step.phase ? { phase: step.phase } : {}),
          },
        ]
      : []),
  ];
  for (const message of messages) {
    const done = {
      id: message.id,
      type: "message",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text: message.text, annotations: [] }],
      ...(message.phase ? { phase: message.phase } : {}),
    };
    const output_index = item({ ...done, status: "in_progress", content: [] });
    events.push(
      {
        type: "response.content_part.added",
        output_index,
        item_id: message.id,
        content_index: 0,
        part: { type: "output_text", text: "", annotations: [] },
      },
      {
        type: "response.output_text.delta",
        output_index,
        item_id: message.id,
        content_index: 0,
        delta: message.text,
        logprobs: [],
      },
      {
        type: "response.output_text.done",
        output_index,
        item_id: message.id,
        content_index: 0,
        text: message.text,
        logprobs: [],
      },
      { type: "response.output_item.done", output_index, item: done },
    );
    output.push(done);
  }
  for (const call of step.calls ?? []) {
    const args = JSON.stringify(call.args);
    const done = {
      id: `fc_${call.id}`,
      type: "function_call",
      status: "completed",
      call_id: call.id,
      name: call.name,
      arguments: args,
    };
    const output_index = item({
      ...done,
      status: "in_progress",
      arguments: "",
    });
    events.push(
      {
        type: "response.function_call_arguments.delta",
        output_index,
        item_id: done.id,
        delta: args,
      },
      {
        type: "response.function_call_arguments.done",
        output_index,
        item_id: done.id,
        arguments: args,
      },
      { type: "response.output_item.done", output_index, item: done },
    );
    output.push(done);
  }
  events.push({
    type: "response.completed",
    response: {
      ...shell,
      status: "completed",
      output,
      usage: {
        input_tokens: 3,
        input_tokens_details: { cached_tokens: 0 },
        output_tokens: 2,
        output_tokens_details: { reasoning_tokens: 1 },
        total_tokens: 5,
      },
    },
  });
  return stream(
    events.map((event, index) =>
      named(String(event.type), { ...event, sequence_number: index }),
    ),
  );
}

const anthropicError = (message: string) => ({
  type: "error",
  error: { type: "invalid_request_error", message },
});
const openaiError = (message: string) => ({
  error: { message, type: "invalid_request_error", param: "input", code: null },
});

/** What the real API refuses of a request, in its own words; undefined where it would answer. */
function refusal(
  path: string,
  body: Record<string, unknown>,
  signed: ReadonlySet<string>,
  issued: ReadonlySet<string>,
): { status: number; body: unknown } | undefined {
  if (path.endsWith("/messages")) {
    const messages = (body.messages ?? []) as {
      role?: string;
      content?: unknown;
    }[];
    for (const [index, message] of messages.entries()) {
      if (message.role !== "assistant" || !Array.isArray(message.content))
        continue;
      for (const [at, block] of (
        message.content as Record<string, unknown>[]
      ).entries())
        if (block.type === "thinking" && !signed.has(String(block.signature)))
          return {
            status: 400,
            body: anthropicError(
              `messages.${index}.content.${at}: Invalid \`signature\` in \`thinking\` block`,
            ),
          };
    }
  }
  if (path.endsWith("/responses")) {
    for (const item of (body.input ?? []) as Record<string, unknown>[]) {
      const byIdAlone =
        item.type === "item_reference" ||
        (item.type === "reasoning" && !item.encrypted_content);
      if (byIdAlone && body.store === false)
        return {
          status: 404,
          body: openaiError(
            `Item with id '${String(item.id)}' not found. Items are not persisted when \`store\` is set to false. Try again with \`store\` set to true, or remove this item from your input.`,
          ),
        };
      if (
        item.type === "reasoning" &&
        typeof item.encrypted_content === "string" &&
        !issued.has(item.encrypted_content)
      )
        return {
          status: 400,
          body: openaiError(
            "The encrypted content for item could not be verified.",
          ),
        };
    }
  }
  return undefined;
}

export type FakeProvider = {
  url: string;
  requests: Recorded[];
  stop: () => Promise<void>;
};

/**
 * A provider that answers request N with `steps[N]`, refusing what the real API refuses.
 * `givenBefore`: thinking signatures and encrypted reasoning this provider gave out on earlier runs,
 * to any of its models. Each provider takes back what it issued for any of its own models and
 * leaves out, without an error, what the model asked can't read (Anthropic: "Switch models and
 * back"; OpenAI: "the API omits incompatible reasoning"); only what it never issued is refused.
 */
export function fakeReasoningProvider(
  steps: Step[],
  givenBefore: string[] = [],
): FakeProvider {
  const requests: Recorded[] = [];
  const signed = new Set<string>(givenBefore);
  const issued = new Set<string>(givenBefore);
  let answered = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 60,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      const body = (await request.json()) as Record<string, unknown>;
      const recorded: Recorded = {
        path,
        headers: Object.fromEntries(request.headers.entries()),
        body,
      };
      requests.push(recorded);
      const refused = refusal(path, body, signed, issued);
      if (refused) {
        recorded.refused = refused.body;
        return Response.json(refused.body, { status: refused.status });
      }
      const step = steps[answered];
      answered += 1;
      if (!step)
        return Response.json(openaiError("no more steps"), { status: 500 });
      for (const thought of step.thinking ?? []) signed.add(thought.signature);
      if (
        Array.isArray(body.include) &&
        body.include.includes("reasoning.encrypted_content")
      )
        for (const item of step.reasoning ?? []) issued.add(item.encrypted);
      if (path.endsWith("/messages")) return anthropic(body, step);
      if (path.endsWith("/responses")) return responses(body, step);
      return Response.json(openaiError(`no route ${path}`), { status: 404 });
    },
  });
  return {
    url: server.url.toString(),
    requests,
    stop: () => server.stop(true),
  };
}
