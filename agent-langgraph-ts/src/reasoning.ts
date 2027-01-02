/**
 * The model's reasoning, carried with the step it belongs to from one run to the next.
 *
 * WHY. Every step of a turn is a run of its own: the run ends at the step's calls, the caller runs
 * them and sends the whole thread back, and the next step is built from that thread (`history.ts`).
 * The thread kept each step's words and calls and nothing else, so every step after the first was
 * sent without the reasoning that planned it, and worked its plan out again. Measured live on
 * 11 December 2026: on GPT-6.1 Sol at high effort a six-step task took 37.1 s with the reasoning
 * dropped and 14.2 s with it carried, and wrote 3.3x the output (14 of 15 later steps reasoned
 * again); on Claude Opus 5.5 at high, steps 2 and 3 wrote 1,195 to 1,633 tokens in 10 to 14 s
 * dropped, and 89 to 590 tokens in 1 to 5 s carried.
 *
 * WHAT EACH PROVIDER ASKS.
 *  - OpenAI (and xAI) Responses: the reasoning items of a step must be passed back with its calls;
 *    stateless (`store: false`), each with its `encrypted_content`
 *    (https://developers.openai.com/cookbook/examples/responses_api/reasoning_items).
 *  - Anthropic: the step's assistant content "exactly as received", thinking blocks complete and
 *    unmodified, and on the models with preserved thinking each block is checked against everything
 *    before it, text before it in its own message included
 *    (https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks).
 *  - Gemini: each step's first call with its thought signature, which travels on the call itself
 *    (`thought-signatures.ts`), as AG-UI's `ToolCall.encryptedValue`.
 *
 * HOW, THE AG-UI WAY, so a caller that knows nothing of OpenBot carries it the same: the step's
 * artefact is a REASONING_ENCRYPTED_VALUE on the step's assistant message (`subtype: "message"`,
 * `entityId` the message's id), which AG-UI says a consumer stores with the message and returns
 * unmodified in later run input (https://docs.ag-ui.com/spec/draft/events/reasoning). The value is
 * opaque to everyone but this engine: JSON naming its format, the provider family and the model
 * that wrote it, and the provider's own parts. A value from another family, or for OpenAI another
 * model, is never sent on (AG-UI: "MUST NOT pass an encryptedValue to anything other than the
 * producer that issued it"); the step is then sent as before.
 */
import { ChatAnthropic } from "@langchain/anthropic";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { AIMessage, type BaseMessage } from "@langchain/core/messages";
import { ChatOpenAI } from "@langchain/openai";
import { familyOf, type RoutePolicy } from "../../shared/model-call-policy.ts";
import { isWorkingPhase, WORKING_PHASE } from "../../shared/progress-update.ts";

/** The format of this engine's reasoning values. A value of another format is not this engine's. */
export const REASONING_FORMAT = "openbot.reasoning/1";

/** The providers whose reasoning this engine carries on the step's message. */
export type ReasoningFamily = "anthropic" | "responses";

type Part = Record<string, unknown>;

type Artefact = {
  format: typeof REASONING_FORMAT;
  family: ReasoningFamily;
  model: string;
  parts: Part[];
};

/** The model a chat model was built for, by its provider's name. */
function modelOf(model: BaseChatModel): string {
  const named =
    (model as { model?: unknown }).model ??
    (model as { modelName?: unknown }).modelName;
  return typeof named === "string" ? named : "";
}

/**
 * The route each chat model was built for (shared/model-call-policy.json), set where the model is
 * made (models.ts): the provider's own row behind OpenBot's gateway, or the row for the address a
 * key dials. A model made elsewhere (a test's) has none, and carries no reasoning on its message.
 */
const routes = new WeakMap<BaseChatModel, RoutePolicy>();

/** Say which route a chat model calls (models.ts). */
export function onRoute<T extends BaseChatModel>(
  model: T,
  route: RoutePolicy,
): T {
  routes.set(model, route);
  return model;
}

/** The route a chat model calls, where it was made with one. */
export function routeOf(model: BaseChatModel): RoutePolicy | undefined {
  return routes.get(model);
}

/**
 * Whose reasoning a run's model writes, where this engine carries it on the step's message, as the
 * provider table says the route carries it (`reasoning.carry`): an encrypted reasoning item on a
 * model asked on the Responses API, a signed block on Claude. Chat Completions hands no reasoning
 * back, and Gemini's thought signature travels on its calls (thought-signatures.ts).
 */
export function reasoningFamily(
  model: BaseChatModel,
): ReasoningFamily | undefined {
  const carry = routeOf(model)?.reasoning.carry;
  if (carry === "signed_block" && model instanceof ChatAnthropic)
    return "anthropic";
  if (
    carry === "encrypted_item" &&
    model instanceof ChatOpenAI &&
    (model as { useResponsesApi?: unknown }).useResponsesApi === true
  )
    return "responses";
  return undefined;
}

/**
 * A block the provider ran itself inside Claude's turn: its call (`server_tool_use`) and its result
 * (`tool_search_tool_result` and every other `*_tool_result` an assistant turn carries; a
 * `tool_result` is the caller's). Anthropic's tool search runs this way, so the model searches and
 * calls what it found in one response, and "on the next request, pass the assistant's content back
 * unchanged, including the server_tool_use and tool_search_tool_result blocks"
 * (platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool, read 12 Dec 2026). Kept
 * with the step's thinking, so every later step sends them back as the model wrote them.
 */
function providerRan(type: unknown): boolean {
  const name = String(type ?? "");
  return (
    name === "server_tool_use" ||
    (name.endsWith("_tool_result") && name !== "tool_result")
  );
}

/** A block of Claude's content as it is sent back: its own fields, without LangChain's stream index. */
function anthropicPart(
  block: Part,
  /** A streamed call's input, gathered from its `input_json_delta` parts, by the block's index. */
  inputs: ReadonlyMap<unknown, string> = new Map(),
): Part | undefined {
  if (block.type === "server_tool_use") {
    if (typeof block.id !== "string") return undefined;
    let input: unknown = block.input;
    const streamed = inputs.get(block.index);
    if (typeof input !== "object" || input === null) {
      try {
        input = JSON.parse(
          streamed ?? (typeof input === "string" ? input : "") ?? "",
        );
      } catch {
        // An input that can't be read can't go back unchanged: the step is kept without it.
        return undefined;
      }
    }
    return { type: "server_tool_use", id: block.id, name: block.name, input };
  }
  if (providerRan(block.type)) {
    const { index: _index, ...rest } = block;
    return rest;
  }
  switch (block.type) {
    case "thinking":
      return {
        type: "thinking",
        thinking: typeof block.thinking === "string" ? block.thinking : "",
        signature: typeof block.signature === "string" ? block.signature : "",
      };
    case "redacted_thinking":
      return { type: "redacted_thinking", data: block.data };
    case "text":
      return typeof block.text === "string" && block.text
        ? { type: "text", text: block.text }
        : undefined;
    case "tool_use":
      // The call's input is the thread's own (its `toolCalls`), put back by @langchain/anthropic.
      return typeof block.id === "string"
        ? { type: "tool_use", id: block.id, name: block.name, input: "" }
        : undefined;
    default:
      return undefined;
  }
}

/**
 * THE STEP'S WORKING LINES GO BACK TO THE MODEL AS IT WROTE THEM. A message the model marked
 * `phase: "commentary"` is said to the person as a progress line, not as the step's words
 * (working-lines.ts), so the thread's message for the step no longer holds it. The model still
 * wrote it, and OpenAI asks for it back as it was: "If you replay assistant history manually,
 * preserve each original `phase` value. Missing or dropped `phase` can cause preambles to be treated
 * as final answers" (developers.openai.com/api/docs/guides/reasoning, read 1 Jan 2027). So it rides
 * in the step's reasoning value, each line a message item marked as commentary, after the step's
 * reasoning items and before its words and calls, as the model's output has them.
 */
const workingLines = new WeakMap<BaseMessage, readonly string[]>();

/** The working lines a step said to the person as progress lines, carried with its reasoning. */
export function withWorkingLines<T extends BaseMessage>(
  step: T,
  lines: readonly string[],
): T {
  if (lines.length > 0) workingLines.set(step, [...lines]);
  return step;
}

/** A working line as the Responses API's own message item: the model's words, marked as commentary. */
function commentaryItem(text: string): Part {
  return {
    type: "message",
    role: "assistant",
    content: [{ type: "output_text", text, annotations: [] }],
    phase: WORKING_PHASE,
  };
}

/** A kept message item's words. */
function wordsOfItem(item: Part): string {
  const content = Array.isArray(item.content) ? (item.content as Part[]) : [];
  return content
    .map((part) => (typeof part?.text === "string" ? part.text : ""))
    .join("");
}

/** A commentary message item as it is kept: its words and its phase, nothing of the provider's ids. */
function keptCommentary(item: Part): Part | undefined {
  if (item?.type !== "message" || !isWorkingPhase(item.phase)) return undefined;
  const content = Array.isArray(item.content) ? (item.content as Part[]) : [];
  const text = content
    .map((part) =>
      part?.type === "output_text" && typeof part.text === "string"
        ? part.text
        : "",
    )
    .join("");
  return text ? commentaryItem(text) : undefined;
}

/** A Responses reasoning item as it is sent back, stateless: with its encrypted content. */
function reasoningItem(item: Part): Part | undefined {
  if (item.type !== "reasoning") return undefined;
  if (typeof item.encrypted_content !== "string" || !item.encrypted_content)
    return undefined;
  return {
    type: "reasoning",
    ...(typeof item.id === "string" ? { id: item.id } : {}),
    summary: Array.isArray(item.summary)
      ? (item.summary as Part[]).map(({ index: _index, ...rest }) => rest)
      : [],
    encrypted_content: item.encrypted_content,
  };
}

/**
 * The reasoning value of one step, as the model answered it, or undefined where the step carries
 * none: Claude's content in order (thinking, redacted thinking, its words and its calls) when it
 * thought; the Responses API's reasoning items, each with its encrypted content.
 */
export function reasoningOf(
  answer: BaseMessage,
  model: BaseChatModel,
): string | undefined {
  const family = reasoningFamily(model);
  if (!family) return undefined;
  let parts: Part[] = [];
  if (family === "anthropic") {
    if (!Array.isArray(answer.content)) return undefined;
    const blocks = answer.content as Part[];
    // A streamed provider-run call's input arrives in parts beside it, by the block's index.
    const inputs = new Map<unknown, string>();
    for (const block of blocks)
      if (
        block &&
        typeof block === "object" &&
        block.type === "input_json_delta" &&
        typeof block.input === "string"
      )
        inputs.set(
          block.index,
          `${inputs.get(block.index) ?? ""}${block.input}`,
        );
    parts = blocks.flatMap((block) => {
      const part =
        block && typeof block === "object"
          ? anthropicPart(block, inputs)
          : undefined;
      return part ? [part] : [];
    });
    if (
      !parts.some(
        (part) =>
          part.type === "thinking" ||
          part.type === "redacted_thinking" ||
          providerRan(part.type),
      )
    )
      return undefined;
  } else {
    // The whole answer's output items, as the stream's `response.completed` gives them; else the one
    // reasoning item LangChain gathers from the stream's deltas.
    const output = (answer.response_metadata as { output?: unknown })?.output;
    const listed = Array.isArray(output) ? (output as Part[]) : [];
    const gathered = (
      answer.additional_kwargs as { reasoning?: Part } | undefined
    )?.reasoning;
    const items: Part[] = listed.some((item) => item?.type === "reasoning")
      ? listed.filter((item) => item?.type === "reasoning")
      : gathered && typeof gathered === "object"
        ? [{ ...gathered, type: "reasoning" }]
        : [];
    const working = workingLines.get(answer) ?? [];
    // In the order the output lists them where it does; the Codex backend lists none, so there the
    // reasoning first and then the lines, as the stream said them.
    const inOrder =
      working.length > 0 &&
      listed.filter((item) => keptCommentary(item)).length === working.length;
    parts = inOrder
      ? listed.flatMap((item) => {
          const part =
            item?.type === "reasoning"
              ? reasoningItem(item)
              : keptCommentary(item);
          return part ? [part] : [];
        })
      : [
          ...items.flatMap((item) => {
            const part = reasoningItem(item);
            return part ? [part] : [];
          }),
          ...working.map(commentaryItem),
        ];
    if (parts.length === 0) return undefined;
  }
  const artefact: Artefact = {
    format: REASONING_FORMAT,
    family,
    model: modelOf(model),
    parts,
  };
  return JSON.stringify(artefact);
}

/** A reasoning value this engine wrote, read; undefined for anything else. */
function readArtefact(value: unknown): Artefact | undefined {
  if (typeof value !== "string" || !value.startsWith("{")) return undefined;
  try {
    const parsed = JSON.parse(value) as Partial<Artefact>;
    if (
      parsed.format !== REASONING_FORMAT ||
      (parsed.family !== "anthropic" && parsed.family !== "responses") ||
      !Array.isArray(parsed.parts)
    )
      return undefined;
    return parsed as Artefact;
  } catch {
    return undefined;
  }
}

/**
 * WHETHER TWO MODELS ARE ONE MAKER'S, the only ones that may read each other's reasoning: GPT with
 * GPT, Grok with Grok (both speak Responses, and never share), by the shared table's families
 * (shared/model-call-policy.json `families`). Within a maker the reasoning goes back, and the
 * provider drops what the new model can't read with no error: "When you switch model families, the
 * API omits incompatible reasoning" (https://developers.openai.com/api/docs/guides/reasoning, read
 * 12 Dec 2026), checked by hand on the ChatGPT plan route too. A model of no known family is its own
 * maker: the same model only, a gateway's `provider:` or `org/` prefix and its dotted spelling aside.
 */
function sameMaker(a: string, b: string): boolean {
  const family = (name: string) => familyOf(name);
  if (family(a) || family(b)) return family(a) === family(b);
  const bare = (name: string) =>
    (name.trim().toLowerCase().split(/[:/]/).at(-1) ?? "").replace(
      /(\d)\.(\d)/g,
      "$1-$2",
    );
  return bare(a) === bare(b);
}

/**
 * One step from the thread, with its reasoning put back for the run's model, where its value is one
 * this model's provider issued: Claude's content as it answered (a call the thread no longer holds
 * left out, and the input of every call the thread's own), or the step's reasoning items before its
 * words and calls. Otherwise the step as it is.
 */
export function withReasoning(
  step: AIMessage,
  value: unknown,
  model: BaseChatModel,
): AIMessage {
  const artefact = readArtefact(value);
  const family = reasoningFamily(model);
  if (!artefact || !family || artefact.family !== family) return step;
  const calls = step.tool_calls ?? [];
  if (family === "anthropic") {
    const held = new Set(calls.map((call) => call.id));
    const content = artefact.parts.filter(
      (part) => part.type !== "tool_use" || held.has(part.id as string),
    );
    return new AIMessage({
      ...(step.id ? { id: step.id } : {}),
      content: content as never,
      tool_calls: calls,
      additional_kwargs: step.additional_kwargs,
      response_metadata: step.response_metadata,
    });
  }
  const working = artefact.parts.filter((part) => part.type === "message");
  // Encrypted reasoning goes back only to a model of the maker that wrote it. The working lines are
  // the model's words, so they go back to any model: as words before the step's own, as they were
  // sent before the lines were marked.
  if (!sameMaker(artefact.model, modelOf(model))) {
    if (working.length === 0) return step;
    const said = typeof step.content === "string" ? step.content : step.text;
    return new AIMessage({
      ...(step.id ? { id: step.id } : {}),
      content: [...working.map(wordsOfItem), said].join(""),
      tool_calls: calls,
      additional_kwargs: step.additional_kwargs,
      response_metadata: step.response_metadata,
    });
  }
  const items = artefact.parts.filter((part) => part.type === "reasoning");
  if (items.length === 0 && working.length === 0) return step;
  if (items.length === 1 && working.length === 0)
    return new AIMessage({
      ...(step.id ? { id: step.id } : {}),
      content: step.content as never,
      tool_calls: calls,
      additional_kwargs: { ...step.additional_kwargs, reasoning: items[0] },
      response_metadata: step.response_metadata,
    });
  // Several reasoning items, or working lines: the step as the Responses API's own output, which
  // LangChain sends as it is, every item in order.
  const said = typeof step.content === "string" ? step.content : step.text;
  const output: Part[] = [
    ...artefact.parts.filter(
      (part) => part.type === "reasoning" || part.type === "message",
    ),
    ...(said
      ? [
          {
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: said, annotations: [] }],
          },
        ]
      : []),
    ...calls.map((call) => ({
      type: "function_call",
      call_id: call.id,
      name: call.name,
      arguments: JSON.stringify(call.args ?? {}),
    })),
  ];
  return new AIMessage({
    ...(step.id ? { id: step.id } : {}),
    content: step.content as never,
    tool_calls: calls,
    additional_kwargs: step.additional_kwargs,
    response_metadata: { ...step.response_metadata, output },
  });
}
