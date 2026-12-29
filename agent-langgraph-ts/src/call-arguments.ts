/**
 * Every function call in a Responses API stream reaches LangChain with its arguments in deltas,
 * however the provider sent them.
 *
 * The Responses API streams a function call as `response.output_item.added` (its arguments `""`),
 * then `response.function_call_arguments.delta` events, then `response.function_call_arguments.done`
 * and `response.output_item.done`, each carrying the whole arguments
 * (developers.openai.com/api/docs/guides/function-calling, read 18 Dec 2026). But for an answer with
 * two or more calls, the ChatGPT plan's Codex backend sends no deltas at all: each call's arguments
 * arrive once, whole, on its `.done` events, and `response.completed` has an empty `output`. Captured
 * live by TauricResearch/TradingAgents#1672 (10 Nov 2026), pydantic/pydantic-ai#9996 and
 * BerriAI/litellm#45348; BerriAI/litellm#53159 captured the same shape from api.openai.com itself.
 *
 * @langchain/openai 1.8.4 builds a call from `output_item.added` and the deltas alone
 * (dist/converters/responses.js), so every such call reached its tool with `{}`. FOUND IN OPENBOT
 * DOGFOODING, 18 Dec 2026: 177 of 177 calls in answers with several calls lost their arguments.
 *
 * So whatever part of a call's arguments no delta carried is said as one more
 * `response.function_call_arguments.delta`, just before the `.done` event that carried it: what
 * LiteLLM's proxy does for the same backend (BerriAI/litellm#45356), and what langchain-openai for
 * Python does as it reads the stream since 1.8.1 (`_remaining_function_call_arguments`). A call whose
 * deltas already carried everything gets nothing more, so nothing is said twice. Every other event
 * passes on as it came. OpenBot's model gateway does the same for every Bot that calls through it;
 * this covers a model at its own address.
 */

type Event = Record<string, unknown>;

function parsed(data: string): Event | undefined {
  try {
    const value = JSON.parse(data) as unknown;
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Event)
      : undefined;
  } catch {
    return undefined;
  }
}

function functionCall(value: unknown): Event | undefined {
  return value &&
    typeof value === "object" &&
    (value as Event).type === "function_call"
    ? (value as Event)
    : undefined;
}

/** The body of a Responses event stream, each function call's arguments all said in deltas. */
export function argumentsInDeltas(
  body: ReadableStream<Uint8Array>,
): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  /** Each call's arguments the stream has said so far, by its item id. */
  const said = new Map<string, string>();
  let held = "";

  /** The delta to say before `event` for the part of `whole` no delta has carried, or "". */
  const missing = (event: Event, itemId: unknown, whole: unknown): string => {
    if (typeof itemId !== "string" || typeof whole !== "string") return "";
    const before = said.get(itemId) ?? "";
    said.set(itemId, whole);
    // Arguments the deltas said differently are left as they were said: never said twice.
    if (whole.length <= before.length || !whole.startsWith(before)) return "";
    const delta = {
      type: "response.function_call_arguments.delta",
      ...(typeof event.sequence_number === "number"
        ? { sequence_number: event.sequence_number }
        : {}),
      item_id: itemId,
      output_index: event.output_index,
      delta: whole.slice(before.length),
    };
    return `event: ${delta.type}\ndata: ${JSON.stringify(delta)}\n\n`;
  };

  /** One frame, with the delta it needs said first. */
  const frameOut = (frame: string): string => {
    const data: string[] = [];
    for (const line of frame.split(/\r?\n/))
      if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    const event = data.length ? parsed(data.join("\n")) : undefined;
    if (!event) return frame;
    switch (event.type) {
      case "response.output_item.added": {
        const item = functionCall(event.item);
        if (item && typeof item.id === "string")
          said.set(
            item.id,
            typeof item.arguments === "string" ? item.arguments : "",
          );
        return frame;
      }
      case "response.function_call_arguments.delta":
        if (
          typeof event.item_id === "string" &&
          typeof event.delta === "string"
        )
          said.set(
            event.item_id,
            (said.get(event.item_id) ?? "") + event.delta,
          );
        return frame;
      case "response.function_call_arguments.done":
        return missing(event, event.item_id, event.arguments) + frame;
      case "response.output_item.done": {
        const item = functionCall(event.item);
        return item ? missing(event, item.id, item.arguments) + frame : frame;
      }
      default:
        return frame;
    }
  };

  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        held += decoder.decode(chunk, { stream: true });
        let out = "";
        for (;;) {
          const at = /\r?\n\r?\n/.exec(held);
          if (!at) break;
          const end = at.index + at[0].length;
          out += frameOut(held.slice(0, end));
          held = held.slice(end);
        }
        if (out) controller.enqueue(encoder.encode(out));
      },
      flush(controller) {
        held += decoder.decode();
        if (held) controller.enqueue(encoder.encode(frameOut(held)));
      },
    }),
  );
}

/** `inner`, with every event stream it answers carrying each call's arguments in deltas. */
export function callArgumentsFetch(
  inner: typeof globalThis.fetch,
): typeof globalThis.fetch {
  return async (input, init) => {
    const response = await inner(input, init);
    const type = response.headers.get("content-type") ?? "";
    if (!response.ok || !response.body || !/text\/event-stream/i.test(type))
      return response;
    return new Response(argumentsInDeltas(response.body), {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  };
}
