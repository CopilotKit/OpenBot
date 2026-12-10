/**
 * A model's reasoning, written into its answer text as a tagged block, taken out of the answer.
 *
 * FOUND 10 DEC 2026. Google's hosted Gemma 4 models (`gemma-4-26b-a4b-it`, `gemma-4-31b-it`) on
 * Google's OpenAI-compatible Chat Completions endpoint start their answer with
 * `<thought>…</thought>` in `delta.content`, so a person read the model's thinking as the Bot's
 * reply, and it was saved with it. `include_thoughts: false` does not stop it. The same happens with
 * DeepSeek R1, QwQ, Qwen3, GLM 4.5 and MiniMax M2 behind an OpenAI-compatible server that does not
 * split their `<think>` block out itself (vLLM keeps a reasoning parser for each of them). The
 * families, and why each is here, are in `reasoning-tags.json`, which the Python engines read too
 * (`reasoning_tags.py`).
 *
 * WHAT THE LEADERS DO, AND SO WHAT THIS DOES (each read 2026-12-10):
 *  - The Vercel AI SDK: `extractReasoningMiddleware({ tagName })`, wrapped around the model, moves a
 *    tagged block out of the text into reasoning, streamed or not (ai-sdk.dev/docs/reference/
 *    ai-sdk-core/extract-reasoning-middleware); its DeepSeek R1 guide uses it for hosts that leave
 *    `<think>` in the text.
 *  - LiteLLM: `parse_content_for_reasoning` matches `<think>|<thinking>…</…>` at the very start of
 *    the content and returns it as `reasoning_content`, the rest as `content`
 *    (litellm/litellm_core_utils/prompt_templates/reasoning_utils.py). `reasoning_content` is the
 *    field LiteLLM standardises reasoning to on every provider (docs.litellm.ai/docs/reasoning_content).
 *  - OpenAI's SDKs pass `content` as it came and never parse tags; the Agents SDK reads a Chat
 *    Completions delta's `reasoning_content` (and `reasoning`) as reasoning, and `<think>` in
 *    `content` as answer text (openai-agents-python, models/chatcmpl_stream_handler.py).
 * So: a leading block only, as LiteLLM, by tag name per model family, as the AI SDK; streamed and
 * whole; carried on as `reasoning_content`, which LiteLLM, the AI SDK's OpenAI-compatible provider
 * and OpenAI's Agents SDK all read as reasoning, and every other client ignores, so it is dropped
 * where the protocol carries no reasoning. A tag split across chunks is held until it is whole; a
 * block still open when the answer ends is reasoning, never answer text.
 *
 * Where it runs: the model gateway (every engine, and any Bot that calls through it), a built-in
 * Bot's own calls, and each engine's own model client, so a deployment without the gateway is
 * covered too. Cleaning twice is harmless: a cleaned answer has no leading block left.
 */
import table from "./reasoning-tags.json";

export type ReasoningTagFamily = {
  family: string;
  /** Tag names, without angle brackets. */
  tags: readonly string[];
  /** Sent as `reasoning_effort` where the caller sent none. */
  reasoningEffort?: string;
};

const FAMILIES = table.families.map((row) => ({
  pattern: new RegExp(row.match, "i"),
  family: {
    family: row.family,
    tags: row.tags,
    ...("reasoningEffort" in row && typeof row.reasoningEffort === "string"
      ? { reasoningEffort: row.reasoningEffort }
      : {}),
  } satisfies ReasoningTagFamily,
}));

/** The model's own name, after any namespace a gateway or a host puts in front (`google/…`). */
export function modelName(model: unknown): string | undefined {
  if (typeof model !== "string") return undefined;
  const name = model.trim().split("/").at(-1)?.trim();
  return name || undefined;
}

/** The family a model writes tagged reasoning in, if it is one. */
export function reasoningTagsFor(
  model: unknown,
): ReasoningTagFamily | undefined {
  const name = modelName(model);
  if (!name) return undefined;
  return FAMILIES.find(({ pattern }) => pattern.test(name))?.family;
}

export type Split = { reasoning: string; content: string };

/**
 * One answer's text, told piece by piece: what is reasoning and what is answer. Only blocks at the
 * start of the answer (whitespace around them allowed) are reasoning; once answer text has begun,
 * everything after it is answer, tags and all.
 */
export class ThoughtSplitter {
  private state: "lead" | "inside" | "answer" = "lead";
  private held = "";
  private closing = "";
  private afterBlock = false;
  private readonly openers: string[];

  constructor(tags: readonly string[]) {
    this.openers = tags.map((tag) => `<${tag}>`);
  }

  push(text: string): Split {
    const out: Split = { reasoning: "", content: "" };
    this.held += text;
    for (;;) {
      if (this.state === "answer") {
        out.content += this.held;
        this.held = "";
        return out;
      }
      if (this.state === "inside") {
        const at = this.held.indexOf(this.closing);
        if (at >= 0) {
          out.reasoning += this.held.slice(0, at);
          this.held = this.held.slice(at + this.closing.length);
          this.state = "lead";
          this.afterBlock = true;
          continue;
        }
        const keep = partialSuffix(this.held, this.closing);
        out.reasoning += this.held.slice(0, this.held.length - keep);
        this.held = this.held.slice(this.held.length - keep);
        return out;
      }
      const trimmed = this.held.trimStart();
      if (!trimmed) return out;
      const opener = this.openers.find((tag) => trimmed.startsWith(tag));
      if (opener) {
        this.state = "inside";
        this.closing = `</${opener.slice(1)}`;
        this.held = trimmed.slice(opener.length);
        continue;
      }
      if (this.openers.some((tag) => tag.startsWith(trimmed))) return out;
      this.state = "answer";
      if (this.afterBlock) this.held = trimmed;
    }
  }

  /** The answer has ended: what was held is told, and an open block is reasoning. */
  end(): Split {
    const held = this.held;
    this.held = "";
    if (this.state === "inside") return { reasoning: held, content: "" };
    if (this.state === "lead")
      return {
        reasoning: "",
        content: this.afterBlock ? held.trimStart() : held,
      };
    return { reasoning: "", content: held };
  }
}

/** How long a tail of `text` could be the start of `tag`, to hold until the next piece. */
function partialSuffix(text: string, tag: string): number {
  for (let length = Math.min(tag.length - 1, text.length); length > 0; length--)
    if (tag.startsWith(text.slice(text.length - length))) return length;
  return 0;
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A delta or a message with its split applied: answer as `content`, reasoning added on. */
function apply(target: Json, split: Split, whole: boolean): void {
  if (split.content) target.content = split.content;
  else if (whole) target.content = Array.isArray(target.tool_calls) ? null : "";
  else delete target.content;
  if (split.reasoning) {
    const before =
      typeof target.reasoning_content === "string"
        ? target.reasoning_content
        : "";
    target.reasoning_content = before + split.reasoning;
  }
}

/**
 * A streamed Chat Completions answer (server-sent events) with each choice's leading reasoning
 * block moved from `delta.content` to `delta.reasoning_content`. Lines that aren't a chunk with
 * content go through as they came, byte for byte.
 */
export function chatCompletionsStream(
  family: ReasoningTagFamily,
): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const splitters = new Map<number, ThoughtSplitter>();
  let pending = "";
  let last: Json | undefined;
  const splitter = (index: number) => {
    let found = splitters.get(index);
    if (!found) {
      found = new ThoughtSplitter(family.tags);
      splitters.set(index, found);
    }
    return found;
  };
  // What every choice still holds, as one chunk, before the stream's end.
  const flushed = (): string => {
    const choices: Json[] = [];
    for (const [index, open] of splitters) {
      const split = open.end();
      if (!split.content && !split.reasoning) continue;
      const delta: Json = {};
      apply(delta, split, false);
      choices.push({ index, delta, finish_reason: null });
    }
    splitters.clear();
    if (!choices.length) return "";
    const chunk = {
      ...(last?.id !== undefined ? { id: last.id } : {}),
      object: "chat.completion.chunk",
      ...(last?.created !== undefined ? { created: last.created } : {}),
      ...(last?.model !== undefined ? { model: last.model } : {}),
      choices,
    };
    return `data: ${JSON.stringify(chunk)}\n\n`;
  };
  const line = (text: string): string => {
    const ending = text.endsWith("\r") ? "\r" : "";
    const body = ending ? text.slice(0, -1) : text;
    if (!body.startsWith("data:")) return text;
    const payload = body.slice(5).trim();
    if (payload === "[DONE]") return flushed() + text;
    let chunk: unknown;
    try {
      chunk = JSON.parse(payload);
    } catch {
      return text;
    }
    if (!isObject(chunk) || !Array.isArray(chunk.choices)) return text;
    last = chunk;
    let changed = false;
    chunk.choices.forEach((choice: unknown, position: number) => {
      if (!isObject(choice)) return;
      const index = typeof choice.index === "number" ? choice.index : position;
      const delta = isObject(choice.delta) ? choice.delta : undefined;
      const text =
        typeof delta?.content === "string" ? delta.content : undefined;
      const split =
        text !== undefined
          ? splitter(index).push(text)
          : { reasoning: "", content: "" };
      if (choice.finish_reason != null && splitters.has(index)) {
        const rest = splitters.get(index)?.end();
        splitters.delete(index);
        split.content += rest?.content ?? "";
        split.reasoning += rest?.reasoning ?? "";
      }
      if ((text ?? "") === split.content && !split.reasoning) return;
      const target = delta ?? {};
      apply(target, split, false);
      choice.delta = target;
      changed = true;
    });
    return changed ? `data: ${JSON.stringify(chunk)}${ending}` : text;
  };
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(piece, controller) {
      pending += decoder.decode(piece, { stream: true });
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      if (lines.length)
        controller.enqueue(encoder.encode(`${lines.map(line).join("\n")}\n`));
    },
    flush(controller) {
      pending += decoder.decode();
      const tail = pending ? line(pending) : "";
      const end = flushed();
      if (tail || end)
        controller.enqueue(
          encoder.encode(tail && end ? `${tail}\n\n${end}` : tail + end),
        );
    },
  });
}

/**
 * A whole Chat Completions answer (JSON) with each choice's leading reasoning block moved from
 * `message.content` to `message.reasoning_content`. Undefined: nothing to change.
 */
export function chatCompletionBody(
  text: string,
  family: ReasoningTagFamily,
): string | undefined {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isObject(body) || !Array.isArray(body.choices)) return undefined;
  let changed = false;
  for (const choice of body.choices) {
    const message =
      isObject(choice) && isObject(choice.message) ? choice.message : undefined;
    if (typeof message?.content !== "string") continue;
    const splitter = new ThoughtSplitter(family.tags);
    const first = splitter.push(message.content);
    const rest = splitter.end();
    const split = {
      content: first.content + rest.content,
      reasoning: first.reasoning + rest.reasoning,
    };
    if (split.content === message.content && !split.reasoning) continue;
    apply(message, split, true);
    changed = true;
  }
  return changed ? JSON.stringify(body) : undefined;
}

/**
 * A Chat Completions request with the family's `reasoning_effort` where the caller asked for none
 * and set no thinking of its own. Undefined: nothing to change.
 */
export function withReasoningDefaults(body: unknown): Json | undefined {
  if (!isObject(body)) return undefined;
  const effort = reasoningTagsFor(body.model)?.reasoningEffort;
  if (!effort) return undefined;
  if (body.reasoning_effort !== undefined || body.reasoning !== undefined)
    return undefined;
  const extra = isObject(body.extra_body) ? body.extra_body : undefined;
  const google = isObject(body.google)
    ? body.google
    : isObject(extra?.google)
      ? extra.google
      : undefined;
  if (google?.thinking_config !== undefined) return undefined;
  return { ...body, reasoning_effort: effort };
}

/** Whether a URL is a Chat Completions call. */
function isChatCompletions(url: string): boolean {
  try {
    return new URL(url).pathname
      .replace(/\/+$/, "")
      .endsWith("/chat/completions");
  } catch {
    return false;
  }
}

/**
 * `inner` (the global fetch by default), with every Chat Completions call to a model of a family in
 * `reasoning-tags.json` sent with the family's reasoning effort and answered without the tagged
 * block in its text. Every other call goes as it was built, and its answer comes back as it came.
 */
export function reasoningTagsFetch(inner?: typeof fetch): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const send = inner ?? globalThis.fetch;
    const url = input instanceof Request ? input.url : String(input);
    const method = (
      init?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    if (
      method !== "POST" ||
      typeof init?.body !== "string" ||
      !isChatCompletions(url)
    )
      return send(input, init);
    let asked: unknown;
    try {
      asked = JSON.parse(init.body);
    } catch {
      return send(input, init);
    }
    const family = isObject(asked) ? reasoningTagsFor(asked.model) : undefined;
    if (!family) return send(input, init);
    const defaulted = withReasoningDefaults(asked);
    const response = await send(
      input,
      defaulted ? { ...init, body: JSON.stringify(defaulted) } : init,
    );
    return cleanedAnswer(response, family);
  }) as typeof fetch;
}

/** A Chat Completions answer with the family's tagged reasoning taken out of its text. */
export async function cleanedAnswer(
  response: Response,
  family: ReasoningTagFamily,
): Promise<Response> {
  if (!response.ok || !response.body) return response;
  const type = response.headers.get("content-type")?.toLowerCase() ?? "";
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  const init = {
    status: response.status,
    statusText: response.statusText,
    headers,
  };
  if (type.includes("text/event-stream"))
    return new Response(
      response.body.pipeThrough(chatCompletionsStream(family)),
      init,
    );
  if (!type.includes("json")) return response;
  const text = await response.text();
  return new Response(chatCompletionBody(text, family) ?? text, init);
}
