import { beforeEach, describe, expect, test } from "bun:test";
import {
  fitWithoutLimit,
  readOverflow,
  roomAfter,
  smallerOutputBudget,
} from "../context-overflow";
import { forgetLearned, learnFrom, startingFor } from "../learned-window";

/**
 * Every provider's way of saying a request is too big for the model, read for what is over and by
 * how much. The first six are word for word from OpenBot Cloud's logs, 22 Nov to 9 Dec 2026 (the
 * organization in Groq's is replaced); the rest are the providers' documented or widely reported
 * wording.
 */
const GROQ_TPM =
  "Request too large for model `openai/gpt-oss-120b` in organization `org_x` service tier `on_demand` on tokens per minute (TPM): Limit 8000, Requested 45198, please reduce your message size and try again. Need more tokens? Upgrade to Dev Tier today at https://console.groq.com/settings/billing";
const GROQ_ITPM =
  "Request too large for model `qwen/qwen3.8-27b` in organization `org_x` service tier `on_demand` on input tokens per minute (ITPM): Limit 7000, Requested 53412, please reduce your message size and try again.";
const GROQ_OTPM =
  "Request too large for model `qwen/qwen3.8-27b` in organization `org_x` service tier `on_demand` on output tokens per minute (OTPM): Limit 1000, Requested 2048. The request's expected output tokens exceed the enforced limit; reduce max_tokens (or the request's expected output) and try again.";
const LLAMA_CPP =
  "request (64738 tokens) exceeds the available context size (8192 tokens), try increasing it";
const VLLM =
  "litellm.BadRequestError: Hosted_vllmException - Input length (45453) exceeds model's maximum context length (32768).";
const LM_STUDIO =
  "Error code: 400 - The prompt is estimated at 74573 tokens and the request wants 512 more, which does not fit a max_context_length of 16384.";
const ANTHROPIC_PROMPT = "prompt is too long: 1008027 tokens > 1000000 maximum";
const OPENAI_MESSAGES =
  "This model's maximum context length is 4000 tokens. However, your messages resulted in 66212 tokens. Please reduce the length of the messages.";

describe("a provider saying the request is too big", () => {
  test("Groq's per-minute caps are the account's, with the limit and the ask", () => {
    expect(readOverflow(GROQ_TPM)).toEqual({
      part: "total",
      limit: 8000,
      requested: 45198,
      perMinute: true,
    });
    expect(readOverflow(GROQ_ITPM)).toMatchObject({
      part: "input",
      limit: 7000,
      requested: 53412,
      perMinute: true,
    });
    expect(readOverflow(GROQ_OTPM)).toMatchObject({
      part: "output",
      limit: 1000,
      requested: 2048,
      perMinute: true,
    });
  });

  test("a model's window, in every engine's and proxy's words", () => {
    expect(readOverflow(LLAMA_CPP)).toMatchObject({
      part: "input",
      limit: 8192,
      requested: 64738,
    });
    expect(readOverflow(VLLM)).toMatchObject({
      part: "input",
      limit: 32768,
      requested: 45453,
    });
    expect(readOverflow(LM_STUDIO)).toMatchObject({
      part: "total",
      limit: 16384,
      input: 74573,
      output: 512,
    });
    expect(readOverflow(ANTHROPIC_PROMPT)).toMatchObject({
      part: "input",
      limit: 1_000_000,
      requested: 1_008_027,
    });
    expect(readOverflow(OPENAI_MESSAGES)).toMatchObject({
      part: "input",
      limit: 4000,
      requested: 66212,
    });
    // OpenAI's own answer to gpt-4o-mini on 9 Dec 2026, with the tools counted apart.
    expect(
      readOverflow(
        "This model's maximum context length is 128000 tokens. However, your messages resulted in 149770 tokens (149627 in the messages, 143 in the functions). Please reduce the length of the messages or functions.",
      ),
    ).toMatchObject({ part: "input", limit: 128000, requested: 149770 });
    expect(
      readOverflow(
        "This model's maximum context length is 128000 tokens. However, you requested 140000 tokens (125000 in the messages, 5000 in the functions, 10000 in the completion). Please reduce the length of the messages, functions, or completion.",
      ),
    ).toMatchObject({
      part: "total",
      limit: 128000,
      input: 130000,
      output: 10000,
    });
    expect(
      readOverflow(
        "This endpoint's maximum context length is 131072 tokens. However, you requested about 140000 tokens (130000 of text input, 10000 in the output). Please reduce the length of either one.",
      ),
    ).toMatchObject({ part: "total", limit: 131072, input: 130000 });
    expect(
      readOverflow(
        "The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).",
      ),
    ).toMatchObject({ part: "input", limit: 1048576 });
    expect(
      readOverflow(
        "This model's maximum prompt length is 131072 but the request contains 140000 tokens.",
      ),
    ).toMatchObject({ part: "input", limit: 131072, requested: 140000 });
    expect(
      readOverflow(
        "Prompt contains 40000 tokens and 0 draft tokens, too large for model with 32768 maximum context length",
      ),
    ).toMatchObject({ part: "input", limit: 32768 });
    // Claude Code, passed on by a Claude plan's harness.
    expect(
      readOverflow(
        "Prompt is too long · the request is ~210345 tokens (limit 200000) but this conversation is only ~1203 tokens",
      ),
    ).toMatchObject({ part: "input", limit: 200000, requested: 210345 });
  });

  test("the answer's budget, where that is what is over", () => {
    expect(
      readOverflow(
        "input length and `max_tokens` exceed context limit: 188240 + 21333 > 200000, decrease input length or `max_tokens` and try again",
      ),
    ).toEqual({
      part: "total",
      input: 188240,
      output: 21333,
      limit: 200000,
      requested: 209573,
    });
    expect(
      readOverflow(
        "max_tokens: 128000 > 64000, which is the maximum allowed number of output tokens for claude-haiku-4-5-20251001",
      ),
    ).toMatchObject({ part: "output", limit: 64000 });
    expect(
      readOverflow(
        "max_tokens is too large: 100000. This model supports at most 16384 completion tokens, whereas you provided 100000.",
      ),
    ).toMatchObject({ part: "output", limit: 16384 });
    expect(
      readOverflow(
        "'max_tokens' or 'max_completion_tokens' is too large: 4096. This model's maximum context length is 32768 tokens and your request has 30000 input tokens (4096 > 32768 - 30000).",
      ),
    ).toMatchObject({
      part: "total",
      limit: 32768,
      input: 30000,
      output: 4096,
    });
  });

  test("too long with no numbers is still too long; anything else is not", () => {
    for (const words of [
      "context_length_exceeded",
      "Input is too long for requested model.",
      "Your input exceeds the context window of this model. Please adjust your input and try again.",
    ])
      expect(readOverflow(words)).toEqual({ part: "input" });
    expect(readOverflow("Request Entity Too Large")).toEqual({
      part: "input",
      bytes: true,
    });
    expect(readOverflow("", 413)).toEqual({ part: "input", bytes: true });
    for (const words of [
      "Rate limit reached for gpt-4o in organization org-x on requests per min (RPM): Limit 500, Used 500, Requested 1.",
      "Your credit balance is too low to access the Anthropic API.",
      "Overloaded",
    ])
      expect(readOverflow(words)).toBeUndefined();
  });
});

/*
 * FOUND ON OPENBOT CLOUD, 25 TO 31 DEC 2026: 33 runs in 17 conversations ended on the first five
 * sentences, read as nothing, and no conversation was shortened. The rest are the wordings pi,
 * opencode, LiteLLM, hermes-agent and Qwen Code match (their sources, read 31 Dec 2026) that no list
 * here did.
 */
describe("too long, in any provider's words", () => {
  const READ: [words: string, reading: object][] = [
    // Ollama (llm/llama_server.go, promptTooLongMessage).
    [
      "the prompt is longer than the context length currently available to the model; shorten the prompt, adjust the context length in settings, or use a model with a longer context length",
      { part: "input" },
    ],
    // A limit in characters is no count of tokens: too long, and no number to go by.
    [
      "Messages, tools and response format exceed the 100,000 character limit.",
      { part: "input" },
    ],
    // Z.ai, code 1261.
    [
      '{"code":"1261","message":"Prompt exceeds max length"}',
      { part: "input" },
    ],
    ['{"code":"1261","message":"Prompt too long"}', { part: "input" }],
    // Ollama: how far over, never the limit.
    [
      "prompt too long; exceeded max context length by 453393 tokens (ref: 00000000-0000-0000-0000-000000000000)",
      { part: "input", over: 453_393 },
    ],
    // BytePlus ModelArk, through LiteLLM.
    [
      "Input exceeds the context limit (1048568 tokens). Please shorten the input. Request id: 0000",
      { part: "input", limit: 1_048_568 },
    ],
    [
      "The input (516368 tokens) is longer than the model's context length (262144 tokens).",
      { part: "input", limit: 262_144, requested: 516_368, input: 516_368 },
    ],
    [
      "OpenAIException - Requested token count exceeds the model's maximum context length of 131072 tokens.",
      { part: "input", limit: 131_072 },
    ],
    [
      "litellm.ContextWindowExceededError: litellm._pre_call_checks: Context Window exceeded for given call. No models have context window large enough for this call.\nModel=Qwen3.8-Flash-Next, Max Input Tokens=262144, Got=265262",
      { part: "input", limit: 262_144, requested: 265_262, input: 265_262 },
    ],
    [
      "Your request exceeded model token limit: 262144 (requested: 270000)",
      { part: "input", limit: 262_144, requested: 270_000, input: 270_000 },
    ],
    [
      "prompt token count of 140000 exceeds the limit of 128000",
      { part: "input", limit: 128_000, requested: 140_000, input: 140_000 },
    ],
    [
      "Input length 131393 exceeds the maximum allowed input length of 131040 tokens.",
      { part: "input", limit: 131_040, requested: 131_393, input: 131_393 },
    ],
    [
      "requested input length 135000 exceeds maximum input length 131072",
      { part: "input", limit: 131_072, requested: 135_000, input: 135_000 },
    ],
    [
      "Prompt has 5,958,968 tokens, but the configured context size is 256,000 tokens",
      { part: "input", limit: 256_000, requested: 5_958_968, input: 5_958_968 },
    ],
    [
      "prompt tokens (300000) exceed model maximum (262144)",
      { part: "input", limit: 262_144, requested: 300_000, input: 300_000 },
    ],
    [
      "Range of input length should be [1, 129024]",
      { part: "input", limit: 129_024 },
    ],
    [
      "Please reduce the length of the messages or completion. Current length is 140012 while limit is 131072",
      { part: "input", limit: 131_072, requested: 140_012, input: 140_012 },
    ],
    [
      "length of prompt_tokens (51353) must be less than max_seq_len (32768).",
      { part: "input", limit: 32_768, requested: 51_353, input: 51_353 },
    ],
    [
      "Input too long: model context limit 1048576 tokens exceeded",
      { part: "input", limit: 1_048_576 },
    ],
    [
      "Input validation error: `inputs` tokens + `max_new_tokens` must be <= 4096. Given: 5000 `inputs` tokens and 1000 `max_new_tokens`",
      {
        part: "total",
        limit: 4096,
        requested: 6000,
        input: 5000,
        output: 1000,
      },
    ],
    ["invalid params, context window exceeds limit", { part: "input" }],
    ["model_context_window_exceeded", { part: "input" }],
    [
      "Please reduce the length of the messages or completion.",
      { part: "input" },
    ],
    [
      "The number of tokens to keep from the initial prompt is greater than the context length",
      { part: "input" },
    ],
    [
      "This text request is too large for the model's configured input limit.",
      { part: "input" },
    ],
    ["Input tokens exceed the configured limit", { part: "input" }],
    ["tokens in request more than max tokens allowed", { part: "input" }],
    ["The number of input tokens exceeds maximum length", { part: "input" }],
    [
      "[invalid_request_error] decoded body exceeds 50331648 bytes",
      { part: "input", bytes: true },
    ],
  ];
  for (const [words, reading] of READ)
    test(words.slice(0, 90), () => {
      expect(readOverflow(words, 400)).toEqual(reading as never);
    });

  test("a rate limit, a per-minute cap, an answer's budget and a count of pictures or tools are not", () => {
    for (const words of [
      "Too many tokens, please wait before trying again.",
      "Throttling error: Too many tokens per day, please wait before trying again.",
      "Rate limit reached for gpt-6 on tokens per min (TPM): Limit 30000, Used 29000, Requested 2000. Please try again in 2s.",
      "This request would exceed your organization's rate limit of 30,000 input tokens per minute.",
      "rate_limit_exceeded: too many tokens processed",
      "too many tokens: max tokens must be less than or equal to 4096, the maximum output for this model",
      "max_tokens (200000) exceeds the model's context window",
      "The request has 22 image inputs, and this model accepts at most 20 image inputs per request.",
      "Image exceeds 5 MB maximum: 6291456 bytes > 5242880 bytes",
      "Invalid 'tools': array too long. Expected an array with maximum length 128, but got an array with length 140 instead.",
      "Invalid 'user': string too long. Expected a string with maximum length 64, but got a string with length 80 instead.",
      "Invalid 'messages[2].tool_calls[0].id': string too long. Expected a string with maximum length 40.",
      "The tool description exceeds the 1,024 character limit.",
      "Model loading was stopped due to insufficient system resources. This model requires approximately 9.72 GB of memory.",
    ])
      expect({ words, read: readOverflow(words, 400) }).toEqual({
        words,
        read: undefined,
      });
    // What the answer's budget is over keeps its own reading.
    expect(
      readOverflow(
        "max_tokens is too large: 100000. This model supports at most 16384 completion tokens, whereas you provided 100000.",
        400,
      )?.part,
    ).toBe("output");
  });

  test("how far over it is teaches no window, and gives no room by itself", () => {
    forgetLearned();
    const overflow = readOverflow(
      "prompt too long; exceeded max context length by 453393 tokens",
    );
    if (!overflow) throw new Error("not read");
    const at = { where: "https://ollama.example/v1", model: "some-model" };
    learnFrom(at, overflow);
    expect(startingFor(at, undefined).window).toBeUndefined();
    expect(roomAfter(overflow, 100_000)).toBeUndefined();
    expect(smallerOutputBudget(overflow, 32_000)).toBeUndefined();
    // Only against the caller's own count of the request; a count smaller than that is an estimate
    // the two don't agree on, so it isn't used.
    expect(fitWithoutLimit(1_500_000, overflow.over)).toBe(889_615);
    expect(fitWithoutLimit(400_000, overflow.over)).toBe(340_000);
    expect(fitWithoutLimit(100_000)).toBe(85_000);
  });
});

describe("what a refusal leaves room for", () => {
  test("a smaller answer budget where the budget is what is over, as Claude Code retries", () => {
    // Groq's output cap: asked at the cap, it fits.
    const otpm = readOverflow(GROQ_OTPM);
    expect(otpm && smallerOutputBudget(otpm)).toBe(1000);
    // Anthropic: the window less the prompt.
    const anthropic = readOverflow(
      "input length and `max_tokens` exceed context limit: 188240 + 21333 > 200000",
    );
    expect(anthropic && smallerOutputBudget(anthropic)).toBe(
      Math.floor((200000 - 188240) * 0.98),
    );
    // No reduction fits: the prompt itself nearly fills the window. Make room instead.
    const full = readOverflow(
      "input length and `max_tokens` exceed context limit: 199800 + 21333 > 200000",
    );
    expect(full && smallerOutputBudget(full)).toBeUndefined();
    // Over the window in its prompt: no budget helps.
    const prompt = readOverflow(LLAMA_CPP);
    expect(prompt && smallerOutputBudget(prompt)).toBeUndefined();
  });

  test("Groq's free tier: what every request carries is past the limit, so no room made can fit it", () => {
    const overflow = readOverflow(GROQ_TPM);
    // The conversation was a few hundred tokens; the rest was the Bot's instructions and tools.
    const room = overflow && roomAfter(overflow, 400);
    expect(room).toMatchObject({ window: 8000, fixed: 44798, fits: false });
  });

  test("a small local window that the conversation, made smaller, does fit", () => {
    const overflow = readOverflow(VLLM);
    // 45,453 asked, of which 35,000 was the conversation: 10,453 is sent with every request.
    const room = overflow && roomAfter(overflow, 35_000);
    expect(room?.fits).toBe(true);
    expect(room?.fixed).toBe(10_453);
    expect(room?.conversation).toBe(Math.floor((32768 - 10_453) * 0.85));
  });
});

describe("what a refusal teaches about the model", () => {
  beforeEach(forgetLearned);

  test("a model's window is remembered for the model, and later runs start inside it", () => {
    const at = { where: "http://llama.local:8080/v1", model: "qwen3-8b" };
    expect(startingFor(at, undefined).window).toBeUndefined();
    const overflow = readOverflow(LLAMA_CPP);
    if (overflow) learnFrom(at, overflow);
    expect(startingFor(at, undefined).window).toBe(8192);
    // The catalogue's word stands where it is smaller.
    expect(startingFor(at, 4096).window).toBe(4096);
  });

  test("an account's own per-minute cap is that account's, never another's", () => {
    const free = {
      where: "https://api.groq.com/openai/v1",
      model: "qwen/qwen3.8-27b",
      credential: "gsk_free",
    };
    const overflow = readOverflow(GROQ_OTPM);
    if (overflow) learnFrom(free, overflow);
    expect(startingFor(free, undefined).outputBudget).toBe(1000);
    expect(
      startingFor({ ...free, credential: "gsk_dev_tier" }, undefined)
        .outputBudget,
    ).toBeUndefined();
    // And a per-minute cap on what one request carries is never taken for the model's window.
    const tpm = readOverflow(GROQ_TPM);
    if (tpm) learnFrom(free, tpm);
    expect(startingFor(free, undefined).window).toBeUndefined();
  });
});
