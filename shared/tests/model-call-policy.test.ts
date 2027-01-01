import { describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import cases from "../fixtures/model-call-routes.json";
import makers from "../fixtures/model-makers.json";
import refusals from "../fixtures/model-refusals.json";
import {
  CONTEXT_ROOM,
  carriedReasoning,
  firstEventOf,
  MODEL_CALL_ROUTES,
  ROUTE_IDS,
  familyOf,
  makerOf,
  marksApply,
  maxCacheableTokens,
  minCacheableTokens,
  modelFamily,
  priceCliff,
  refusalInAnswer,
  refusalInError,
  routeFor,
  sameMaker,
  samplingTaken,
  samplingToDrop,
  STALL_APIS,
  type StallApi,
  stallPolicyOf,
  type ReadShape,
  type RouteId,
  usageCounts,
  usagePolicy,
  withoutCarriedReasoning,
} from "../model-call-policy";

/*
 * THE TOKENS A CALL USED, IN EVERY PROVIDER'S OWN FIELDS (fixtures/model-call-routes.json, `usage`,
 * which the Python reader is held to as well). FOUND ON OPENBOT CLOUD, 11 DEC 2026: Gemini leaves its
 * cached count out when it read nothing, and those calls were kept as "not reported", so the cache
 * share saw only hits: 89.6% on the calls that reported against a true 59.6%.
 */
describe("the tokens a call used, read by its route's own rules", () => {
  test.each(cases.usage.map((one) => [one.name, one] as const))(
    "%s",
    (_name, one) => {
      const read = usageCounts(
        MODEL_CALL_ROUTES[one.route as RouteId],
        one.usage,
        {
          ...("shape" in one ? { shape: one.shape as ReadShape } : {}),
          ...("model" in one ? { model: one.model as string } : {}),
        },
      );
      expect({
        input_tokens: read.inputTokens ?? null,
        output_tokens: read.outputTokens ?? null,
        cache_read_input_tokens: read.cacheReadInputTokens ?? null,
        cache_write_input_tokens: read.cacheWriteInputTokens ?? null,
        reasoning_tokens: read.reasoningTokens ?? null,
      }).toEqual(one.expect);
    },
  );

  test("every route says where its counts are and what a missing cache read means", () => {
    for (const id of ROUTE_IDS) {
      const usage = MODEL_CALL_ROUTES[id].usage;
      expect(usage.sources.length).toBeGreaterThan(0);
      expect(["zero", "unknown"]).toContain(usage.absent_cache_read);
    }
    // Only an address no row names may be a server that never counts.
    expect(
      ROUTE_IDS.filter(
        (id) => MODEL_CALL_ROUTES[id].usage.absent_cache_read === "unknown",
      ),
    ).toEqual(["openai-compatible"]);
    // A family that reads apart is merged over its route's rule.
    const bedrock = MODEL_CALL_ROUTES["bedrock-other"];
    expect(usagePolicy(bedrock, "openai.gpt-6.1-sol").absent_cache_read).toBe(
      "unknown",
    );
    expect(usagePolicy(bedrock, "amazon.nova-pro-v1:0")).toBe(bedrock.usage);
  });
});

/*
 * A MODEL THAT DECLINED, IN EVERY PROVIDER'S WORDS (fixtures/model-refusals.json, which the Python
 * reader is held to as well). FOUND ON STAGING, 12 DEC 2026 (PX-51): a ChatGPT plan's 400 "your prompt
 * was flagged as potentially violating our usage policy" was read as a malformed request, never
 * tried again, and the person was told the run was interrupted.
 */
describe("a provider's refusal, read from the table", () => {
  test.each(refusals.errors.map((one) => [one.name, one] as const))(
    "error: %s",
    (_name, one) => {
      const found = refusalInError(one.status ?? undefined, one.body);
      expect(found?.category ?? null).toBe(one.expect);
      expect(found !== undefined).toBe(one.expect !== null);
    },
  );
  test.each(refusals.answers.map((one) => [one.name, one] as const))(
    "answer: %s",
    (_name, one) => {
      const found = refusalInAnswer(one.answer);
      const refused =
        "refused" in one ? (one.refused as boolean) : one.expect !== null;
      expect(found !== undefined).toBe(refused);
      expect(found?.category ?? null).toBe(one.expect);
      if ("explanation" in one)
        expect(found?.explanation).toBe(one.explanation as string);
    },
  );
  /*
   * The tries a refusal allows before it stands are the table's: OpenAI's flagged 400 is sent again as
   * it was, then once without the reasoning carried from earlier steps, on OpenAI and the ChatGPT plan
   * (which extends it). A refusal with no tries named stands at once.
   */
  test("OpenAI's flagged prompt is tried again as sent, then without carried reasoning", () => {
    const px51 = refusals.errors.find((one) =>
      one.name.startsWith("px51, OpenAI's error JSON"),
    );
    if (!px51) throw new Error("no px51 case in the fixture");
    for (const route of [undefined, MODEL_CALL_ROUTES["chatgpt-plan"]])
      expect(refusalInError(400, px51.body, route)?.retry).toEqual([
        "as_sent",
        "without_reasoning",
      ]);
    const anthropic = refusals.errors.find((one) =>
      one.name.startsWith("Anthropic's output content filter"),
    );
    expect(
      refusalInError(undefined, anthropic?.body ?? "")?.retry,
    ).toBeUndefined();
  });
  test("a request without the reasoning carried from earlier steps keeps everything else, in order", () => {
    const body = {
      model: "gpt-6.1-sol",
      store: false,
      include: ["reasoning.encrypted_content"],
      input: [
        { role: "user", content: "Draft the update." },
        { type: "reasoning", id: "rs_1", summary: [], encrypted_content: "x" },
        { type: "function_call", call_id: "call_1", name: "search" },
        { type: "function_call_output", call_id: "call_1", output: "found" },
        { type: "reasoning", id: "rs_2", summary: [], encrypted_content: "y" },
        { type: "message", role: "assistant", content: [] },
      ],
    };
    const { body: alone, removed } = withoutCarriedReasoning(body);
    expect(removed).toBe(2);
    expect(alone).toEqual({
      ...body,
      input: [body.input[0], body.input[2], body.input[3], body.input[5]],
    });
    expect(withoutCarriedReasoning({ messages: [] })).toEqual({
      body: { messages: [] },
      removed: 0,
    });
  });
  test("a reasoning item sent twice in one request is counted as a repeat, a clean request as none", () => {
    const item = { type: "reasoning", id: "rs_1", encrypted_content: "x" };
    const call = { type: "function_call", call_id: "call_1", name: "search" };
    expect(carriedReasoning({ input: [item, call] })).toEqual({
      items: 1,
      duplicates: 0,
    });
    // The 12 Dec double-send: the step's reasoning put back again before its call.
    expect(carriedReasoning({ input: [item, { ...item }, call] })).toEqual({
      items: 2,
      duplicates: 1,
    });
    // The same encrypted content under another id is the same reasoning.
    expect(
      carriedReasoning({ input: [item, { ...item, id: "rs_9" }] }).duplicates,
    ).toBe(1);
    expect(carriedReasoning({ messages: [] })).toEqual({
      items: 0,
      duplicates: 0,
    });
  });
});

// Each wrong-file case starts a fresh process.
setDefaultTimeout(15_000);

type Case = {
  name: string;
  sign_in?: string;
  base_url?: string;
  provider?: string;
  model?: string;
  route: string;
  min_cacheable_tokens?: number;
  max_cacheable_tokens?: number | null;
  price_cliff_tokens?: number;
  marks_apply?: boolean;
  family_cache?: string;
};

const SHARED = join(import.meta.dir, "..");

describe("the route a real call takes", () => {
  for (const c of cases.cases as Case[]) {
    test(c.name, () => {
      const route = routeFor({
        signIn: c.sign_in,
        baseUrl: c.base_url,
        provider: c.provider,
        model: c.model,
      });
      expect(route.id).toBe(c.route as (typeof ROUTE_IDS)[number]);
      if (c.min_cacheable_tokens !== undefined)
        expect(minCacheableTokens(route, c.model)).toBe(c.min_cacheable_tokens);
      if (c.max_cacheable_tokens !== undefined)
        expect(maxCacheableTokens(route, c.model) ?? null).toBe(
          c.max_cacheable_tokens,
        );
      if (c.price_cliff_tokens !== undefined)
        expect(priceCliff(route, c.model)?.above_input_tokens).toBe(
          c.price_cliff_tokens,
        );
      if (c.marks_apply !== undefined)
        expect(marksApply(route, c.model)).toBe(c.marks_apply);
      if (c.family_cache !== undefined)
        expect(modelFamily(route, c.model)?.cache).toBe(
          c.family_cache as "cachePoint" | "automatic" | "none",
        );
    });
  }
});

describe("what every route says, once its extends are merged", () => {
  test("a route that extends another keeps what it does not say and replaces what it does", () => {
    const plan = MODEL_CALL_ROUTES["chatgpt-plan"];
    const api = MODEL_CALL_ROUTES["openai-api"];
    // Kept from the OpenAI API row.
    expect(plan.wire).toBe("openai.responses");
    expect(plan.cache.key_field).toBe("prompt_cache_key");
    expect(plan.reasoning).toEqual(api.reasoning);
    // Its own: the headers the plan routes its cache by. Its tools are the API's, hosted tool
    // search included (checked by hand on a ChatGPT plan, 12 Dec 2026).
    expect(plan.cache.session_headers).toEqual([
      "session-id",
      "thread-id",
      "x-client-request-id",
    ]);
    expect(plan.tools).toEqual(api.tools);
    expect(plan.tools.search_tool).toBe("tool_search");
    // An explicit null replaces: no speed tier on a plan.
    expect(plan.speed_tier).toBeNull();
  });

  test("Claude on Bedrock is the Anthropic row except where Bedrock differs", () => {
    const bedrock = MODEL_CALL_ROUTES["bedrock-claude"];
    const anthropic = MODEL_CALL_ROUTES["anthropic-api"];
    expect(bedrock.reasoning).toEqual(anthropic.reasoning);
    expect(bedrock.tools).toEqual(anthropic.tools);
    expect(bedrock.wire).toBe("bedrock.invoke_anthropic");
    // Live on 12 Dec 2026: Bedrock takes a request-wide mark and caches from it, as Anthropic does.
    expect(bedrock.cache.marks?.automatic_top_level).toBe(true);
    expect(bedrock.cache.marks?.automatic_top_level_verified).toBe(true);
    expect(bedrock.betas_accepted_verified).toBe(true);
    expect(bedrock.betas_in).toBe("body.anthropic_beta");
    expect(bedrock.always_send_max_tokens).toBe(true);
    // Bedrock takes tool search under its own name, and only the betas it lists.
    expect(bedrock.betas_accepted?.["advanced-tool-use-2025-11-20"]).toBe(
      "tool-search-tool-2025-10-19",
    );
    // Probed live on 12 Dec 2026: taken, so sent as they came; an unprobed beta is dropped.
    expect(bedrock.betas_accepted?.["interleaved-thinking-2025-05-14"]).toBe(
      "interleaved-thinking-2025-05-14",
    );
    expect(bedrock.betas_accepted?.["claude-code-20250219"]).toBe(
      "claude-code-20250219",
    );
    expect(bedrock.betas_accepted?.["files-api-2025-04-14"]).toBeUndefined();
    expect(anthropic.betas_accepted).toBeUndefined();
  });

  test("only a Claude plan's main conversation asks the hour: an API key and every cloud stay at five minutes", () => {
    // An hour re-writes the whole conversation at 2x base input, against 1.25x for five minutes, and
    // Claude Code asks it only on a subscription within its plan (code.claude.com/docs/en/prompt-caching,
    // "Which TTL each request gets"). Before 15 Dec 2026 the Anthropic and Bedrock rows also asked it
    // ahead of a wait they expected to be long.
    const askingTheHour = ROUTE_IDS.filter(
      (id) => MODEL_CALL_ROUTES[id].cache.long_lifetime_when !== undefined,
    );
    expect(askingTheHour).toEqual(["claude-plan"]);
    expect(MODEL_CALL_ROUTES["claude-plan"].cache.long_lifetime_when).toBe(
      "main_thread_on_plan",
    );
  });

  test("a hint the gateway sends comes from the row: no row names a field it never sends", () => {
    for (const id of ROUTE_IDS) {
      const { cache } = MODEL_CALL_ROUTES[id];
      for (const field of cache.never_send ?? []) {
        expect([id, cache.key_field]).not.toEqual([id, field]);
        expect([id, cache.session_body_field]).not.toEqual([id, field]);
      }
    }
  });

  test("Gemini on generateContent loads found tools through a call, with no explicit cache", () => {
    const gemini = MODEL_CALL_ROUTES["gemini-api"];
    expect(gemini.wire).toBe("gemini.generate_content");
    expect(gemini.tools.on_demand).toBe("call_found_tool");
    expect(gemini.cache.explicit_cache).toBeNull();
    expect(gemini.reasoning.pin_per_conversation).toBe("thinking_level");
  });

  /*
   * A STEP WITH TOOLS OFF KEEPS THE TOOL LIST. Candidate 2 on staging (12 Dec 2026): every last
   * step with tools off dropped the tool list, 15% of all uncached input and 131 of the 167
   * follow-on calls that read nothing from cache. OpenAI turns tools off with tool_choice "none";
   * Anthropic's cache breaks on a tool or tool_choice change, so both stay and a call is refused;
   * where a provider publishes nothing, the same.
   */
  test("a step with tools off keeps the tool list on every route: tool_choice none on OpenAI's, kept and refused elsewhere", () => {
    expect(MODEL_CALL_ROUTES["openai-api"].tools.off_step).toBe(
      "tool_choice_none",
    );
    expect(MODEL_CALL_ROUTES["chatgpt-plan"].tools.off_step).toBe(
      "tool_choice_none",
    );
    expect(MODEL_CALL_ROUTES["chatgpt-sign-in"].tools.off_step).toBe(
      "tool_choice_none",
    );
    for (const id of [
      "anthropic-api",
      "claude-plan",
      "bedrock-claude",
      "bedrock-other",
      "gemini-api",
      "xai-api",
      "openai-compatible",
      "compat-claude",
      "compat-gemini",
      "azure-openai",
      "openrouter",
      "openrouter-claude",
      "openrouter-gemini",
      "deepseek",
      "groq",
    ] as const)
      expect(MODEL_CALL_ROUTES[id].tools.off_step).toBe("keep_and_refuse");
  });

  test("the ChatGPT plan takes WebSocket continuation, checked live, one response per connection as Codex sends it", () => {
    const continuation = MODEL_CALL_ROUTES["chatgpt-plan"].continuation;
    expect(continuation?.verified).toBe(true);
    // No named lanes on the Codex backend: lanes lost the socket on 2,448 of 3,226 staging calls.
    expect(continuation?.max_in_flight).toBe(1);
  });

  /**
   * A REQUEST THAT NEVER STARTS ANSWERING, ON EVERY ROUTE. FOUND ON STAGING, 18 Dec 2026, on OpenAI:
   * one GPT-6.2 request got nothing for 300 s, was sent once more, and the run failed. FOUND ON
   * CLOUD, 25 Dec 2026, on Google: about one gemini-3.8-flash run in twelve waited the whole five
   * minutes on a request that sent nothing, because only OpenAI's routes had a rule. Every route now
   * abandons a request whose first byte hasn't come in its window and sends it once more on a fresh
   * connection; the window is sized from the first byte measured on each API, so it never cuts a
   * model that is still thinking, and it ends before the gateway's 295 s silence limit, so the one
   * more try can happen.
   */
  test("every route abandons a request that never starts, in a window longer than any real first byte", () => {
    const SILENCE_LIMIT_SECONDS = 295;
    for (const id of ROUTE_IDS) {
      const stall = stallPolicyOf(MODEL_CALL_ROUTES[id]);
      expect(stall, id).toBeDefined();
      expect(stall!.fresh_connection, id).toBe(true);
      expect(stall!.retries, id).toBeGreaterThan(0);
      for (const api of STALL_APIS) {
        const first = firstEventOf(stall!, { api, model: "any-model" });
        expect(first.seconds, `${id} ${api}`).toBeLessThan(
          SILENCE_LIMIT_SECONDS,
        );
        expect(first.retries, `${id} ${api}`).toBeGreaterThan(0);
      }
    }
    // The slowest first byte measured by hand on 25 Dec 2026, per route and API, and the least
    // margin over it a window keeps.
    const measured: [RouteId, StallApi, string, string | undefined, number][] =
      [
        // response.created comes before any reasoning (18 Dec 2026: 0.9 s at most).
        ["openai-api", "responses", "gpt-6.2-sol", "xhigh", 0.9],
        ["chatgpt-plan", "responses", "gpt-6.2-sol", "high", 0.9],
        // Chat Completions sends nothing, headers included, until the model has reasoned.
        ["openai-api", "chat_completions", "gpt-6.2-sol", "xhigh", 73.4],
        // message_start comes before Claude's thinking.
        ["anthropic-api", "messages", "claude-opus-5-6", "high", 1.4],
        // With its thinking notes streamed, Gemini's first byte comes in seconds on a quiet key.
        ["gemini-api", "generate_content", "gemini-4-carbon", "high", 9],
        // On OpenBot Cloud, while Google is in high demand, the request waits in Google's queue
        // first: slowest single try that answered, 30.4 s (26 Dec 2026). Measured on the traffic
        // the window is for, never only on a quiet key.
        ["gemini-api", "generate_content", "gemini-3.8-flash", undefined, 30.4],
      ];
    for (const [id, api, model, effort, seconds] of measured) {
      const first = firstEventOf(stallPolicyOf(MODEL_CALL_ROUTES[id])!, {
        api,
        model,
        effort,
      });
      expect(first.seconds, `${id} ${api} ${model}`).toBeGreaterThanOrEqual(
        2 * seconds,
      );
    }
    // Where the first byte is quick, the window is too, so a dead request is let go in seconds.
    for (const id of ["openai-api", "chatgpt-plan", "chatgpt-sign-in"] as const)
      expect(
        firstEventOf(stallPolicyOf(MODEL_CALL_ROUTES[id])!, {
          api: "responses",
        }).seconds,
      ).toBeLessThanOrEqual(60);
    // Gemini's waits on Google's queue too, but a request that never starts is still let go in
    // about a minute, never the five-minute silence the window replaced.
    expect(
      firstEventOf(stallPolicyOf(MODEL_CALL_ROUTES["gemini-api"])!, {
        api: "generate_content",
        model: "gemini-3.8-flash",
      }).seconds,
    ).toBeLessThanOrEqual(90);
    // Gemini's window counts on its thinking notes: without them its first byte waited 139 s on
    // gemini-3.8-flash and 309 s on gemini-4-carbon.
    expect(MODEL_CALL_ROUTES["gemini-api"].reasoning.stream_thoughts).toBe(
      true,
    );
  });

  /**
   * A BUSY PROVIDER'S QUEUE, ASKED AGAIN AT ONCE. FOUND ON CLOUD, 26 Dec 2026: Google held Gemini
   * requests in its queue while it was in high demand; the 30 s window cut them and sent each again
   * within half a second, to the back of the same queue, where 42 of 46 went silent again or were
   * refused as busy. Where a row sets a longer window for the try after a stall, that try waits
   * before it goes and gets at least the first try's window, and a call that never answers still ends
   * well before the gateway's 295 s silence limit (never the five-minute waits the window was for).
   */
  test("a try after a stall waits first and gets a window no shorter than the first, ending before the silence limit", () => {
    const SILENCE_LIMIT_SECONDS = 295;
    for (const id of ROUTE_IDS) {
      const stall = stallPolicyOf(MODEL_CALL_ROUTES[id]);
      if (!stall || stall.retry_first_event_seconds === undefined) continue;
      for (const api of STALL_APIS) {
        const first = firstEventOf(stall, { api, model: "any-model" });
        expect(first.retrySeconds, `${id} ${api}`).toBeGreaterThanOrEqual(
          first.seconds,
        );
        const longest =
          first.seconds +
          (first.retryWaitSeconds ?? 0) +
          first.retries * first.retrySeconds;
        expect(longest, `${id} ${api}`).toBeLessThan(
          SILENCE_LIMIT_SECONDS - 60,
        );
      }
    }
    const gemini = firstEventOf(
      stallPolicyOf(MODEL_CALL_ROUTES["gemini-api"])!,
      { api: "generate_content", model: "gemini-3.8-flash" },
    );
    expect(gemini.retrySeconds).toBeGreaterThan(gemini.seconds);
    expect(gemini.retryWaitSeconds).toBeGreaterThanOrEqual(1);
  });

  /**
   * SIGN IN WITH CHATGPT IS OPENAI'S OWN API, WITH WHAT IT LEAVES OUT. OpenBot Desktop's ChatGPT
   * sign-in calls api.openai.com/v1/responses through the server's model gateway, on OpenBot's own
   * engine. OpenAI's preview limitations: Responses tool_search is not supported, additional_tools
   * items are; WebSocket continuation is per connection and unchecked here; temperature and top_p are
   * to be omitted.
   */
  test("Sign in with ChatGPT loads found tools as additional_tools, sends no hosted search, no continuation, no sampling", () => {
    const row = MODEL_CALL_ROUTES["chatgpt-sign-in"];
    expect(row.wire).toBe("openai.responses");
    expect(row.provider).toBe("openai");
    expect(row.tools.on_demand).toBe("additional_tools_item");
    expect(row.continuation).toBeNull();
    expect(row.speed_tier).toBeNull();
    expect(row.reasoning.store).toBe(false);
    expect(
      routeFor({ signIn: "chatgpt-sign-in", model: "gpt-6.1-sol" }).id,
    ).toBe("chatgpt-sign-in");
    // A key at OpenAI's address is still OpenAI's API, never the sign-in's row.
    expect(
      routeFor({ baseUrl: "https://api.openai.com/v1", model: "gpt-6.1-sol" })
        .id,
    ).toBe("openai-api");
    expect(routeFor({ provider: "openai", model: "gpt-6.1-sol" }).id).toBe(
      "openai-api",
    );
  });

  test("every route that caches by explicit marks says where they go, four at most", () => {
    for (const id of ROUTE_IDS) {
      const { cache } = MODEL_CALL_ROUTES[id];
      if (cache.mode !== "explicit_marks") continue;
      expect(cache.marks).not.toBeNull();
      expect(cache.marks?.max).toBeGreaterThan(0);
      expect(cache.marks?.max).toBeLessThanOrEqual(4);
      expect(cache.marks?.places.length).toBeGreaterThan(0);
      expect(cache.marks?.places.length).toBeLessThanOrEqual(
        cache.marks?.max ?? 0,
      );
    }
  });

  /*
   * EACH PROVIDER'S OWN ROW, BY ITS OWN PUBLISHED RULES (read 2026-12-12). Before these rows Azure,
   * OpenRouter, DeepSeek and Groq fell to the generic OpenAI-compatible row: OpenRouter never got its
   * body `session_id` (first in its routing order), DeepSeek and Groq were sent a key and headers
   * they don't read, and Azure's "never send breakpoint fields before GPT-5.6" was written nowhere.
   */
  test("OpenRouter routes by one value three ways, on every family it serves", () => {
    for (const id of [
      "openrouter",
      "openrouter-claude",
      "openrouter-gemini",
    ] as const) {
      const { cache } = MODEL_CALL_ROUTES[id];
      expect([id, cache.session_body_field]).toEqual([id, "session_id"]);
      expect([id, cache.session_headers]).toEqual([id, ["x-session-id"]]);
      expect([id, cache.key_field]).toEqual([id, "prompt_cache_key"]);
      expect([id, cache.key_refusable]).toEqual([id, false]);
    }
  });

  test("Claude behind OpenRouter keeps Claude's four marks; Gemini behind any proxy is sent none", () => {
    const claude = MODEL_CALL_ROUTES["openrouter-claude"].cache.marks;
    const compat = MODEL_CALL_ROUTES["compat-claude"].cache.marks;
    expect(claude?.places).toEqual([
      "tools",
      "system",
      "previous_step",
      "moving_end",
    ]);
    expect(claude?.max).toBe(4);
    expect({ ...claude, automatic_top_level: false }).toEqual({ ...compat });
    expect(MODEL_CALL_ROUTES["openrouter-claude"].context.room_rule).toBe(
      "claude_code",
    );
    // A cache_control mark on Gemini makes OpenRouter (and LiteLLM) create a paid explicit cache:
    // live on 14 Dec 2026 it cost 15.6% more on a conversation's first call and read nothing implicit
    // caching didn't. Gemini behind a proxy caches implicitly, as Gemini direct does.
    for (const id of ["openrouter-gemini", "compat-gemini"] as const) {
      const { cache } = MODEL_CALL_ROUTES[id];
      expect([id, cache.mode, cache.marks]).toEqual([id, "automatic", null]);
    }
    expect(MODEL_CALL_ROUTES.openrouter.cache.marks).toBeNull();
  });

  test("Azure caches by itself and is never sent the breakpoint fields its older models refuse", () => {
    const azure = MODEL_CALL_ROUTES["azure-openai"];
    expect(azure.cache.mode).toBe("automatic");
    expect(azure.cache.marks).toBeNull();
    expect(azure.cache.key_field).toBe("prompt_cache_key");
    expect(azure.cache.never_send).toEqual([
      "prompt_cache_options",
      "prompt_cache_breakpoint",
    ]);
    expect(minCacheableTokens(azure, "gpt-5.5")).toBe(1024);
  });

  test("DeepSeek and Groq are sent no key and no header: neither reads one", () => {
    for (const id of ["deepseek", "groq"] as const) {
      const { cache } = MODEL_CALL_ROUTES[id];
      expect([id, cache.key_field]).toEqual([id, null]);
      expect([id, cache.session_headers]).toEqual([id, []]);
      expect([id, cache.session_body_field ?? null]).toEqual([id, null]);
    }
    expect(MODEL_CALL_ROUTES.groq.cache.fixed_per_conversation).toEqual([
      "tools",
      "tool_choice",
      "images",
    ]);
  });

  test("a minimum a provider doesn't publish is unknown, not zero: xAI, DeepSeek, Groq", () => {
    for (const id of ["xai-api", "deepseek", "groq", "openrouter"] as const)
      expect(MODEL_CALL_ROUTES[id].cache.min_cacheable_tokens).toEqual([
        { model: ".*", tokens: null, verified: false },
      ]);
  });

  test("Nova's marks go on the instructions and the turns, never the tools, and never past 20,000 tokens", () => {
    const other = MODEL_CALL_ROUTES["bedrock-other"];
    expect(other.cache.marks?.places).not.toContain("tools");
    expect(maxCacheableTokens(other, "us.amazon.nova-2-lite-v1:0")).toBe(20000);
    expect(other.cache.long_lifetime_seconds).toBeNull();
  });

  test("Gemini 4 leaves its last 2,050 tokens uncached, holds its generation config fixed, and writes cost more from 12 Jan 2027", () => {
    const gemini = MODEL_CALL_ROUTES["gemini-api"];
    const tail = (model: string) =>
      gemini.cache.uncached_tail_tokens?.find((rule) =>
        new RegExp(rule.model).test(model),
      )?.tokens;
    expect(tail("gemini-4-neon")).toBe(2050);
    expect(tail("gemini-3.8-flash")).toBe(2200);
    expect(gemini.cache.fixed_per_conversation).toEqual(
      expect.arrayContaining([
        "thinking_level",
        "generation_config",
        "response_format",
      ]),
    );
    expect(gemini.cache_charges).toEqual([
      {
        model: "(^|[./:])gemini-4-",
        from: "2027-01-12",
        write_multiplier: 1.25,
        min_lifetime_seconds: 300,
      },
    ]);
  });

  test("every row added for these providers says how its usage reads, in the shared shape", () => {
    for (const id of [
      "azure-openai",
      "openrouter",
      "openrouter-claude",
      "openrouter-gemini",
      "deepseek",
      "groq",
    ] as const) {
      const usage = (
        MODEL_CALL_ROUTES[id] as unknown as { usage?: Record<string, unknown> }
      ).usage;
      expect([id, Object.keys(usage ?? {}).sort()]).toEqual([
        id,
        [
          "absent_cache_read",
          "cache_read",
          "cache_write",
          "input",
          "input_includes_cached",
          "reports_cache",
          "shape",
          "sources",
        ],
      ]);
      expect(usage?.shape).toBe("openai_chat");
      expect(usage?.absent_cache_read).toBe("zero");
    }
    expect(
      (
        MODEL_CALL_ROUTES.deepseek as unknown as {
          usage: { cache_read: string[] };
        }
      ).usage.cache_read,
    ).toEqual([
      "prompt_tokens_details.cached_tokens",
      "prompt_cache_hit_tokens",
    ]);
  });

  test("Anthropic's four marks are the tools, the system prompt, the step before and the moving end", () => {
    expect(MODEL_CALL_ROUTES["anthropic-api"].cache.marks?.places).toEqual([
      "tools",
      "system",
      "previous_step",
      "moving_end",
    ]);
  });

  test("a hint a strict endpoint may refuse is marked so, only off the providers' own addresses", () => {
    for (const id of ROUTE_IDS) {
      const route = MODEL_CALL_ROUTES[id];
      const own = route.hosts.length > 0 || route.sign_in !== undefined;
      if (own) expect(route.cache.key_refusable).toBe(false);
    }
    expect(MODEL_CALL_ROUTES["openai-compatible"].cache.key_refusable).toBe(
      true,
    );
  });

  test("every row cites where its facts came from", () => {
    for (const id of ROUTE_IDS)
      expect(MODEL_CALL_ROUTES[id].sources.length).toBeGreaterThan(0);
  });

  test("the context room keeps the newest results whole and the rest as a short preview", () => {
    expect(CONTEXT_ROOM.keep_recent_results).toBeGreaterThanOrEqual(3);
    expect(CONTEXT_ROOM.keep_recent_results).toBeLessThanOrEqual(5);
    expect(CONTEXT_ROOM.preview_chars).toBe(200);
    expect(CONTEXT_ROOM.hold_boundary).toBe(true);
    expect(CONTEXT_ROOM.low_share).toBe(0.6);
    expect(CONTEXT_ROOM.clear_at_least_tokens).toBe(20000);
  });
});

describe("the model family behind an address", () => {
  test("a router's namespace, a Bedrock profile and a Vertex path all name their family", () => {
    expect(familyOf("anthropic/claude-sonnet-5.5")).toBe("claude");
    expect(familyOf("global.anthropic.claude-opus-5-5-v1:0")).toBe("claude");
    expect(familyOf("publishers/google/models/gemini-3.8-flash")).toBe(
      "gemini",
    );
    expect(familyOf("x-ai/grok-4.7")).toBe("grok");
    expect(familyOf("openai/gpt-6.1-sol")).toBe("gpt");
  });

  test("a model of no family named is none, never a guess", () => {
    expect(familyOf("llama3.3")).toBeUndefined();
    expect(familyOf("deepseek-v4")).toBeUndefined();
    expect(familyOf("")).toBeUndefined();
    expect(familyOf(undefined)).toBeUndefined();
  });
});

/*
 * REASONING ACROSS A MODEL SWITCH (fixtures/model-makers.json, which the Python twin is held to as
 * well): never to another maker, always within one, by the maker and never the wire.
 */
describe("whose reasoning a run on another model is sent", () => {
  test("each model id, however it is served, names its maker", () => {
    for (const [model, maker] of Object.entries(makers.makers))
      expect([model, makerOf(model)]).toEqual([model, maker]);
    expect(makerOf("")).toBeUndefined();
    expect(makerOf(undefined)).toBeUndefined();
  });

  test.each(makers.switches.map((one) => [one.why, one] as const))(
    "%s",
    (_why, one) => {
      expect(sameMaker(one.from, one.to)).toBe(one.sent);
    },
  );
});

/*
 * THE SAMPLING SETTINGS A MODEL TAKES (fixtures/model-call-routes.json, `sampling`, which the Python
 * reader is held to as well). Agno sends temperature 0.7 on every call and leaves it to LiteLLM's
 * own model list to drop it; that list did not know Claude Mythos 5.2, and a strict replay of the
 * call got Anthropic's 400 "`temperature` is deprecated for this model." (12 Dec 2026).
 */
describe("the sampling settings a model takes", () => {
  type SamplingCase = {
    name: string;
    model: string;
    api_version?: string;
    route?: string;
    sent: Record<string, unknown>;
    takes: string;
    drop: string[];
  };
  for (const c of cases.sampling as SamplingCase[]) {
    test(c.name, () => {
      expect(
        samplingTaken(c.model, c.api_version, { sent: c.sent, route: c.route })
          .takes,
      ).toBe(c.takes);
      expect(samplingToDrop(c.model, c.sent, c.api_version, c.route)).toEqual(
        c.drop,
      );
    });
  }

  test("every Claude model released so far from 4.7 on takes none, on every way it is named", () => {
    for (const model of [
      "claude-opus-4-7",
      "claude-opus-4-8",
      "claude-opus-5",
      "claude-opus-5-5",
      "claude-sonnet-5",
      "claude-sonnet-5-5",
      "claude-haiku-5-5",
      "claude-fable-5",
      "claude-fable-5-1",
      "claude-fable-5-2",
      "claude-mythos-5",
      "claude-mythos-5-1",
      "claude-mythos-5-2",
      "claude-mythos-preview",
      "claude-sonnet-5-5[1m]",
      "us.anthropic.claude-opus-5-5",
      "anthropic.claude-haiku-5-5",
      "publishers/anthropic/models/claude-sonnet-5-5",
      "openrouter/anthropic/claude-opus-5.5",
    ])
      expect(samplingTaken(model).takes).toBe("none");
  });
});

describe("a wrong file stops the process at startup with the key it got wrong", () => {
  type EditableRoute = {
    extends?: string;
    wire?: string;
    hosts?: string[];
    cache: { marks: unknown };
  };
  type EditableFile = { routes: Record<string, EditableRoute> };

  /** One row of the copy, to change. */
  function row(file: EditableFile, id: string): EditableRoute {
    const found = file.routes[id];
    if (!found) throw new Error(`no ${id} row in the file`);
    return found;
  }

  /** Loads the module beside a changed copy of the file, in its own process. */
  function loadWith(change: (file: EditableFile) => void): {
    code: number;
    said: string;
  } {
    const dir = mkdtempSync(join(tmpdir(), "model-call-policy-"));
    copyFileSync(
      join(SHARED, "model-call-policy.ts"),
      join(dir, "model-call-policy.ts"),
    );
    const file = JSON.parse(
      readFileSync(join(SHARED, "model-call-policy.json"), "utf8"),
    );
    change(file);
    writeFileSync(join(dir, "model-call-policy.json"), JSON.stringify(file));
    const run = Bun.spawnSync({
      cmd: [
        process.execPath,
        "-e",
        `await import(${JSON.stringify(join(dir, "model-call-policy.ts"))})`,
      ],
      stderr: "pipe",
      stdout: "pipe",
    });
    return { code: run.exitCode, said: run.stderr.toString() };
  }

  test("the file as it is loads", () => {
    expect(loadWith(() => {}).code).toBe(0);
  });

  test("a route nobody has heard of", () => {
    const { code, said } = loadWith((file) => {
      file.routes.mystery = row(file, "openai-compatible");
    });
    expect(code).not.toBe(0);
    expect(said).toContain("routes has a mystery row");
  });

  test("an extends that names no route", () => {
    const { code, said } = loadWith((file) => {
      row(file, "claude-plan").extends = "anthropic";
    });
    expect(code).not.toBe(0);
    expect(said).toContain("routes.claude-plan.extends names no route");
  });

  test("a wire nobody speaks", () => {
    const { code, said } = loadWith((file) => {
      row(file, "xai-api").wire = "grpc";
    });
    expect(code).not.toBe(0);
    expect(said).toContain("routes.xai-api.wire must be one of");
  });

  test("explicit marks with nowhere to put them", () => {
    const { code, said } = loadWith((file) => {
      row(file, "anthropic-api").cache.marks = null;
    });
    expect(code).not.toBe(0);
    expect(said).toContain(
      "routes.anthropic-api.cache.marks must say where the marks go",
    );
  });

  test("a try after a refusal that nobody has heard of", () => {
    const { code, said } = loadWith((file) => {
      const openai = file.routes["openai-api"] as unknown as {
        refusals: { errors: { retry?: string[] }[] };
      };
      const first = openai.refusals.errors[0];
      if (first) first.retry = ["as_sent", "louder"];
    });
    expect(code).not.toBe(0);
    expect(said).toContain(
      "routes.openai-api.refusals.errors[0].retry must list",
    );
  });

  test("a window that is no number of tokens, or cites nothing", () => {
    type Windows = { windows: { models: Record<string, unknown>[] } };
    const tokens = loadWith((file) => {
      const first = (file as unknown as Windows).windows.models[0];
      if (first) first.tokens = 922.5;
    });
    expect(tokens.code).not.toBe(0);
    expect(tokens.said).toContain(
      "windows.models[0].tokens must be a whole number of tokens",
    );
    const source = loadWith((file) => {
      const first = (file as unknown as Windows).windows.models[0];
      if (first) delete first.source;
    });
    expect(source.code).not.toBe(0);
    expect(source.said).toContain("windows.models[0].source must be said");
  });

  test("a usage section that reads nothing, or a missing count nobody can read", () => {
    type Usage = { usage?: Record<string, unknown> };
    const missing = loadWith((file) => {
      delete (row(file, "gemini-api") as Usage).usage;
    });
    expect(missing.code).not.toBe(0);
    expect(missing.said).toContain(
      "routes.gemini-api.usage must say where the provider counts",
    );
    const rule = loadWith((file) => {
      const usage = (row(file, "compat-gemini") as Usage).usage;
      if (usage) usage.absent_cache_read = "maybe";
    });
    expect(rule.code).not.toBe(0);
    expect(rule.said).toContain(
      "routes.compat-gemini.usage.absent_cache_read must be one of zero, unknown",
    );
    const path = loadWith((file) => {
      const usage = (row(file, "openai-compatible") as Usage).usage;
      if (usage) usage.cache_read = ["prompt_tokens_details[0]"];
    });
    expect(path.code).not.toBe(0);
    expect(path.said).toContain(
      "routes.openai-compatible.usage.cache_read[0] must be a dotted path",
    );
    const family = loadWith((file) => {
      const families = (
        row(file, "bedrock-other") as unknown as {
          model_families: { usage?: unknown }[];
        }
      ).model_families;
      const first = families[0];
      if (first) first.usage = { shape: "gemini" };
    });
    expect(family.code).not.toBe(0);
    expect(family.said).toContain(
      "routes.bedrock-other.model_families[0].usage.shape is not something a family may read apart",
    );
  });

  test("a minimum left unknown that doesn't say it isn't verified", () => {
    const { code, said } = loadWith((file) => {
      (
        row(file, "xai-api").cache as unknown as {
          min_cacheable_tokens: Record<string, unknown>[];
        }
      ).min_cacheable_tokens = [{ model: ".*", tokens: null }];
    });
    expect(code).not.toBe(0);
    expect(said).toContain(
      "routes.xai-api.cache.min_cacheable_tokens[0].tokens is null, so it must say verified false",
    );
  });

  test("a body session field on a row that sends no key", () => {
    const { code, said } = loadWith((file) => {
      const cache = row(file, "deepseek").cache as unknown as Record<
        string,
        unknown
      >;
      cache.session_body_field = "session_id";
    });
    expect(code).not.toBe(0);
    expect(said).toContain(
      "routes.deepseek.cache.session_body_field carries the key's value",
    );
  });

  test("a shared address that is neither true nor false", () => {
    const { code, said } = loadWith((file) => {
      (
        row(file, "openrouter") as unknown as Record<string, unknown>
      ).shared_address = "yes";
    });
    expect(code).not.toBe(0);
    expect(said).toContain(
      "routes.openrouter.shared_address must be true or false",
    );
  });

  test("a dated cache charge with no date", () => {
    const { code, said } = loadWith((file) => {
      const gemini = row(file, "gemini-api") as unknown as {
        cache_charges: Record<string, unknown>[];
      };
      const first = gemini.cache_charges[0];
      if (first) first.from = "January";
    });
    expect(code).not.toBe(0);
    expect(said).toContain(
      "routes.gemini-api.cache_charges[0].from must be a date",
    );
  });

  test("a host pattern that is not one", () => {
    const { code, said } = loadWith((file) => {
      row(file, "openai-api").hosts = ["(api.openai.com"];
    });
    expect(code).not.toBe(0);
    expect(said).toContain(
      "routes.openai-api.hosts[0] is not a regular expression",
    );
  });

  type SamplingFile = {
    sampling: {
      families: Record<
        string,
        { sources?: unknown; takes_none: { from_api_version?: unknown } }
      >;
    };
  };
  function claudeSampling(file: EditableFile) {
    const claude = (file as unknown as SamplingFile).sampling.families.claude;
    if (!claude) throw new Error("no claude sampling rule in the file");
    return claude;
  }

  test("a sampling rule that cites nothing", () => {
    const { code, said } = loadWith((file) => {
      claudeSampling(file).sources = [];
    });
    expect(code).not.toBe(0);
    expect(said).toContain("sampling.families.claude.sources must say where");
  });

  test("a sampling rule for a family nobody has heard of", () => {
    const { code, said } = loadWith((file) => {
      const families = (file as unknown as SamplingFile).sampling.families;
      families.llama = claudeSampling(file);
    });
    expect(code).not.toBe(0);
    expect(said).toContain("sampling.families.llama names no family");
  });

  test("a route that takes no sampling, which no route row names", () => {
    const { code, said } = loadWith((file) => {
      const sampling = (
        file as unknown as {
          sampling: { routes: Record<string, unknown> };
        }
      ).sampling;
      sampling.routes["chatgpt-pro"] = sampling.routes["chatgpt-plan"];
    });
    expect(code).not.toBe(0);
    expect(said).toContain("sampling.routes.chatgpt-pro names no route");
  });

  test("an API version that is not a date", () => {
    const { code, said } = loadWith((file) => {
      claudeSampling(file).takes_none.from_api_version = "October";
    });
    expect(code).not.toBe(0);
    expect(said).toContain(
      "sampling.families.claude.takes_none.from_api_version must be a date",
    );
  });
});
