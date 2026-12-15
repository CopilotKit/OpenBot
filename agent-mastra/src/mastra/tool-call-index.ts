/**
 * A missing tool-call `index` filled in on a compatible endpoint's streamed chat chunks.
 *
 * Some OpenAI-compatible endpoints (Gemini's, notably) leave `index` off
 * `choices[].delta.tool_calls[]`, and `@ai-sdk/openai`'s chat-chunk schema requires it, so the run
 * failed with "Type validation failed" before the first tool call landed. The SDK parses each chunk
 * inside its own stream, so there is no later seam to fix one up at: the response body is the place.
 * `withDefaultToolCallIndexes` wraps the fetch this Bot's model client is given and rewrites only
 * the event-stream lines that carry a chunk with a missing index; every other line, and every
 * response that is not an event stream, passes through as it came.
 */

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * A streamed chat-completion chunk with any tool-call delta that omits `index` given one.
 *
 * The index a call sits at in its array is the index the schema wants, so that is what a missing
 * one becomes. A chunk that needs nothing is returned untouched, and so is anything that is not a
 * chunk at all.
 */
export function normalizeChatCompletionChunk(chunk: unknown): unknown {
  if (!isObject(chunk) || !Array.isArray(chunk.choices)) return chunk;
  let changed = false;
  const choices = chunk.choices.map((choice) => {
    if (!isObject(choice) || !isObject(choice.delta)) return choice;
    const delta = choice.delta;
    if (!Array.isArray(delta.tool_calls)) return choice;
    let callsChanged = false;
    const toolCalls = delta.tool_calls.map((call, index) => {
      if (!isObject(call) || typeof call.index === "number") return call;
      callsChanged = true;
      return { ...call, index };
    });
    if (!callsChanged) return choice;
    changed = true;
    return { ...choice, delta: { ...delta, tool_calls: toolCalls } };
  });
  return changed ? { ...chunk, choices } : chunk;
}

/** One event-stream line with any tool-call delta that omits `index` given one, otherwise as is. */
function normalizeLine(line: string): string {
  const ending = line.endsWith("\r\n")
    ? "\r\n"
    : line.endsWith("\n")
      ? "\n"
      : "";
  const content = ending ? line.slice(0, -ending.length) : line;
  if (!content.startsWith("data:")) return line;
  const payload = content.slice("data:".length).trimStart();
  if (payload === "" || payload === "[DONE]") return line;
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return line;
  }
  const normalized = normalizeChatCompletionChunk(parsed);
  return normalized === parsed
    ? line
    : `data: ${JSON.stringify(normalized)}${ending}`;
}

/**
 * `inner` (the global fetch by default), with each event-stream response's chunks repaired before
 * the AI SDK validates them. A line split across reads is held until its newline arrives, so a chunk
 * cut mid-line is still repaired.
 */
export function withDefaultToolCallIndexes(inner?: typeof fetch): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const response = await (inner ?? globalThis.fetch)(input, init);
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.includes("text/event-stream") || !response.body) {
      return response;
    }
    let buffer = "";
    const body = response.body
      .pipeThrough(new TextDecoderStream())
      .pipeThrough(
        new TransformStream<string, string>({
          transform(text, controller) {
            buffer += text;
            let newline = buffer.indexOf("\n");
            while (newline !== -1) {
              controller.enqueue(normalizeLine(buffer.slice(0, newline + 1)));
              buffer = buffer.slice(newline + 1);
              newline = buffer.indexOf("\n");
            }
          },
          flush(controller) {
            if (buffer.length > 0) controller.enqueue(normalizeLine(buffer));
          },
        }),
      )
      .pipeThrough(new TextEncoderStream());
    // A repaired line is longer than the one it replaces, so the length the endpoint sent is wrong.
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }) as typeof fetch;
}
