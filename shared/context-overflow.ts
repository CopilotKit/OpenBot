/**
 * WHEN A PROVIDER SAYS A REQUEST IS TOO BIG FOR THE MODEL: WHAT IS OVER, BY HOW MUCH, AND WHETHER
 * MAKING ROOM IN THE CONVERSATION CAN EVER FIT IT.
 *
 * FOUND ON OPENBOT CLOUD, 22 NOV TO 9 DEC 2026. About one run in five hundred ended because the
 * request was too big for its model, and almost none of them could have been saved by clearing the
 * conversation, which is all the engines did:
 * - Groq's free tier caps one request at its tokens per minute: "Request too large for model
 *   `openai/gpt-oss-120b` ... on tokens per minute (TPM): Limit 8000, Requested 45198". Every
 *   request a Bot makes carries its instructions and tools, 30,000 to 80,000 tokens, so nothing
 *   cleared from the conversation brings it under 8,000. Each was cleared three times harder, then
 *   told the person their latest message was too long.
 * - Groq's output cap, "on output tokens per minute (OTPM): Limit 1000, Requested 2048": the
 *   answer's budget is what is over, and asking for a smaller one fits at once.
 * - Small local windows (llama.cpp's "request (64738 tokens) exceeds the available context size
 *   (8192 tokens)", vLLM's "Input length (45453) exceeds model's maximum context length (32768)",
 *   LM Studio's "does not fit a max_context_length of 16384"), whose words no engine read as too
 *   long at all.
 *
 * WHAT THE LEADERS DO, AND SO WHAT EVERY ENGINE DOES HERE (code.claude.com, Error reference,
 * "Prompt is too long" and "Retries"; Model configuration, "Correct the window"):
 * - Claude Code reads the token counts in the provider's error, and compares them with its own
 *   estimate of the conversation to tell whether the conversation or "the system prompt, tool
 *   definitions, and attachment content" is most of the request. Where it is the latter, it does not
 *   compact: it says so, with the numbers. {@link roomAfter} is that comparison.
 * - A request whose input plus `max_tokens` is over the window is retried with a reduced
 *   `max_tokens`, unless no reduction can fit. {@link smallerOutputBudget}.
 * - Otherwise it summarizes the oldest exchanges and retries (context-summary.ts).
 * - On a model it doesn't know, it compacts at the window it is given, or after the API rejects the
 *   conversation with a too-long error it recognizes. The limit an error names is that window, so
 *   it is remembered for the model (learned-window.ts) and later runs start inside it.
 *
 * One reading, used by every engine: the built-in agent, the LangGraph engine, and OpenBot's room
 * for every Bot connected over AG-UI.
 *
 * ONE LIST. FOUND ON OPENBOT CLOUD, 25 TO 31 DEC 2026: 33 runs in 17 conversations were refused as too
 * long in five wordings no list here knew, so nothing was shortened, and none of the 17 answered
 * again. The words were kept in several lists, no two the same. They are now `tooLong`, `notTooLong`
 * and `tooLarge` in model-retry.json, and nothing else keeps its own. They cover what the widely used
 * agents and libraries match (read 31 Dec 2026): pi (packages/ai/src/utils/overflow.ts), opencode
 * (packages/ai/src/provider-error.ts), LiteLLM (exception_mapping_utils.py), hermes-agent
 * (agent/error_classifier.py) and Qwen Code (modelInferenceError.ts). This file adds the sentences
 * that carry numbers.
 */

import { saysTooLarge, saysTooLong } from "./model-retry";

/** What is over: the prompt, the answer's budget, or the two together. */
export type OverflowPart = "input" | "output" | "total";

export type Overflow = {
  part: OverflowPart;
  /** The most the provider takes for that part, in tokens, where it said. */
  limit?: number;
  /** What this request asked for, in tokens: the prompt, the budget, or both, by `part`. */
  requested?: number;
  /** The prompt's own tokens, where the provider said them apart from the answer's budget. */
  input?: number;
  /** The answer's budget the request asked for, where the provider said it. */
  output?: number;
  /**
   * The limit is the account's tokens per minute (Groq's plan tiers, OpenAI's TPM), not the model's
   * window: the person's plan, not the model, is what has to change.
   */
  perMinute?: boolean;
  /**
   * How many tokens past the limit the request is, where the provider says that and not the limit
   * (Ollama). Never made into a limit here: only a caller that counted the request can.
   */
  over?: number;
  /** Too big in bytes, not in tokens or characters: the provider's or a proxy's cap on a body. */
  bytes?: true;
};

function num(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value.replace(/[,_]/g, ""));
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** `part` of what was asked, out of OpenAI's "(130000 in the messages, 10000 in the completion)". */
function partsOf(detail: string): { input?: number; output?: number } {
  let input: number | undefined;
  for (const found of detail.matchAll(
    /([\d,]+) (?:of text input|in the messages|in the functions|in the tools|of (?:image|file) input)/gi,
  ))
    input = (input ?? 0) + (num(found[1]) ?? 0);
  const output = num(
    /([\d,]+) in the (?:completion|output)/i.exec(detail)?.[1],
  );
  return {
    ...(input !== undefined ? { input } : {}),
    ...(output !== undefined ? { output } : {}),
  };
}

type Reader = { test: RegExp; read: (found: RegExpExecArray) => Overflow };

/** A sentence about the prompt alone: its `limit`, and what was `asked` where it says so. */
function promptOver(test: RegExp): Reader {
  return {
    test,
    read: (found) => {
      const asked = num(found.groups?.asked);
      return {
        part: "input",
        limit: num(found.groups?.limit),
        ...(asked !== undefined ? { requested: asked, input: asked } : {}),
      };
    },
  };
}

/**
 * Each provider's sentence, numbers and all, most specific first. Every one is a provider's real
 * answer: the ones from OpenBot Cloud's logs are named so; the rest are the providers' documented or
 * widely reported wording (tests/context-overflow.test.ts holds each).
 */
const READERS: readonly Reader[] = [
  // Groq (and OpenAI's own TPM): one request over the account's tokens per minute. Cloud's logs.
  {
    test: /on (input |output )?tokens per min(?:ute)? \((?:I|O)?TPM\): Limit ([\d,]+), Requested ([\d,]+)/i,
    read: (found) => ({
      part:
        found[1]?.trim().toLowerCase() === "input"
          ? "input"
          : found[1]?.trim().toLowerCase() === "output"
            ? "output"
            : "total",
      limit: num(found[2]),
      requested: num(found[3]),
      perMinute: true,
    }),
  },
  // Anthropic: "input length and `max_tokens` exceed context limit: 188240 + 21333 > 200000".
  {
    test: /input length and `?max_tokens`? exceed context limit: ([\d,]+) \+ ([\d,]+) > ([\d,]+)/i,
    read: (found) => {
      const input = num(found[1]);
      const output = num(found[2]);
      return {
        part: "total",
        input,
        output,
        limit: num(found[3]),
        ...(input !== undefined && output !== undefined
          ? { requested: input + output }
          : {}),
      };
    },
  },
  // Anthropic: "max_tokens: 128000 > 64000, which is the maximum allowed number of output tokens".
  {
    test: /max_tokens`?: ([\d,]+) > ([\d,]+), which is the maximum allowed number of output tokens/i,
    read: (found) => ({
      part: "output",
      requested: num(found[1]),
      output: num(found[1]),
      limit: num(found[2]),
    }),
  },
  // vLLM: "'max_tokens' or 'max_completion_tokens' is too large: 4096. This model's maximum context
  // length is 32768 tokens and your request has 30000 input tokens (4096 > 32768 - 30000)."
  {
    test: /max_(?:completion_)?tokens'? (?:or '?max_completion_tokens'? )?is too large: ([\d,]+)\.? This model's maximum context length is ([\d,]+) tokens and your request has ([\d,]+) input tokens/i,
    read: (found) => {
      const output = num(found[1]);
      const input = num(found[3]);
      return {
        part: "total",
        output,
        input,
        limit: num(found[2]),
        ...(input !== undefined && output !== undefined
          ? { requested: input + output }
          : {}),
      };
    },
  },
  // OpenAI: "max_tokens is too large: 100000. This model supports at most 16384 completion tokens".
  {
    test: /max_(?:completion_|output_)?tokens'? is too large: ([\d,]+)\.? This model supports at most ([\d,]+) (?:completion|output) tokens/i,
    read: (found) => ({
      part: "output",
      requested: num(found[1]),
      output: num(found[1]),
      limit: num(found[2]),
    }),
  },
  // OpenAI, DeepSeek, vLLM, OpenRouter: "maximum context length is 128000 tokens. However, you
  // requested 140000 tokens (130000 in the messages, 10000 in the completion)."
  {
    test: /maximum context length is ([\d,]+) tokens\.? However, you requested (?:about )?([\d,]+) tokens(?: \(([^)]*)\))?/i,
    read: (found) => {
      const parts = partsOf(found[3] ?? "");
      return {
        part: parts.output !== undefined ? "total" : "input",
        limit: num(found[1]),
        requested: num(found[2]),
        ...parts,
      };
    },
  },
  // OpenAI: "maximum context length is 4000 tokens. However, your messages resulted in 66212
  // tokens." Cloud's logs.
  {
    test: /maximum context length is ([\d,]+) tokens\.? However, your messages resulted in ([\d,]+) tokens/i,
    read: (found) => ({
      part: "input",
      limit: num(found[1]),
      requested: num(found[2]),
      input: num(found[2]),
    }),
  },
  // Claude Code, which a Claude plan's harness passes on: "Prompt is too long · the request is
  // ~210345 tokens (limit 200000) but this conversation is only ~1203 tokens".
  {
    test: /the request is ~([\d,]+) tokens \(limit ([\d,]+)\)/i,
    read: (found) => ({
      part: "input",
      requested: num(found[1]),
      input: num(found[1]),
      limit: num(found[2]),
    }),
  },
  // Anthropic: "prompt is too long: 1008027 tokens > 1000000 maximum". Cloud's logs.
  {
    test: /prompt is too long: ([\d,]+) tokens > ([\d,]+) maximum/i,
    read: (found) => ({
      part: "input",
      requested: num(found[1]),
      input: num(found[1]),
      limit: num(found[2]),
    }),
  },
  // vLLM: "Input length (45453) exceeds model's maximum context length (32768)." Cloud's logs.
  {
    test: /Input length \(([\d,]+)\) exceeds (?:the )?model's maximum context length \(([\d,]+)\)/i,
    read: (found) => ({
      part: "input",
      requested: num(found[1]),
      input: num(found[1]),
      limit: num(found[2]),
    }),
  },
  // llama.cpp: "request (64738 tokens) exceeds the available context size (8192 tokens)". Cloud.
  {
    test: /request \(([\d,]+) tokens\) exceeds the available context size \(([\d,]+) tokens\)/i,
    read: (found) => ({
      part: "input",
      requested: num(found[1]),
      input: num(found[1]),
      limit: num(found[2]),
    }),
  },
  // LM Studio: "The prompt is estimated at 74573 tokens and the request wants 512 more, which does
  // not fit a max_context_length of 16384." Cloud's logs.
  {
    test: /prompt is estimated at ([\d,]+) tokens and the request wants ([\d,]+) more, which does not fit a max_context_length of ([\d,]+)/i,
    read: (found) => {
      const input = num(found[1]);
      const output = num(found[2]);
      return {
        part: "total",
        input,
        output,
        limit: num(found[3]),
        ...(input !== undefined && output !== undefined
          ? { requested: input + output }
          : {}),
      };
    },
  },
  // Gemini: "The input token count (1200000) exceeds the maximum number of tokens allowed (1048576)."
  {
    test: /input token count \(?([\d,]+)\)? exceeds the maximum number of tokens allowed \(?([\d,]+)\)?/i,
    read: (found) => ({
      part: "input",
      requested: num(found[1]),
      input: num(found[1]),
      limit: num(found[2]),
    }),
  },
  // xAI: "This model's maximum prompt length is 131072 but the request contains 140000 tokens."
  {
    test: /maximum prompt length is ([\d,]+) but the request contains ([\d,]+) tokens/i,
    read: (found) => ({
      part: "input",
      limit: num(found[1]),
      requested: num(found[2]),
      input: num(found[2]),
    }),
  },
  // Mistral: "Prompt contains 40000 tokens and 0 draft tokens, too large for model with 32768
  // maximum context length".
  {
    test: /Prompt contains ([\d,]+) tokens(?: and [\d,]+ draft tokens)?, too large for model with ([\d,]+) maximum context length/i,
    read: (found) => ({
      part: "input",
      requested: num(found[1]),
      input: num(found[1]),
      limit: num(found[2]),
    }),
  },
  // Cohere: "too many tokens: total number of tokens in the prompt cannot exceed 4081 - received 5000".
  {
    test: /number of tokens in the prompt cannot exceed ([\d,]+) - received ([\d,]+)/i,
    read: (found) => ({
      part: "input",
      limit: num(found[1]),
      requested: num(found[2]),
      input: num(found[2]),
    }),
  },
  // Hugging Face's Text Generation Inference: "`inputs` tokens + `max_new_tokens` must be <= 4096.
  // Given: 5000 `inputs` tokens and 1000 `max_new_tokens`".
  {
    test: /`inputs` tokens \+ `max_new_tokens` must be <= ([\d,]+)(?:\. Given: ([\d,]+) `inputs` tokens and ([\d,]+) `max_new_tokens`)?/i,
    read: (found) => {
      const input = num(found[2]);
      const output = num(found[3]);
      return {
        part: "total",
        limit: num(found[1]),
        ...(input !== undefined && output !== undefined
          ? { input, output, requested: input + output }
          : {}),
      };
    },
  },
  // Ollama: "prompt too long; exceeded max context length by 453393 tokens (ref: ...)". Cloud's logs.
  {
    test: /exceeded max(?:imum)? context length by ([\d,]+) tokens/i,
    read: (found) => ({ part: "input", over: num(found[1]) }),
  },
  // Together AI and vLLM: "The input (516368 tokens) is longer than the model's context length
  // (262144 tokens)." Cloud's logs, through LiteLLM.
  promptOver(
    /input \((?<asked>[\d,]+) tokens\) is longer than the model'?s context length \((?<limit>[\d,]+) tokens\)/i,
  ),
  // BytePlus ModelArk: "Input exceeds the context limit (1048568 tokens)." Cloud's logs, through LiteLLM.
  promptOver(/exceeds the context limit \((?<limit>[\d,]+) tokens\)/i),
  // LiteLLM over an OpenAI-compatible server: "Requested token count exceeds the model's maximum
  // context length of 131072 tokens".
  promptOver(
    /exceeds (?:the )?(?:model'?s )?maximum context length of (?<limit>[\d,]+) tokens/i,
  ),
  // LiteLLM's own check before the call: "Context Window exceeded for given call. ... Max Input
  // Tokens=262144, Got=265262".
  promptOver(/Max Input Tokens=(?<limit>\d+), Got=(?<asked>\d+)/i),
  // Kimi: "Your request exceeded model token limit: 262144 (requested: 270000)".
  promptOver(
    /exceeded model token limit: (?<limit>[\d,]+)(?: \(requested: (?<asked>[\d,]+)\))?/i,
  ),
  // GitHub Copilot: "prompt token count of 140000 exceeds the limit of 128000".
  promptOver(
    /prompt token count of (?<asked>[\d,]+) exceeds the limit of (?<limit>[\d,]+)/i,
  ),
  // OpenRouter: "Input length 131393 exceeds the maximum allowed input length of 131040 tokens."
  // DeepInfra: "requested input length 135000 exceeds maximum input length 131072".
  promptOver(
    /input length (?<asked>[\d,]+) exceeds (?:the )?maximum (?:allowed )?input length (?:of )?(?<limit>[\d,]+)/i,
  ),
  // DS4: "Prompt has 256468 tokens, but the configured context size is 256000 tokens".
  promptOver(
    /prompt has (?<asked>[\d,]+) tokens?, but the configured context size is (?<limit>[\d,]+) tokens?/i,
  ),
  // Bedrock's OpenAI-compatible address: "prompt tokens (300000) exceed model maximum (262144)".
  promptOver(
    /prompt tokens \((?<asked>[\d,]+)\) exceed model maximum \((?<limit>[\d,]+)\)/i,
  ),
  // Alibaba Model Studio: "Range of input length should be [1, 129024]".
  promptOver(/range of input length should be \[\d+, ?(?<limit>\d+)\]/i),
  // Cerebras: "Please reduce the length of the messages or completion. Current length is 140012
  // while limit is 131072".
  promptOver(
    /current length is (?<asked>[\d,]+) while limit is (?<limit>[\d,]+)/i,
  ),
  // SiliconFlow: "length of prompt_tokens (51353) must be less than max_seq_len (32768)".
  promptOver(
    /length of prompt_tokens \((?<asked>[\d,]+)\) must be less than max_seq_len \((?<limit>[\d,]+)\)/i,
  ),
  // OpenCode: "Input too long: model context limit 1048576 tokens exceeded".
  promptOver(/model context limit (?<limit>[\d,]+) tokens exceeded/i),
];

/**
 * What a provider's refusal says is too big, or undefined when it isn't saying that. `status` is the
 * HTTP status where the caller has it: a bare 413 is too large.
 *
 * Said with no number a token count can be read from, it has none: OpenAI's `context_length_exceeded`,
 * Z.ai's "Prompt exceeds max length", or a limit in characters ("Messages, tools and response format
 * exceed the 100,000 character limit."), which is no count of tokens. A request too large in bytes is
 * not a window, and nothing in it is learned; room is made for it as for a too-long one.
 */
export function readOverflow(
  words: string,
  status?: number,
): Overflow | undefined {
  for (const reader of READERS) {
    const found = reader.test.exec(words);
    if (!found) continue;
    const overflow = reader.read(found);
    if (!((overflow.limit ?? overflow.over ?? 0) > 0)) continue;
    return overflow;
  }
  if (saysTooLong(words)) return { part: "input" };
  if (saysTooLarge(words) || status === 413)
    return { part: "input", bytes: true };
  return undefined;
}

/** The least answer budget worth asking for: below it, a turn's answer would be cut short. */
export const OUTPUT_FLOOR_TOKENS = 1_024;

/**
 * The answer's budget to ask again with, when the budget is what is over and a smaller one fits, or
 * undefined. Claude Code's rule: a request whose input and `max_tokens` exceed the window is retried
 * with a reduced `max_tokens`, unless no reduction can fit, "for example when the conversation
 * itself nearly fills the context window"; then it compacts instead.
 *
 * `asked` is the budget the request was sent with, where the engine knows it.
 */
export function smallerOutputBudget(
  overflow: Overflow,
  asked?: number,
): number | undefined {
  const was = overflow.output ?? asked;
  let budget: number | undefined;
  if (overflow.part === "output") budget = overflow.limit;
  else if (
    overflow.part === "total" &&
    overflow.limit !== undefined &&
    overflow.input !== undefined
  )
    // What the prompt leaves of the window, less a sliver for the provider's own count.
    budget = Math.floor((overflow.limit - overflow.input) * 0.98);
  if (budget === undefined || budget < OUTPUT_FLOOR_TOKENS) {
    // An output cap below the floor is still the provider's cap: asked for at its cap, it fits.
    if (overflow.part === "output" && budget !== undefined && budget > 0)
      return was === undefined || budget < was ? budget : undefined;
    return undefined;
  }
  return was === undefined || budget < was ? budget : undefined;
}

/**
 * The fewest tokens of conversation a request can be made down to, in the PROVIDER's tokens: the
 * person's latest message, the summary of what came before, and the notes that stand for cleared
 * results. Below this, making room cannot fit the request: what fills it is what is sent with every
 * request. FOUND WHEN THE ROOMS MOVED FROM 2.3 TO 3.0 CHARACTERS A TOKEN: compared in the engine's own
 * count, the same floor rose from about 2,300 of the provider's tokens to about 3,000, and a local
 * model with a 12,000-token window that had run was refused. So it is compared in the provider's
 * tokens, at what it was in practice.
 */
export const LEAST_CONVERSATION_TOKENS = 2_300;

/** The share of the room a request is made down to after a refusal: our estimate is not exact. */
export const UNDER_LIMIT_SHARE = 0.85;

/**
 * How many tokens to ask within after a refusal that named no limit, from the caller's own count of
 * what was refused: that count less how far over the provider said it was, where it said so and the
 * two agree (the caller's count is an estimate), else that count; and the same share under it that a
 * named limit is given.
 */
export function fitWithoutLimit(refusedTokens: number, over?: number): number {
  const held =
    over !== undefined && over < refusedTokens
      ? refusedTokens - over
      : refusedTokens;
  return Math.floor(held * UNDER_LIMIT_SHARE);
}

export type Room = {
  /** The window this model takes for a request, as the provider said it. */
  window: number;
  /**
   * What every request carries besides the conversation: the instructions, the tools and anything
   * else the engine adds, as the provider counted the request less our own count of its
   * conversation. Undefined where the provider gave no count.
   */
  fixed?: number;
  /** How many tokens of conversation fit under the window, from here on. */
  conversation?: number;
  /** Whether making room in the conversation can fit the request at all. */
  fits: boolean;
};

/**
 * After a refusal with numbers, how much room the conversation has, and whether clearing and
 * summarizing can ever fit it: Claude Code's comparison of the provider's count with its own count
 * of the conversation.
 *
 * `counted` is what the engine counts against its trigger in the request it sent (the
 * conversation, and the tools where the engine counts them), and `unclearable` the part of that no
 * room made can take out (those tools). The room that comes back is in the same count, so it is the
 * engine's trigger from here on.
 *
 * `whole` is the engine's own count of the whole request, instructions included, where it can
 * count them. Every engine counts by characters, which over-counts prose and under-counts dense
 * text, so the provider's count of the request, against `whole`, says how many of the provider's
 * tokens one of ours is, and the room is worked out in the provider's tokens and given back in
 * ours. Without it the two are taken to be the same.
 *
 * Undefined where the provider named no limit: then nothing is known, and the engine makes room
 * harder as it did.
 */
export function roomAfter(
  overflow: Overflow,
  counted: number,
  unclearable = 0,
  whole?: number,
): Room | undefined {
  const window = overflow.limit;
  if (window === undefined || overflow.part === "output") return undefined;
  const prompt =
    overflow.input ??
    (overflow.requested !== undefined && overflow.output !== undefined
      ? overflow.requested - overflow.output
      : overflow.requested);
  // The answer's budget, where the provider counts it inside the limit.
  const reserve =
    overflow.part === "total"
      ? Math.min(overflow.output ?? 0, Math.floor(window / 4))
      : 0;
  if (prompt === undefined)
    return { window, fits: true, conversation: window * UNDER_LIMIT_SHARE };
  // The provider's tokens to one of ours, over this very request.
  const ratio =
    whole !== undefined && whole > 0 && prompt > 0 ? prompt / whole : 1;
  // What every request carries besides what the engine counts, in the provider's tokens.
  const fixed = Math.max(0, prompt - ratio * counted);
  const room = Math.floor(
    ((window - fixed - reserve) * UNDER_LIMIT_SHARE) / ratio,
  );
  return {
    window,
    // What every request carries: the rest of the request, and what of the count can't be cleared.
    fixed: Math.round(fixed + ratio * unclearable),
    conversation: Math.max(0, room),
    // In the provider's tokens, whatever the engine counts in.
    fits: (room - unclearable) * ratio >= LEAST_CONVERSATION_TOKENS,
  };
}

/**
 * The code an engine ends a run with when the request cannot fit the model however much room is
 * made: what every request carries is already past the limit, or the limit is the account's tokens
 * per minute and smaller than any request. The server tells the person which, with the numbers, and
 * that the model or the plan is what has to change (`window_too_small` in provider-refusal.ts).
 */
export const MODEL_WINDOW_TOO_SMALL = "OPENBOT_MODEL_WINDOW_TOO_SMALL";

/** The name of the error a built-in agent's model call ends with for the same. */
export const WINDOW_TOO_SMALL_ERROR = "OpenBotWindowTooSmall";
