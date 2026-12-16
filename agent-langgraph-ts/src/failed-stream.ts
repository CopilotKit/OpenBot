/**
 * A Responses API stream that fails part way is never ended quietly.
 *
 * FOUND ON OPENBOT CLOUD, 2026-12-15: two ChatGPT-plan runs on this engine got, part way through
 * a streamed answer, `event: response.failed` with `{"response":{"error":{"code":
 * "context_length_exceeded","message":"Your input exceeds the context window of this model. Please
 * adjust your input and try again."}}}`. The openai SDK throws on a stream's `event: error` frame and
 * on data with a top-level `error`, and passes `response.failed` on as ordinary data
 * (openai/core/streaming.js); @langchain/openai 1.8.4 turns only `response.completed` and
 * `response.incomplete` into a chunk and skips every other event (dist/converters/responses.js). So
 * the stream ended with an empty answer and no error: the run ended with no message, and the
 * engine's own compaction for a conversation too long for the model (`context-room.ts`) never ran.
 *
 * Claude Code compacts and carries on when a conversation outgrows the model, and never ends a turn
 * without saying why (code.claude.com/docs/en/errors). So every `response.failed` (and a bare
 * `error` event) is said here as the `event: error` frame the SDK throws on, with the provider's own
 * code, message and type: the error then reaches the run's step, which compacts and asks again for
 * an answer too long for the model, or ends the run saying why. OpenBot's model gateway does the
 * same for every Bot that calls through it; this covers a model at its own address.
 */

/** Whether a frame is a failure the SDK would pass on as data, and its error if it is. */
function failureOf(
  event: string | undefined,
  data: string,
): Record<string, unknown> | undefined {
  if (event === "error") return undefined; // Already thrown on.
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object") return undefined;
  const body = parsed as Record<string, unknown>;
  const type = typeof body.type === "string" ? body.type : event;
  if (type === "response.failed") {
    const response = body.response as Record<string, unknown> | undefined;
    const error = response?.error;
    return error && typeof error === "object"
      ? (error as Record<string, unknown>)
      : { message: "The model's answer failed part way, and said no more." };
  }
  // An `error` event sent as data alone: its fields are the error.
  if (type === "error" && body.error === undefined) {
    const { type: _type, sequence_number: _sequence, ...error } = body;
    return error;
  }
  return undefined;
}

/** One SSE frame said again: a failure as `event: error`, anything else as it came. */
function frameOut(frame: string): string {
  let event: string | undefined;
  const data: string[] = [];
  for (const line of frame.split(/\r?\n/)) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:"))
      data.push(line.slice(5).replace(/^ /, ""));
  }
  if (data.length === 0) return frame;
  const error = failureOf(event, data.join("\n"));
  if (!error) return frame;
  return `event: error\ndata: ${JSON.stringify({ type: "error", error })}`;
}

/** The body of an event stream, every failure in it said as an error the SDK throws on. */
function failuresSaid(
  body: ReadableStream<Uint8Array>,
): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let held = "";
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        held += decoder.decode(chunk, { stream: true });
        const frames = held.split(/\r?\n\r?\n/);
        held = frames.pop() ?? "";
        for (const frame of frames)
          controller.enqueue(encoder.encode(`${frameOut(frame)}\n\n`));
      },
      flush(controller) {
        held += decoder.decode();
        if (held.trim()) controller.enqueue(encoder.encode(frameOut(held)));
      },
    }),
  );
}

/** `inner`, with every event stream it answers said so no failure in it ends quietly. */
export function failedStreamFetch(
  inner: typeof globalThis.fetch,
): typeof globalThis.fetch {
  return async (input, init) => {
    const response = await inner(input, init);
    const type = response.headers.get("content-type") ?? "";
    if (!response.ok || !response.body || !/text\/event-stream/i.test(type))
      return response;
    return new Response(failuresSaid(response.body), {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  };
}
