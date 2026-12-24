/**
 * A PROVIDER-RUN TOOL'S CALL AND ITS RESULT TRAVEL TOGETHER, OR NOT AT ALL: the one rule, on Anthropic's
 * Messages wire, for every path that rebuilds a conversation (an engine's saved-turn replay, an
 * approval's resume, a carried turn, the room made in a long thread, a summary, a Bot on OpenBot's
 * model gateway).
 *
 * Anthropic runs some tools itself, inside the model's turn: tool search, web search, web fetch, code
 * execution, the MCP connector. Each is a call (`server_tool_use`, `mcp_tool_use`) and a result
 * (`tool_search_tool_result`, `web_search_tool_result`, `mcp_tool_result`, every `*_tool_result` but
 * the caller's own `tool_result`), paired by `tool_use_id`. Two layouts are valid, and nothing else:
 *
 *  - WHOLE IN ONE TURN: the result after its call in the same assistant message (the usual one).
 *  - SPLIT ACROSS TWO RESPONSES: "If Claude calls one of your client tools at the same time, the
 *    server_tool_use block appears without its result, and the response ends with stop_reason:
 *    tool_use. The API runs the tool when you return the client tool_result blocks in your next
 *    request"; "the next response starts with the result block"; "keep the whole exchange in your
 *    messages array in order"; and "The follow-up user message must contain nothing except tool_result
 *    blocks. A block added after the results, such as text, tells the API that the assistant turn is
 *    over ... and the request fails with a 400 invalid_request_error: `web_fetch` tool use with id
 *    `srvtoolu_...` was found without a corresponding `web_fetch_tool_result` block"
 *    (platform.claude.com/docs/en/agents-and-tools/tool-use/server-tools, "Mixing server tools and
 *    client tools in one turn", read 12 Dec 2026). A turn paused mid-loop (`pause_turn`) may also end
 *    on a call not yet run, the last message of the request.
 *
 * Checked by hand against Anthropic's API on 12 Dec 2026 (claude-opus-5-5): the split layout is taken
 * as an open turn and as a whole exchange, a system message after the client results included; a
 * text block after the client results, a person's message
 * merged into that turn, or the later result left out, is each refused with exactly that 400; a call
 * and its result both left out is taken; the result moved up beside its call after a client
 * `tool_use` is refused ("tool_use ids were found without tool_result blocks immediately after").
 *
 * FOUND ON STAGING (PX-57, 12 Dec 2026): the split layout was kept, and a later request broke it, so
 * every step after was refused with that 400 and every try after it hit the same wall. So: every
 * request is checked against the rule ({@link serverToolPairsBroken}), and a pair that can't be kept
 * whole goes as both halves left out, never one ({@link withServerToolPairsWhole}). Leaving both out
 * is what a model that never searched would have been sent: valid, and the next step searches again
 * if it needs to.
 */

type Block = Record<string, unknown>;
export type WireMessage = { role?: unknown; content?: unknown } & Record<
  string,
  unknown
>;

/** A call the provider runs itself, inside the model's turn. */
export function isProviderCall(block: unknown): boolean {
  const type = (block as Block | undefined)?.type;
  return type === "server_tool_use" || type === "mcp_tool_use";
}

/** A provider-run call's result, in the model's turn: every `*_tool_result` but the caller's own. */
export function isProviderResult(block: unknown): boolean {
  const type = String((block as Block | undefined)?.type ?? "");
  return type.endsWith("_tool_result") && type !== "tool_result";
}

function blocksOf(message: WireMessage | undefined): Block[] {
  return Array.isArray(message?.content) ? (message.content as Block[]) : [];
}

/** A user turn of client results alone: the only thing that keeps a split pair's turn open. */
function onlyResults(message: WireMessage | undefined): boolean {
  if (message?.role !== "user") return false;
  const blocks = blocksOf(message);
  return (
    blocks.length > 0 && blocks.every((block) => block?.type === "tool_result")
  );
}

/**
 * The ids of every provider-run call whose pair the request breaks: a call with no result where the
 * API will look for one, and a result with no call before it. Empty where every pair is whole.
 */
export function serverToolPairsBroken(every: readonly WireMessage[]): string[] {
  // A system message mid-conversation keeps a split turn open (taken by hand, before and after).
  const messages = every.filter((message) => message?.role !== "system");
  const broken: string[] = [];
  const answered = new Set<string>();
  for (const [index, message] of messages.entries()) {
    if (message?.role !== "assistant") continue;
    const blocks = blocksOf(message);
    for (const [at, block] of blocks.entries()) {
      if (isProviderResult(block)) {
        const id = String(block.tool_use_id ?? "");
        if (!answered.has(id)) broken.push(id);
        continue;
      }
      if (!isProviderCall(block)) continue;
      const id = String(block.id ?? "");
      // Whole in its turn.
      if (
        blocks
          .slice(at + 1)
          .some((later) => isProviderResult(later) && later.tool_use_id === id)
      ) {
        answered.add(id);
        continue;
      }
      // A paused turn, the last message: the API runs the call when it carries on.
      if (index === messages.length - 1) {
        answered.add(id);
        continue;
      }
      // Split: client results alone after it, then the turn that opens with its result (or none yet).
      const after = messages[index + 1];
      const next = messages[index + 2];
      if (onlyResults(after)) {
        if (index + 2 === messages.length) {
          answered.add(id);
          continue;
        }
        if (next?.role === "assistant") {
          // "The next response starts with the result block": the results it opens with.
          const opening = blocksOf(next);
          const first = opening.findIndex((later) => !isProviderResult(later));
          const lead = first < 0 ? opening : opening.slice(0, first);
          if (
            lead.some(
              (later) => isProviderResult(later) && later.tool_use_id === id,
            )
          ) {
            answered.add(id);
            continue;
          }
        }
      }
      // Its result, wherever it is, then answers nothing: both halves are broken.
      broken.push(id);
      answered.add(id);
    }
  }
  return [...new Set(broken)];
}

/**
 * OPENAI'S RESPONSES API, THE SAME RULE FOR ITS TOOL SEARCH. A search OpenAI runs (`execution:
 * "server"`) is a `tool_search_call` and the `tool_search_output` right after it, linked by place
 * ("In hosted mode, execution is set to server and call_id is set to null"); one the caller runs
 * (`execution: "client"`) is linked by `call_id` ("Echo the same call_id from the tool_search_call in
 * your tool_search_output"); and the conversation goes back as "every item from the response's
 * output array in order" (developers.openai.com/api/docs/guides/tools-tool-search, read 12 Dec
 * 2026). A hosted call is answered by the next search item, a reasoning item between them aside;
 * anything else breaks it.
 */
const SEARCH_CALL = "tool_search_call";
const SEARCH_OUTPUT = "tool_search_output";

function linkedById(item: Block): boolean {
  return typeof item.call_id === "string" && item.call_id.length > 0;
}

/** The input's positions of every search item whose pair is broken. Empty where all are whole. */
export function responsesSearchPairsBroken(
  input: readonly unknown[],
): number[] {
  const items = input as readonly Block[];
  const broken = new Set<number>();
  const callsById = new Map<string, number>();
  const outputsById = new Set<string>();
  for (const item of items)
    if (item?.type === SEARCH_OUTPUT && linkedById(item))
      outputsById.add(String(item.call_id));
  for (const [index, item] of items.entries()) {
    if (item?.type !== SEARCH_CALL && item?.type !== SEARCH_OUTPUT) continue;
    if (linkedById(item)) {
      const id = String(item.call_id);
      if (item.type === SEARCH_CALL) {
        callsById.set(id, index);
        if (!outputsById.has(id)) broken.add(index);
      } else if (!callsById.has(id)) broken.add(index);
      continue;
    }
    if (item.type === SEARCH_OUTPUT) continue; // judged from its call, below
    let next = index + 1;
    while (items[next]?.type === "reasoning") next += 1;
    const answer = items[next];
    if (answer?.type === SEARCH_OUTPUT && !linkedById(answer)) continue;
    broken.add(index);
  }
  // A hosted output whose call is not right before it answers nothing.
  for (const [index, item] of items.entries()) {
    if (item?.type !== SEARCH_OUTPUT || linkedById(item)) continue;
    let before = index - 1;
    while (items[before]?.type === "reasoning") before -= 1;
    const call = items[before];
    if (call?.type !== SEARCH_CALL || linkedById(call) || broken.has(before))
      broken.add(index);
  }
  // A client pair goes whole: an output whose call is broken goes with it.
  for (const [index, item] of items.entries())
    if (
      item?.type === SEARCH_OUTPUT &&
      linkedById(item) &&
      broken.has(callsById.get(String(item.call_id)) ?? -1)
    )
      broken.add(index);
  return [...broken].sort((a, b) => a - b);
}

/** The input with every broken search pair left out whole; the same array where none is. */
export function withResponsesSearchPairsWhole<T>(input: readonly T[]): {
  input: readonly T[];
  dropped: number;
} {
  const broken = new Set(responsesSearchPairsBroken(input));
  if (broken.size === 0) return { input, dropped: 0 };
  return {
    input: input.filter((_, index) => !broken.has(index)),
    dropped: broken.size,
  };
}

/**
 * The messages with every broken pair left out whole: its call and every result naming it, from
 * every assistant turn. A turn left with nothing is left out too. The same array where nothing is
 * broken, so a request that keeps its pairs goes byte for byte as it came.
 */
export function withServerToolPairsWhole<T extends WireMessage>(
  messages: readonly T[],
): { messages: readonly T[]; dropped: string[] } {
  const dropped = serverToolPairsBroken(messages);
  if (dropped.length === 0) return { messages, dropped };
  const gone = new Set(dropped);
  const out: T[] = [];
  for (const message of messages) {
    if (message?.role !== "assistant" || !Array.isArray(message.content)) {
      out.push(message);
      continue;
    }
    const blocks = message.content as Block[];
    const kept = blocks.filter(
      (block) =>
        !(
          (isProviderCall(block) && gone.has(String(block.id ?? ""))) ||
          (isProviderResult(block) && gone.has(String(block.tool_use_id ?? "")))
        ),
    );
    if (kept.length === blocks.length) out.push(message);
    else if (kept.length > 0) out.push({ ...message, content: kept });
  }
  return { messages: out, dropped };
}
