/**
 * What this engine does about the size of the conversation: nothing of its own. One home for each job.
 *
 * A long task piles up tool results until the conversation nears the model's window. Making room in it
 * is three jobs, and each has one home, so no two layers ever cut the same request:
 *  - COMPACTION is OpenBot's model gateway's: at the route's point it compacts the route's way (a
 *    summary asked on the same prefix on the Claude routes, OpenAI's own compaction item on the GPT
 *    routes), and after a provider refuses a request as too long it compacts and sends it again.
 *  - CLEARING, the harder tries after a refusal, the turn's level and reading a cleared result back
 *    (`recall_earlier_results`) are the host's: the room in front of every Bot (toolkit
 *    context-room.ts), which clears what it sends each Bot, counts in the provider's own tokens, keeps
 *    the thread's room in its database and answers the read-back itself.
 *  - THIS ENGINE KEEPS NONE. Each step sends the conversation as it came. Where the provider still
 *    refuses a request as too long, and a smaller answer budget can't help, the run ends with the
 *    provider's own words (`tooBig`), exactly as a stock AG-UI Bot's does, and the host asks again,
 *    cleared harder.
 *
 * Why (harness round, 15 Dec 2026): the 897,000-token request of GE52 came from two layers both acting
 * on one request, and on the recorded long run this engine cut a request the host had already made
 * room in (its own stage-1 clearing after a refusal the host also retried). Claude Code keeps one loop
 * that compacts near the window and never clears old results mid-run (856 compactions in 4,934 of its
 * transcripts on this Mac, none of them a clearing); Codex, Cursor, Copilot and OpenCode each compact
 * in one place.
 *
 * What stays here is only what speaks a provider's wire:
 *  - what the run's first model call came to, one reading of the conversation, handed back in the
 *    CUSTOM `openbot.context_room` event the host counts the thread by (`inputTokensOf`, `firstCallReport`);
 *  - Claude Code's one context edit, every earlier thought kept (`withKeptThinking`), and a proxy that
 *    refuses context editing (`refusesContextEditing`, `stopContextEditing`);
 *  - reading a provider's too-long refusal (`tooBig`): the answer's budget lowered where that is
 *    what is over (run.ts), else the run ends with the provider's words.
 */
import { ChatAnthropic } from "@langchain/anthropic";
import { ContextOverflowError } from "@langchain/core/errors";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { type Overflow, readOverflow } from "../../shared/context-overflow.ts";
import {
  CONTEXT_ROOM_EVENT,
  type RoomReport,
} from "../../shared/context-room.ts";
import {
  CONTEXT_WINDOW_PROP,
  contextWindowOf,
} from "../../shared/context-window.ts";
import {
  type RoutePolicy,
  routeFor,
  routePolicy,
} from "../../shared/model-call-policy.ts";
import {
  keptThinking,
  withKeptThinkingEdits,
} from "../../shared/thinking-edit.ts";
import { links, providerWords, statusOf } from "./errors.ts";

/** The window the server says the run's model has, or undefined: `openbotContextWindow`. */
export function runContextWindow(
  props: Record<string, unknown>,
): number | undefined {
  return contextWindowOf(props[CONTEXT_WINDOW_PROP]);
}

// ---- the run's report ----

/**
 * The CUSTOM event a run hands back what its first model call came to, in the provider's own count
 * (shared/context-room.ts `RoomReport`): the host keeps it with the thread and counts the next request
 * from it. Undefined where the provider counted nothing. A level is never reported: the turn's level is
 * the host's, raised by its own harder tries.
 */
export function firstCallReport(firstCallTokens: number | undefined):
  | {
      type: "CUSTOM";
      name: string;
      value: RoomReport;
    }
  | undefined {
  if (!firstCallTokens) return undefined;
  return {
    type: "CUSTOM",
    name: CONTEXT_ROOM_EVENT,
    value: { firstCallTokens },
  };
}

/** A count, where it is one. */
function countOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

/** One Anthropic usage's (or usage iteration's) input, cached included. */
function anthropicInput(usage: Record<string, unknown>): number | undefined {
  const parts = [
    countOf(usage.input_tokens),
    countOf(usage.cache_read_input_tokens),
    countOf(usage.cache_creation_input_tokens),
  ];
  if (parts.every((part) => part === undefined)) return undefined;
  const sum = parts.reduce<number>((total, part) => total + (part ?? 0), 0);
  return sum > 0 ? sum : undefined;
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * HOW BIG THE CONVERSATION WAS, AS ONE READING OF IT BY THE MODEL: the count the host's room keeps a
 * thread by, never what the call was billed.
 *
 * FOUND ON STAGING (candidate-20261213-123, Claude plan): a call on which Anthropic's tool search ran
 * was sampled once per search, and its usage summed the samplings ("The top-level `input_tokens` ...
 * reflect the sum of all non-compaction iterations", platform.claude.com/docs/en/build-with-claude/
 * compaction-threshold, read 12 Dec 2026): calls of about 100,000 tokens were counted at 250,000 to
 * 406,000, and the room in front of the Bot cleared on that count. Checked live: three searches said
 * 6,708 on `message_start` and 14,025 summed. LangChain keeps only the summed count on a streamed
 * answer (`usage_metadata`, from `message_delta`). Claude Code reads its context from its last
 * response's usage, one sampling (every one of its recorded responses carries one `message`
 * iteration). So, as the model gateway reads it (`contextTokens`, analytics/token-usage.ts):
 * - Anthropic's last `message` entry of `usage.iterations`, where the answer lists them (never a
 *   `compaction` entry);
 * - else, where a tool ran on Anthropic's side (a search, a fetch, an MCP call), no count: a summed
 *   count never stands, and the server counts the thread by its own estimate until the next call;
 * - else the answer's input, cached included (one sampling). OpenAI's routes keep their count.
 */
export function inputTokensOf(message: {
  usage_metadata?: { input_tokens?: number };
  response_metadata?: unknown;
  content?: unknown;
}): number | undefined {
  const usage = recordOf(recordOf(message.response_metadata)?.usage);
  const iterations = usage?.iterations;
  if (Array.isArray(iterations))
    for (let at = iterations.length - 1; at >= 0; at -= 1) {
      const entry = recordOf(iterations[at]);
      if (entry?.type === "message") return anthropicInput(entry);
    }
  const ranServerTool =
    Array.isArray(message.content) &&
    message.content.some((block) => {
      const type = recordOf(block)?.type;
      return type === "server_tool_use" || type === "mcp_tool_use";
    });
  if (ranServerTool) return undefined;
  const tokens = message.usage_metadata?.input_tokens;
  return typeof tokens === "number" && Number.isFinite(tokens) && tokens > 0
    ? tokens
    : undefined;
}

// ---- Anthropic's context editing: Claude Code's one edit, every thought kept ----

/** The addresses that refused context editing, kept for the life of the process. */
const editingRefused = new Set<string>();

function addressOf(model: ChatAnthropic): string {
  return model.apiUrl?.trim() || "https://api.anthropic.com";
}

/**
 * The table's row for a Claude model this engine calls: the route its address takes, where that row
 * speaks Anthropic's Messages API; else Anthropic's own, whose wire this engine speaks at any address
 * (OpenBot's gateway, a Claude plan, a proxy in front of Claude).
 */
export function anthropicRoute(
  model: ChatAnthropic,
  signIn?: string,
): RoutePolicy {
  const found = routeFor({
    ...(signIn ? { signIn } : {}),
    provider: "anthropic",
    baseUrl: model.apiUrl,
    model: model.model,
  });
  return found.wire === "anthropic.messages"
    ? found
    : routePolicy("anthropic-api");
}

/** The betas every Claude route's context editing goes under, for a proxy that refuses it. */
const EDITING_BETAS = new Set(
  (["anthropic-api", "claude-plan", "bedrock-claude"] as const)
    .map((id) => routePolicy(id).context.native_clearing?.beta)
    .filter((beta): beta is string => !!beta),
);

function withBeta(betas: readonly string[] | undefined, beta: string) {
  return betas?.includes(beta) ? [...betas] : [...(betas ?? []), beta];
}

/**
 * A Claude model that sends Claude Code's one context edit on every request, `clear_thinking_20251015`
 * keep "all", identical step to step, so every earlier thought is kept whatever the model's own
 * default (shared/thinking-edit.ts), unless its address has refused context editing. Only where the
 * route's row offers Anthropic's context editing and the model thinks. Never a clearing of tool
 * results: Claude Code sends none, and the host is where results are cleared.
 */
export function withKeptThinking(
  model: ChatAnthropic,
  route: RoutePolicy = anthropicRoute(model),
): ChatAnthropic {
  if (editingRefused.has(addressOf(model))) return model;
  const kept = keptThinking(route, model.thinking, model.model);
  if (!kept) return model;
  model.contextManagement = withKeptThinkingEdits(
    model.contextManagement,
    kept.edits,
  ) as never;
  model.betas = withBeta(model.betas, kept.beta);
  return model;
}

/** Whether this model sends Anthropic any context edit, so a refusal of it can name one. */
export function sendsContextEditing(model: BaseChatModel): boolean {
  return model instanceof ChatAnthropic && !!model.contextManagement;
}

/** Turn context editing off for this model, and for every later one at its address. */
export function stopContextEditing(model: BaseChatModel): void {
  if (!(model instanceof ChatAnthropic)) return;
  editingRefused.add(addressOf(model));
  model.contextManagement = undefined;
  model.betas = (model.betas ?? []).filter((beta) => !EDITING_BETAS.has(beta));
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

// ---- a provider's too-long refusal ----

/**
 * The provider's words when it refused the request as too big for the model, the status it said them
 * with, and what they say is over (shared/context-overflow.ts: every provider's wording, Groq's
 * per-minute caps, llama.cpp's, vLLM's and LM Studio's windows among them), or undefined.
 */
export function tooBig(
  error: unknown,
): { words: string; status?: number; overflow: Overflow } | undefined {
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
    const answeredStatus = answered ? statusOf(answered) : undefined;
    // The numbers, read again from the provider's own words where the first link had none.
    const read = overflow.limit === undefined ? readOverflow(words) : undefined;
    return {
      words,
      ...(answeredStatus !== undefined ? { status: answeredStatus } : {}),
      overflow: read && read.limit !== undefined ? read : overflow,
    };
  }
  return undefined;
}
