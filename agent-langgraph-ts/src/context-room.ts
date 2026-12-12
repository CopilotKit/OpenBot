/**
 * Room in the conversation: what keeps a long run inside the model's window.
 *
 * A Bot on a long task piles up tool results. Its instructions and tools stay at about ten thousand
 * tokens; nearly everything else a late step sends is old tool output, and nothing trimmed it, so a
 * run of a few hundred steps grew past the model's window and the provider refused it. The rule here
 * is the one Claude itself uses (Anthropic's context editing, `clear_tool_uses_20250919`):
 *
 *  1. On Claude, Anthropic clears old tool results on its side. Every request carries the edit and
 *     its beta, and the whole history. A proxy in front of Claude that refuses the field is
 *     remembered for the life of the process and gets rule 2 instead.
 *  2. On every other provider the rule runs here, before each model call: past the trigger, the
 *     oldest tool results become a short note naming their call until what is sent is down to
 *     60% of it, never the last 10, and only if that frees at least 20,000 tokens. The trigger is
 *     150,000 input tokens, Anthropic's default compaction trigger, where the server says the
 *     window of the model it chose for the run (`openbotContextWindow`), earlier on a window too
 *     small for that, and 100,000 where nobody says (shared/context-window.ts). Anthropic is told
 *     the same trigger. Then the boundary holds until what is sent passes the trigger again, so the
 *     provider's prompt cache is
 *     broken once per clearing rather than on every step (`heldClearing`). `search_tools` results
 *     are never cleared, because they say which tools the Bot may call. Each call keeps a result, so
 *     no provider sees an orphan.
 *  3. If the provider still refuses as too big, its words are read for what is over and by how much
 *     (shared/context-overflow.ts), and the limit it named is remembered for the model
 *     (shared/learned-window.ts), so later runs start inside it:
 *      - the answer's budget over: the same call is asked again with a smaller one;
 *      - what every request carries (the instructions and the tools) already past the limit, as on
 *        Groq's free tier: no room made can fit it, and the run ends at once with
 *        OPENBOT_MODEL_WINDOW_TOO_SMALL and the provider's words;
 *      - else the same call is retried, cleared harder, up to three times, under the room the
 *        provider's numbers leave. The hard stages give up what was said before the person's latest
 *        message for a summary made by the run's own model (shared/context-summary.ts), as Claude
 *        Code compacts, and go straight there where clearing old results can't fit it
 *        (`nextStage`). The stage that worked is where the rest of the run starts. A run is one step
 *        and its recalls, since every other call ends it for the caller to answer, so the stage is
 *        kept by thread (`startingStage` in run.ts) and the run that carries the turn on starts
 *        there. The person's next message starts the thread at stage 0 again.
 *
 * Only what is SENT is cut. The thread the run holds, and hands back, stays whole, and
 * `recall_earlier_results` reads a cleared result back from it.
 *
 * Summarising old turns on the provider's side (Anthropic's `compact_20260112`, OpenAI's compaction
 * item) is left out on purpose: its block would have to be carried in the stored thread, which does
 * not keep it, so every step would summarise again. The summary here is ours, kept by what it
 * summarizes, so every step of a turn is sent the same words.
 */
import type { Tool } from "@ag-ui/core";
import { ChatAnthropic } from "@langchain/anthropic";
import { ContextOverflowError } from "@langchain/core/errors";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import {
  AIMessage,
  type BaseMessage,
  HumanMessage,
  ToolMessage,
} from "@langchain/core/messages";
import { type Overflow, readOverflow } from "../../shared/context-overflow.ts";
import { type Said, summaryNote } from "../../shared/context-summary.ts";
import {
  CONTEXT_WINDOW_PROP,
  contextWindowOf,
  UNKNOWN_WINDOW_TRIGGER_TOKENS,
} from "../../shared/context-window.ts";
import { RECALL_EARLIER_RESULTS } from "../../shared/recall-earlier-results.ts";
import { SEARCH_TOOLS } from "../../shared/tool-search.ts";
import { links, providerWords, statusOf } from "./errors.ts";

/** The tool a Bot reads the server's drawing guide with, as the server names it. */
const READ_UI_GUIDE_TOOL = "read_ui_guide";

/**
 * Past this many input tokens, old tool results are cleared, on a model whose window nobody said.
 * Where the server says the window of the model it chose (`openbotContextWindow`), the run clears
 * at 150,000, or earlier on a small window (`clearTriggerFor`, shared/context-window.ts).
 */
export const CLEAR_TRIGGER_TOKENS = UNKNOWN_WINDOW_TRIGGER_TOKENS;
/**
 * Down to this share of the trigger, and then the boundary is held until the trigger is passed
 * again, so the prefix a provider caches changes once in a long stretch of steps instead of on
 * every one: 60,000 on the 100,000 trigger.
 */
export const LOW_WATERMARK_SHARE = 0.6;
export const LOW_WATERMARK_TOKENS = CLEAR_TRIGGER_TOKENS * LOW_WATERMARK_SHARE;
/**
 * The tool results that stay whole. Ten rather than Anthropic's default of three: a Bot is told to
 * batch about five reads at once, and a step must see the whole of its latest batch.
 */
export const KEEP_RESULTS = 10;
/** Clearing breaks the provider's prompt cache, so it is done only when it frees this much. */
export const CLEAR_AT_LEAST_TOKENS = 20_000;
/**
 * Results never cleared: what `search_tools` found is the list of tools the Bot may call, and the
 * drawing guide (`read_ui_guide`, answered by the server) is how it is to write its `render_ui`
 * call. Cleared to make room, the guide was read back in pieces eight times in one run (PX-53,
 * 12 Dec 2026); a later read of it gives only what the first did not.
 */
export const NEVER_CLEARED = [SEARCH_TOOLS, READ_UI_GUIDE_TOOL];

/**
 * Characters per token for the estimate. Measured on a real request a provider refused as too long:
 * tool output is dense with JSON, ids and numbers, which tokenise far tighter than prose.
 */
export const CHARS_PER_TOKEN = 2.3;
/** An image, counted as about what a provider charges for a screenshot. */
export const IMAGE_TOKENS = 1_600;

export const CONTEXT_EDITING_BETA = "context-management-2025-06-27";
/** Anthropic's context editing, with the same numbers as the local rule, past `trigger`. */
export function contextEditingFor(trigger: number) {
  return {
    edits: [
      {
        type: "clear_tool_uses_20250919" as const,
        trigger: { type: "input_tokens" as const, value: trigger },
        keep: { type: "tool_uses" as const, value: KEEP_RESULTS },
        clear_at_least: {
          type: "input_tokens" as const,
          value: CLEAR_AT_LEAST_TOKENS,
        },
        exclude_tools: NEVER_CLEARED,
      },
    ],
  };
}
/** Anthropic's context editing on a model whose window nobody said. */
export const CONTEXT_EDITING = contextEditingFor(CLEAR_TRIGGER_TOKENS);

/** The window the server says the run's model has, or undefined: `openbotContextWindow`. */
export function runContextWindow(
  props: Record<string, unknown>,
): number | undefined {
  return contextWindowOf(props[CONTEXT_WINDOW_PROP]);
}

export const RECALL = RECALL_EARLIER_RESULTS;

/** What a cleared result says in its place. */
export function clearedNote(callId: string): string {
  return `[This result was cleared to make room in the conversation. Call ${RECALL} with call_id "${callId}" to read it again.]`;
}

export const CUT_NOTE =
  "[The rest of this message was cut to make room in the conversation.]";
/** How much of an earlier message a hard retry keeps. */
export const CUT_AT = 2_000;

type Stage = {
  keep: number;
  trigger: number;
  atLeast: number;
  /** Cut earlier messages, old reasoning and long earlier call arguments too. */
  cut: boolean;
};

/**
 * After a provider refuses a request as too long and the turn has had no smaller request taken,
 * the rest of the turn clears past a quarter of what it refused (or of the trigger before, if less):
 * decisively smaller, as Claude Code compacts a prompt the API refused, so the call asked again
 * fits the first time. The same share OpenBot uses when it makes room in what every Bot is sent.
 */
export const HARDER_SHARE = 0.25;

/**
 * Where the provider has taken a request this turn, a refused one tells how far below it its window
 * is: a harder stage then clears just under what was refused, and never past what was taken.
 */
export const UNDER_REFUSED_SHARE = 0.9;

/**
 * The trigger a harder stage clears past, after a request of `refused` tokens was refused. Where the
 * turn has had a request taken (`accepted`, the largest), the window lies between the two, so: the
 * least of the trigger, what was taken and just under what was refused. Else a quarter of what was
 * refused. Then held like stage 0, so a turn refused once does not rewrite the provider's cache on
 * every later step, and has as much room as it can to grow between clearings. FOUND ON OPENBOT
 * CLOUD, 8 Dec 2026: a harder stage cleared every result but the last three on every later step,
 * so a turn refused once rewrote its cache on every call.
 */
export function harderTrigger(
  trigger: number,
  refused: number,
  accepted = 0,
): number {
  return Math.floor(
    accepted > 0
      ? Math.min(trigger, accepted, refused * UNDER_REFUSED_SHARE)
      : Math.min(trigger, refused) * HARDER_SHARE,
  );
}

/**
 * Stage 0 is every call's rule. Stages 1 to 3 are the retries after a provider still refused the
 * request as too long, each harder than the last, as Claude Code retries. Every stage clears past
 * its run's trigger (`RunContext.room.trigger`), which a refusal lowers (`harderTrigger`); these
 * triggers are where nobody says one.
 */
export const STAGES: readonly Stage[] = [
  {
    keep: KEEP_RESULTS,
    trigger: CLEAR_TRIGGER_TOKENS,
    atLeast: CLEAR_AT_LEAST_TOKENS,
    cut: false,
  },
  { keep: 3, trigger: CLEAR_TRIGGER_TOKENS, atLeast: 0, cut: false },
  { keep: 1, trigger: CLEAR_TRIGGER_TOKENS, atLeast: 0, cut: true },
  { keep: 0, trigger: CLEAR_TRIGGER_TOKENS, atLeast: 0, cut: true },
];
export const LAST_STAGE = STAGES.length - 1;

type Part = Record<string, unknown>;

function isImage(part: Part): boolean {
  return (
    part.type === "image_url" ||
    part.type === "image" ||
    part.type === "input_image"
  );
}

function hasToolUse(content: unknown): boolean {
  return (
    Array.isArray(content) &&
    content.some((part) => (part as Part)?.type === "tool_use")
  );
}

/** A message's size, as characters plus images. */
function sizeOf(message: BaseMessage): { chars: number; images: number } {
  let chars = 0;
  let images = 0;
  const content = message.content as unknown;
  if (typeof content === "string") chars += content.length;
  else if (Array.isArray(content)) {
    for (const part of content as Part[]) {
      if (!part || typeof part !== "object") continue;
      if (isImage(part)) images += 1;
      else if (typeof part.text === "string") chars += part.text.length;
      else chars += JSON.stringify(part).length;
    }
  }
  const calls = (message as AIMessage).tool_calls;
  // A call carried in the content as a tool_use block is counted there already.
  if (calls?.length && !hasToolUse(content)) chars += callChars(calls);
  return { chars, images };
}

/**
 * A call's name and arguments, as OpenBot counts a call it sends a Bot when it makes room in what
 * every Bot is sent, so the two make room at the same place and not a few steps apart, which would
 * rewrite the provider's cache twice as often.
 */
function callChars(
  calls: readonly { name?: string; args?: unknown }[],
): number {
  return calls.reduce(
    (sum, call) =>
      sum + (call.name ?? "").length + JSON.stringify(call.args ?? {}).length,
    0,
  );
}

function tokensOf(chars: number, images = 0): number {
  return chars / CHARS_PER_TOKEN + images * IMAGE_TOKENS;
}

/** About how many input tokens these messages, plus `extraChars` of tools, come to. */
export function estimateTokens(
  messages: readonly BaseMessage[],
  extraChars = 0,
): number {
  let chars = extraChars;
  let images = 0;
  for (const message of messages) {
    const size = sizeOf(message);
    chars += size.chars;
    images += size.images;
  }
  return tokensOf(chars, images);
}

/** Every call's tool name and arguments, by call id. */
function callsById(
  messages: readonly BaseMessage[],
): Map<string, { name: string; args: unknown }> {
  const calls = new Map<string, { name: string; args: unknown }>();
  for (const message of messages) {
    if (message.getType() !== "ai") continue;
    for (const call of (message as AIMessage).tool_calls ?? []) {
      if (call.id) calls.set(call.id, { name: call.name, args: call.args });
    }
  }
  return calls;
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content
      .map((part) =>
        typeof (part as Part)?.text === "string"
          ? String((part as Part).text)
          : JSON.stringify(part),
      )
      .join("\n");
  return JSON.stringify(content ?? "");
}

/** A result as its note: the same call, its words replaced. */
function noteFor(result: ToolMessage): ToolMessage {
  return new ToolMessage({
    ...(result.id ? { id: result.id } : {}),
    content: clearedNote(result.tool_call_id),
    tool_call_id: result.tool_call_id,
    ...(result.name ? { name: result.name } : {}),
    ...(result.status ? { status: result.status } : {}),
  });
}

/**
 * The tokens clearing each tool result would free, by its index: none for a result never cleared
 * (`search_tools`) or one already as short as its note (or already cleared).
 */
function savings(messages: readonly BaseMessage[]): Map<number, number> {
  const names = callsById(messages);
  const saved = new Map<number, number>();
  for (const [index, message] of messages.entries()) {
    if (message.getType() !== "tool") continue;
    const result = message as ToolMessage;
    const name = result.name ?? names.get(result.tool_call_id)?.name ?? "";
    if (NEVER_CLEARED.includes(name)) continue;
    const size = sizeOf(result);
    const gain =
      tokensOf(size.chars, size.images) -
      tokensOf(clearedNote(result.tool_call_id).length);
    if (gain > 0) saved.set(index, gain);
  }
  return saved;
}

function withNotes(
  messages: readonly BaseMessage[],
  cleared: ReadonlySet<number>,
): readonly BaseMessage[] {
  if (cleared.size === 0) return messages;
  return messages.map((message, index) =>
    cleared.has(index) ? noteFor(message as ToolMessage) : message,
  );
}

/**
 * The tool results a step clears, with the boundary held still between clearings.
 *
 * Clearing changes what the provider has cached from the first cleared result on. FOUND IN THE
 * WASTE AUDIT AFTER 1.2.7: past the trigger every step cleared all but the last `keep` results, so
 * each new result pushed one more out, the prefix changed at a new place on every step and the cache
 * from there on was written again, every step, for the rest of a long task. Now a step past the
 * trigger clears the oldest results until what is sent is down to `low`, and then nothing more is
 * cleared, and the prefix stays exactly as it was, until what is sent passes the trigger again.
 *
 * A run is one step and holds nothing from the steps before it, so the boundary is worked out from
 * the thread alone: the thread is replayed message by message as it grew, clearing wherever the rule
 * above would have, which lands on the same boundary on every step of a turn and moves it only when
 * the trigger is passed again.
 */
function heldClearing(
  messages: readonly BaseMessage[],
  stage: Pick<Stage, "keep" | "trigger" | "atLeast"> & { low: number },
  extraChars: number,
): Set<number> {
  const saved = savings(messages);
  const results: number[] = [];
  const cleared = new Set<number>();
  /** The next result that may be cleared, in thread order. */
  let next = 0;
  let sent = tokensOf(extraChars);
  for (const [index, message] of messages.entries()) {
    /*
     * The conversation and the tools, as OpenBot counts what it sends every Bot when it makes room
     * there, not the instructions: a turn OpenBot carries is held under the same trigger there, and
     * counted alike here it is not cleared again a few steps earlier at other places. The
     * instructions fit the room the trigger leaves below the window.
     */
    if (message.getType() === "system") continue;
    const size = sizeOf(message);
    sent += tokensOf(size.chars, size.images);
    if (message.getType() === "tool") results.push(index);
    if (sent < stage.trigger) continue;
    // The last `keep` results of the thread as it stood then stay whole.
    const limit = Math.max(0, results.length - stage.keep);
    let freed = 0;
    let to = next;
    const batch: number[] = [];
    for (; to < limit && sent - freed > stage.low; to += 1) {
      const at = results[to];
      const gain = at === undefined ? undefined : saved.get(at);
      if (at === undefined || !gain) continue;
      freed += gain;
      batch.push(at);
    }
    // Clearing breaks the cache, so it is done only when it frees enough to be worth it.
    if (batch.length === 0 || freed < stage.atLeast) continue;
    for (const at of batch) cleared.add(at);
    sent -= freed;
    next = to;
  }
  return cleared;
}

/**
 * The messages with old tool results replaced by their notes, the same array when nothing is
 * cleared. With a `trigger`: past it, the oldest results down to `low` tokens, the boundary then
 * held until the trigger is passed again (`heldClearing`), each clearing only if it frees `atLeast`.
 * Without one (a harder retry): every result but the last `keep`, if that frees `atLeast`.
 */
export function clearOldResults(
  messages: readonly BaseMessage[],
  stage: Pick<Stage, "keep" | "trigger" | "atLeast"> & { low?: number },
  extraChars = 0,
): readonly BaseMessage[] {
  if (stage.trigger > 0)
    return withNotes(
      messages,
      heldClearing(
        messages,
        { ...stage, low: stage.low ?? LOW_WATERMARK_TOKENS },
        extraChars,
      ),
    );
  const saved = savings(messages);
  const results: number[] = [];
  for (const [index, message] of messages.entries())
    if (message.getType() === "tool") results.push(index);
  const kept = new Set(stage.keep > 0 ? results.slice(-stage.keep) : []);
  const cleared = new Set<number>();
  let freed = 0;
  for (const index of results) {
    const gain = saved.get(index);
    if (kept.has(index) || !gain) continue;
    freed += gain;
    cleared.add(index);
  }
  if (freed < stage.atLeast) return messages;
  return withNotes(messages, cleared);
}

function cutText(text: string): string {
  return text.length > CUT_AT
    ? `${text.slice(0, CUT_AT)}\n\n${CUT_NOTE}`
    : text;
}

const REASONING = new Set(["thinking", "redacted_thinking", "reasoning"]);

function cutContent(content: unknown, dropReasoning: boolean): unknown {
  if (typeof content === "string") return cutText(content);
  if (!Array.isArray(content)) return content;
  return (content as Part[])
    .filter((part) => !(dropReasoning && REASONING.has(String(part?.type))))
    .map((part) =>
      part?.type === "text" && typeof part.text === "string"
        ? { ...part, text: cutText(part.text) }
        : part?.type === "tool_use" &&
            JSON.stringify(part.input ?? {}).length > CUT_AT
          ? { ...part, input: {} }
          : part,
    );
}

/**
 * The hard retry's cuts, to everything before the person's latest message: each message's text to
 * its first 2,000 characters, old reasoning dropped, and call arguments over 2,000 characters
 * emptied. The system prompt, the latest message and everything after it are kept as they are.
 */
export function cutEarlier(
  messages: readonly BaseMessage[],
): readonly BaseMessage[] {
  let latest = -1;
  for (const [index, message] of messages.entries())
    if (message.getType() === "human") latest = index;
  return messages.map((message, index) => {
    if (index >= latest) return message;
    const type = message.getType();
    if (type === "human")
      return new HumanMessage({
        ...(message.id ? { id: message.id } : {}),
        content: cutContent(message.content, false) as never,
      });
    if (type !== "ai") return message;
    const ai = message as AIMessage;
    return new AIMessage({
      ...(ai.id ? { id: ai.id } : {}),
      content: cutContent(ai.content, true) as never,
      tool_calls: (ai.tool_calls ?? []).map((call) =>
        JSON.stringify(call.args ?? {}).length > CUT_AT
          ? { ...call, args: {} }
          : call,
      ),
      additional_kwargs: ai.additional_kwargs,
      response_metadata: ai.response_metadata,
    });
  });
}

/**
 * What one model call is sent at this stage. With Anthropic clearing on its side, the first try is
 * the whole thread; every retry is cleared here as well.
 */
export function roomFor(
  messages: readonly BaseMessage[],
  options: {
    stage: number;
    clearsOnServer: boolean;
    extraChars?: number;
    /**
     * The trigger: the run's model's (`clearTriggerFor`), else `CLEAR_TRIGGER_TOKENS`, lowered by
     * each refusal (`harderTrigger`). Every stage clears past it, held between clearings.
     */
    trigger?: number;
    /**
     * The summary of what was said before the person's latest message, where a hard stage gives
     * that up (`needsEarlierMade`): it stands in that place, as Claude Code compacts. Without one,
     * each earlier message is cut to its start instead.
     */
    summary?: string;
  },
): BaseMessage[] {
  if (options.stage === 0 && options.clearsOnServer) return [...messages];
  const chosen: Stage = STAGES[Math.min(options.stage, LAST_STAGE)];
  const trigger = options.trigger || chosen.trigger;
  const stage = { ...chosen, trigger, low: trigger * LOW_WATERMARK_SHARE };
  const cleared = clearOldResults(messages, stage, options.extraChars ?? 0);
  // Cut only once the conversation has passed the trigger, so the cut too holds from step to step.
  const cut =
    stage.cut &&
    conversationTokens(messages, options.extraChars ?? 0) > trigger;
  if (!cut) return [...cleared];
  return options.summary
    ? withSummary(cleared, options.summary)
    : [...cutEarlier(cleared)];
}

/**
 * The next stage worth trying after a refusal: the one after `stage`, or past it to the first stage
 * that gives up the earlier messages, where clearing old tool results alone can't bring the request
 * under `bound` (the room the provider's numbers leave, else the trigger). A conversation of long
 * messages and few tool results was refused three times before anything but its tool results was
 * made smaller.
 */
export function nextStage(
  messages: readonly BaseMessage[],
  stage: number,
  trigger: number,
  extraChars = 0,
  bound?: number,
): number {
  let next = Math.min(stage + 1, LAST_STAGE);
  while (next < LAST_STAGE && !STAGES[next]?.cut) {
    const sent = roomFor(messages, {
      stage: next,
      clearsOnServer: false,
      extraChars,
      trigger,
    });
    if (conversationTokens(sent, extraChars) <= (bound ?? trigger)) break;
    next += 1;
  }
  return next;
}

/** About how many tokens of conversation a request holds, as `heldClearing` counts it. */
export function conversationTokens(
  messages: readonly BaseMessage[],
  extraChars = 0,
): number {
  return estimateTokens(
    messages.filter((message) => message.getType() !== "system"),
    extraChars,
  );
}

// ---- Anthropic's context editing ----

/** The addresses that refused context editing, kept for the life of the process. */
const editingRefused = new Set<string>();

function addressOf(model: ChatAnthropic): string {
  return model.apiUrl?.trim() || "https://api.anthropic.com";
}

/**
 * A Claude model with Anthropic's context editing on, past `trigger`, unless its address has
 * refused it.
 */
export function withContextEditing(
  model: ChatAnthropic,
  trigger: number = CLEAR_TRIGGER_TOKENS,
): ChatAnthropic {
  if (editingRefused.has(addressOf(model))) return model;
  model.contextManagement = contextEditingFor(trigger);
  model.betas = [...(model.betas ?? []), CONTEXT_EDITING_BETA];
  return model;
}

/** Whether this model's provider clears old tool results itself. */
export function clearsOnServer(model: BaseChatModel): boolean {
  return model instanceof ChatAnthropic && !!model.contextManagement;
}

/** Turn context editing off for this model, and for every later one at its address. */
export function stopContextEditing(model: BaseChatModel): void {
  if (!(model instanceof ChatAnthropic)) return;
  editingRefused.add(addressOf(model));
  model.contextManagement = undefined;
  model.betas = (model.betas ?? []).filter(
    (beta) => beta !== CONTEXT_EDITING_BETA,
  );
}

function wordsOf(link: Record<string, unknown>): string {
  return `${providerWords(link)} ${String(link.message ?? "")}`;
}

/** A proxy in front of Claude that does not take context editing: a 4xx naming it. */
export function refusesContextEditing(error: unknown): boolean {
  return links(error).some((link) => {
    const status = statusOf(link);
    return (
      status !== undefined &&
      status < 500 &&
      /context[_-]management/i.test(wordsOf(link))
    );
  });
}

/**
 * The provider's words when it refused the request as too big for the model, and what they say is
 * over (shared/context-overflow.ts: every provider's wording, Groq's per-minute caps, llama.cpp's,
 * vLLM's and LM Studio's windows among them), or undefined.
 */
export function tooBig(
  error: unknown,
): { words: string; overflow: Overflow } | undefined {
  const chain = links(error);
  for (const link of chain) {
    const status = statusOf(link);
    const said = `${wordsOf(link)} ${JSON.stringify(link.error ?? "")}`;
    const overflow =
      readOverflow(said, status) ??
      (ContextOverflowError.isInstance(link)
        ? ({ part: "input" } as Overflow)
        : undefined);
    if (!overflow) continue;
    // The words of the provider's own answer, which LangChain keeps as the cause of its wrapper.
    const answered = chain.find((each) => statusOf(each) !== undefined);
    const words = providerWords(answered ?? chain[0] ?? {});
    // The numbers, read again from the provider's own words where the first link had none.
    const read = overflow.limit === undefined ? readOverflow(words) : undefined;
    return {
      words,
      overflow: read && read.limit !== undefined ? read : overflow,
    };
  }
  return undefined;
}

/** The provider's words when it refused the request as too long, or undefined. */
export function tooLong(error: unknown): string | undefined {
  return tooBig(error)?.words;
}

// ---- summarizing the earlier part ----

/** Where the person's latest message is, or -1. */
function latestAsk(messages: readonly BaseMessage[]): number {
  let latest = -1;
  for (const [index, message] of messages.entries())
    if (message.getType() === "human") latest = index;
  return latest;
}

/**
 * Whether this stage, on this request, gives up what was said before the person's latest message:
 * a hard stage, once the request has passed its trigger, with something before that message to
 * give up. Then it is summarized (`withSummary`), or cut where no summary could be made.
 */
export function needsEarlierMade(
  messages: readonly BaseMessage[],
  options: { stage: number; trigger?: number; extraChars?: number },
): boolean {
  const chosen: Stage = STAGES[Math.min(options.stage, LAST_STAGE)];
  if (!chosen.cut) return false;
  const trigger = options.trigger || chosen.trigger;
  if (conversationTokens(messages, options.extraChars ?? 0) <= trigger)
    return false;
  return earlier(messages).length > 0;
}

/** What was said before the person's latest message, the instructions left out. */
function earlier(messages: readonly BaseMessage[]): BaseMessage[] {
  const latest = latestAsk(messages);
  return messages
    .slice(0, Math.max(0, latest))
    .filter((message) => message.getType() !== "system");
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return (content as Part[])
    .map((part) =>
      part?.type === "text" && typeof part.text === "string" ? part.text : "",
    )
    .filter(Boolean)
    .join("\n");
}

/** What was said before the person's latest message, as the summarizer reads it. */
export function earlierSaid(messages: readonly BaseMessage[]): Said[] {
  const said: Said[] = [];
  for (const message of earlier(messages)) {
    const type = message.getType();
    if (type === "human")
      said.push({ role: "user", text: textOf(message.content) });
    else if (type === "ai") {
      const ai = message as AIMessage;
      const text = textOf(ai.content);
      if (text) said.push({ role: "assistant", text });
      for (const call of ai.tool_calls ?? [])
        said.push({
          role: "assistant",
          tool: call.name,
          text: JSON.stringify(call.args ?? {}),
        });
    } else if (type === "tool") {
      const result = message as ToolMessage;
      said.push({
        role: "tool",
        tool: result.name,
        text: resultText(result.content),
      });
    }
  }
  return said;
}

/**
 * The messages with everything said before the person's latest message given up for its summary:
 * the instructions, the summary, then the latest message and every step after it, as they are.
 */
export function withSummary(
  messages: readonly BaseMessage[],
  summary: string,
): BaseMessage[] {
  const latest = latestAsk(messages);
  if (latest <= 0) return [...messages];
  return [
    ...messages
      .slice(0, latest)
      .filter((message) => message.getType() === "system"),
    new HumanMessage({ content: summaryNote(summary) }),
    ...messages.slice(latest),
  ];
}

// ---- recall_earlier_results ----

/** The most a recall returns, so reading a result back cannot fill the window again. */
export const RECALL_LIMIT = 20_000;
const RECALL_MATCHES = 3;

export const RECALL_TOOL: Tool = {
  name: RECALL,
  description:
    "Read again a tool result that was cleared from this conversation to make room. Give the call_id a cleared result names to get that result whole, or a few words to find the most recent earlier results whose call or answer contains them all.",
  parameters: {
    type: "object",
    properties: {
      call_id: {
        type: "string",
        description: "The call_id a cleared result names.",
      },
      words: {
        type: "string",
        description:
          "A few words the earlier call or its result contains, to find it by.",
      },
    },
  },
};

/**
 * The run's tools, with recall added for a Bot that has any. A caller that offers its own recall
 * keeps it, and answers it (`answersRecall` in run.ts).
 */
export function withRecall(tools: readonly Tool[]): Tool[] {
  if (tools.length === 0 || tools.some((tool) => tool.name === RECALL))
    return [...tools];
  return [...tools, RECALL_TOOL];
}

/**
 * A recall, answered from the whole thread the run holds: one result by its call id, or the three
 * most recent whose tool name, arguments or output hold every word.
 */
export function recall(
  messages: readonly BaseMessage[],
  args: Record<string, unknown>,
): string {
  const calls = callsById(messages);
  const results = messages
    .filter((message) => message.getType() === "tool")
    .map((message) => {
      const result = message as ToolMessage;
      const call = calls.get(result.tool_call_id);
      return {
        id: result.tool_call_id,
        name: call?.name ?? result.name ?? "a tool",
        args: call?.args,
        text: resultText(result.content),
      };
    })
    // A recall's own answer is a copy, not an earlier result.
    .filter((result) => result.name !== RECALL);
  const heading = (result: (typeof results)[number]) =>
    `Result of ${result.name} (call_id "${result.id}"):\n${result.text}`;

  const callId = typeof args.call_id === "string" ? args.call_id.trim() : "";
  const words =
    typeof args.words === "string"
      ? args.words.toLowerCase().split(/\s+/).filter(Boolean)
      : [];
  let found: typeof results;
  if (callId) {
    found = results.filter((result) => result.id === callId);
    if (found.length === 0)
      return `No earlier result in this conversation has call_id "${callId}".`;
  } else if (words.length) {
    found = results
      .filter((result) => {
        const haystack =
          `${result.name}\n${JSON.stringify(result.args ?? {})}\n${result.text}`.toLowerCase();
        return words.every((word) => haystack.includes(word));
      })
      .reverse()
      .slice(0, RECALL_MATCHES);
    if (found.length === 0)
      return `No earlier result in this conversation contains all of: ${words.join(" ")}.`;
  } else {
    return "Give the call_id a cleared result names, or a few words to look for.";
  }
  const text = found.map(heading).join("\n\n");
  return text.length > RECALL_LIMIT
    ? `${text.slice(0, RECALL_LIMIT)}\n\n[Cut here: what was recalled ran past ${RECALL_LIMIT.toLocaleString("en-US")} characters.]`
    : text;
}
