import { describe, expect, test } from "bun:test";
import {
  planRoom,
  type RoomEntry,
  refusedFrom,
  roomRule,
  roomRuleFor,
  ruleAtLevel,
} from "../context-room";
import { clearTriggerFor } from "../context-window";
import {
  gatewayCompactionOn,
  gatewayCompactsOn,
  MODEL_CALL_ROUTES,
  MODEL_ROOM_RULES,
  ROUTE_IDS,
  roomRuleOf,
  routeFor,
} from "../model-call-policy";

/**
 * EACH ROUTE KEEPS A LONG RUN'S HISTORY BY ITS PROVIDER'S OWN WAY, picked in one place.
 *
 * The OpenAI routes take the one rule kind of the leaders' harnesses (`compact`): no clearing below
 * the compaction point, at 90% of Codex's window for the model (openai/codex models.json,
 * openai_models.rs:496-500, read 12 Dec 2026), OpenAI's own compaction there, and every result sent
 * as it arrived, never cut or cleared again. Every other route takes Claude Code's rule
 * (room-rules-claude.test.ts for the Claude routes): nothing cleared mid-run on any route.
 */
describe("the rule each route keeps a long run's history by", () => {
  test("the OpenAI API and the ChatGPT plan clear nothing below the compaction point, and compact at 90% with OpenAI's own compaction", () => {
    for (const id of [
      "openai-api",
      "chatgpt-plan",
      "chatgpt-sign-in",
    ] as const) {
      const route = MODEL_CALL_ROUTES[id];
      const policy = roomRuleOf(route);
      expect(policy.kind).toBe("compact");
      expect(policy.kind === "compact" && policy.compaction).toBe(
        "openai_server",
      );
      // One table value for both routes: openai-api names it, chatgpt-plan extends that row.
      expect(policy.name).toBe("codex");
      // gpt-6.1-sol: Codex's 500,000 window, not the API's 922,000; compaction at 450,000.
      const sol = roomRuleFor({ route, model: "gpt-6.1-sol", window: 922_000 });
      expect(sol.kind).toBe("compact");
      expect(sol.window).toBe(500_000);
      expect(sol.compactAt).toBe(450_000);
      expect(sol.trigger).toBe(450_000);
      // The hard cap: 95% of the model's own window, where the room makes room as a last resort.
      expect(sol.hardCap).toBe(875_900);
      // OpenAI's documented ~4 characters a token, until the conversation's own rate is measured.
      expect(sol.charsPerToken).toBe(4);
      /*
       * After a provider's too-long refusal the harder tries lower from the clear rule's trigger,
       * the same tries every route had, never from the compaction point (FOUND ON THE FUSED HEAD,
       * 12 Dec 2026: gpt-6-luna's refused chat was summarized in other parts than every route's).
       */
      expect(sol.refusalTrigger).toBe(clearTriggerFor(922_000));
      expect(refusedFrom(sol, sol.trigger)).toBe(clearTriggerFor(922_000));
      expect(refusedFrom(sol, 30_000)).toBe(30_000);
      // David, 12 Dec: follow Codex past the 272K price step. The route's price cliff moves nothing.
      expect(
        roomRuleFor({
          route,
          model: "gpt-6.1-sol",
          window: 922_000,
          priceCliffTokens: 272_000,
        }),
      ).toEqual(sol);
      // A long result's whole stays readable: by search or by parts, from the start of the run.
      expect(sol.recall).toBe(true);
      // Every 272K model compacts at 244,800, as Codex's own users see it.
      expect(
        roomRuleFor({ route, model: "gpt-6.3-astra", window: 922_000 })
          .compactAt,
      ).toBe(244_800);
      // An unknown model: Codex's fallback window, 272,000.
      expect(roomRuleFor({ route, model: "some-new-model" }).window).toBe(
        272_000,
      );
      // A listing that says less wins.
      expect(
        roomRuleFor({ route, model: "gpt-6.1-sol", window: 128_000 }).window,
      ).toBe(128_000);
    }
  });

  /*
   * NO ROUTE CLEARS MID-RUN. FOUND IN THE HARNESS ROUND, 14 Dec 2026: the Claude and OpenAI rows had
   * moved to the leaders' rules, and every row that named none (Gemini, Grok, Bedrock's other models,
   * every OpenAI-compatible address, Azure, OpenRouter, DeepSeek, Groq) still cleared old results
   * from 100,000 input tokens: the clearing that caused 25 to 170 re-reads a task. Claude Code is the
   * standard on every route, Codex only where the GPT model itself works differently (AGENTS.md).
   */
  test("every route names its rule: Codex's on the GPT routes, Claude Code's on every other", () => {
    const gpt = new Set([
      "openai-api",
      "chatgpt-plan",
      "chatgpt-sign-in",
      "azure-openai",
    ]);
    for (const id of ROUTE_IDS) {
      const route = MODEL_CALL_ROUTES[id];
      expect(route.context.room_rule).toBeDefined();
      expect([id, roomRuleOf(route).name]).toEqual([
        id,
        gpt.has(id) ? "codex" : "claude_code",
      ]);
      expect(roomRuleOf(route).kind).toBe("compact");
    }
    // Only where no route is known at all does the clearing rule still apply.
    expect(roomRuleFor({ window: 1_000_000 })).toEqual(
      roomRule(clearTriggerFor(1_000_000)),
    );
  });

  /*
   * THE RULE FOLLOWS THE MODEL'S FAMILY ON EVERY HOST. FOUND BY THE CACHING STUDY, 14 Dec 2026: the
   * rule was picked by the host alone, so GPT
   * on OpenRouter, Bedrock or any OpenAI-compatible address took Claude Code's rule and grew to
   * 367,000, past GPT's own 272,000 price step, instead of compacting at Codex's 90%. Each family
   * keeps its own maker's harness wherever it is served; a family the table names no rule for keeps
   * its host's. Asked the way every engine asks: the address and the model, through routeFor.
   */
  test("a model keeps its family's rule on every host: GPT Codex's, Claude Claude Code's", () => {
    const hosts: ReadonlyArray<
      readonly [string, string, string, number, number]
    > = [
      // [address, model, rule, window, compaction point]
      ["https://api.openai.com/v1", "gpt-5.5", "codex", 922_000, 244_800],
      [
        "https://contoso.openai.azure.com/openai/v1",
        "gpt-6.2-sol",
        "codex",
        922_000,
        450_000,
      ],
      [
        "https://openrouter.ai/api/v1",
        "openai/gpt-6.2-sol",
        "codex",
        922_000,
        450_000,
      ],
      [
        "https://bedrock-runtime.us-east-1.amazonaws.com",
        "openai.gpt-6-sol",
        "codex",
        922_000,
        244_800,
      ],
      ["http://127.0.0.1:4000/v1", "gpt-5.5", "codex", 922_000, 244_800],
      [
        "https://api.anthropic.com/v1",
        "claude-opus-5-5",
        "claude_code",
        1_000_000,
        367_000,
      ],
      [
        "https://bedrock-runtime.us-east-1.amazonaws.com",
        "us.anthropic.claude-opus-5-5",
        "claude_code",
        1_000_000,
        367_000,
      ],
      [
        "https://us-east5-aiplatform.googleapis.com/v1",
        "claude-opus-5-5",
        "claude_code",
        1_000_000,
        367_000,
      ],
      [
        "https://openrouter.ai/api/v1",
        "anthropic/claude-opus-5-5",
        "claude_code",
        1_000_000,
        367_000,
      ],
      [
        "http://127.0.0.1:4000/v1",
        "claude-opus-5-5",
        "claude_code",
        1_000_000,
        367_000,
      ],
      // A family the table names no rule for keeps its host's (Claude Code's on every non-GPT row).
      [
        "https://openrouter.ai/api/v1",
        "meta-llama/llama-4-maverick",
        "claude_code",
        1_000_000,
        367_000,
      ],
    ];
    const got = hosts.map(([baseUrl, model, , window]) => {
      const route = routeFor({ baseUrl, model });
      const rule = roomRuleFor({ route, model, window });
      return [baseUrl, model, rule.name, window, rule.compactAt] as const;
    });
    expect(got).toEqual(hosts);
    // The gateway compacts GPT the Codex way on the Responses API wherever it is served: OpenRouter
    // and Azure pass OpenAI's compaction item on; a host that refuses it gets the same-prefix summary.
    const openrouter = routeFor({
      baseUrl: "https://openrouter.ai/api/v1",
      model: "openai/gpt-6.2-sol",
    });
    expect(
      gatewayCompactsOn(openrouter, "openai.responses", "openai/gpt-6.2-sol"),
    ).toBe(true);
    expect(
      gatewayCompactsOn(openrouter, "anthropic.messages", "openai/gpt-6.2-sol"),
    ).toBe(false);
  });

  /*
   * EVERY BOT ON CHAT COMPLETIONS IS COMPACTED TOO (harness round, 17 Dec 2026): the gateway
   * compacted only on the Messages and Responses APIs, so Gemini, Grok, Groq, Mistral and any stock
   * AG-UI Bot whose framework speaks Chat Completions had no compaction near the window and none on a
   * "too long" refusal. On Chat Completions every compact rule compacts with Claude Code's summary on
   * the same prefix; a GPT there too, as Codex summarizes on a provider without OpenAI's compaction.
   */
  test("on Chat Completions the gateway compacts every compact rule with a summary on the same prefix", () => {
    const cases = [
      [
        "https://generativelanguage.googleapis.com/v1beta/openai",
        "gemini-3.8-flash",
      ],
      ["https://api.x.ai/v1", "grok-4"],
      ["https://api.groq.com/openai/v1", "moonshotai/kimi-k3"],
      ["https://llm.example.com/v1", "mistral-large-3"],
      ["https://api.anthropic.com/v1", "claude-sonnet-5-5"],
      ["https://api.openai.com/v1", "gpt-6.1-sol"],
      ["https://openrouter.ai/api/v1", "openai/gpt-6.2-sol"],
    ] as const;
    for (const [baseUrl, model] of cases) {
      const route = routeFor({ baseUrl, model });
      expect({
        model,
        on: gatewayCompactionOn(route, "openai.chat", model),
      }).toEqual({
        model,
        on: "same_prefix_summary",
      });
      expect(gatewayCompactsOn(route, "openai.chat", model)).toBe(true);
    }
    // Each way still on its own wire, and nowhere the gateway doesn't compact.
    const claude = routeFor({
      baseUrl: "https://api.anthropic.com/v1",
      model: "claude-sonnet-5-5",
    });
    expect(
      gatewayCompactionOn(claude, "anthropic.messages", "claude-sonnet-5-5"),
    ).toBe("same_prefix_summary");
    const gpt = routeFor({
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-6.1-sol",
    });
    expect(gatewayCompactionOn(gpt, "openai.responses", "gpt-6.1-sol")).toBe(
      "openai_server",
    );
    expect(
      gatewayCompactionOn(gpt, "gemini.generate_content", "gpt-6.1-sol"),
    ).toBeUndefined();
    expect(gatewayCompactionOn(gpt, "toString", "gpt-6.1-sol")).toBeUndefined();
    // A route whose rule clears is never compacted by the gateway, on any wire.
    expect(gatewayCompactionOn(undefined, "openai.chat")).toBeUndefined();
  });

  /*
   * GROK ON XAI'S RESPONSES API IS COMPACTED TOO (harness round, 17 Dec 2026): the last route the
   * gateway didn't compact. A rule that summarizes compacts with the same summary on the Responses
   * API, as Codex summarizes on every provider but OpenAI and Azure; GPT keeps OpenAI's own there.
   */
  test("on the Responses API the gateway compacts a summarizing rule with the same summary, Grok's on xAI first", () => {
    const grok = routeFor({ baseUrl: "https://api.x.ai/v1", model: "grok-4" });
    expect(grok?.id).toBe("xai-api");
    expect(grok?.wire).toBe("openai.responses");
    expect(gatewayCompactionOn(grok, "openai.responses", "grok-4")).toBe(
      "same_prefix_summary",
    );
    expect(gatewayCompactsOn(grok, grok?.wire ?? "", "grok-4")).toBe(true);
    const claude = routeFor({
      baseUrl: "https://api.anthropic.com/v1",
      model: "claude-sonnet-5-5",
    });
    expect(
      gatewayCompactionOn(claude, "openai.responses", "claude-sonnet-5-5"),
    ).toBe("same_prefix_summary");
    const gpt = routeFor({
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-6.1-sol",
    });
    expect(gatewayCompactionOn(gpt, "openai.responses", "gpt-6.1-sol")).toBe(
      "openai_server",
    );
    // Every row's own wire is compacted where its rule compacts: no route left keeping a hard cap.
    for (const id of ROUTE_IDS) {
      const route = MODEL_CALL_ROUTES[id];
      if (roomRuleOf(route).kind !== "compact") continue;
      if (
        !["anthropic.messages", "openai.chat", "openai.responses"].includes(
          route.wire,
        )
      )
        continue;
      expect({ id, on: gatewayCompactsOn(route, route.wire) }).toEqual({
        id,
        on: true,
      });
    }
  });

  test("on every route a run of 200,000 tokens is sent whole: nothing cleared mid-run", () => {
    const step = (n: number): RoomEntry[] => [
      { kind: "other", chars: 50, callIds: [`c${n}`] },
      {
        kind: "result",
        callId: `c${n}`,
        tool: "slack__SLACK_SEARCH_MESSAGES",
        text: `R${n} ${"owner Priya, stage won. ".repeat(1_000)}`,
      },
    ];
    const ask: RoomEntry = {
      kind: "other",
      chars: 40,
      fromPerson: true,
      id: "a",
    };
    // About 600,000 characters: 200,000 tokens at 3, 240,000 at 2.5, 150,000 at 4.
    const entries = [
      ask,
      ...Array.from({ length: 25 }, (_, n) => step(n)).flat(),
    ];
    for (const id of ROUTE_IDS) {
      const route = MODEL_CALL_ROUTES[id];
      const rule = roomRuleFor({ route, window: 1_000_000 });
      const plan = planRoom(entries, undefined, rule);
      expect([id, plan.tokens > 100_000]).toEqual([id, true]);
      expect([id, plan.notes.size, plan.leftOutAdded.length]).toEqual([
        id,
        0,
        0,
      ]);
    }
  });

  test("a window past Claude Code's 400,000 auto window compacts near 367,000, and a small one at half of it", () => {
    const at = (
      id: (typeof ROUTE_IDS)[number],
      model: string,
      window?: number,
    ) => {
      const rule = roomRuleFor({ route: MODEL_CALL_ROUTES[id], model, window });
      return { compactAt: rule.compactAt, hardCap: rule.hardCap };
    };
    // A 1M Gemini, as Claude Code compacts a native-1M model: about 367,000.
    expect(at("gemini-api", "gemini-3-pro-preview", 1_048_576)).toEqual({
      compactAt: 367_000,
      hardCap: 1_032_076,
    });
    // Grok's 500,000: held to the 400,000 auto window too.
    expect(at("xai-api", "grok-4.6", 500_000).compactAt).toBe(367_000);
    // A 128,000 window: the window less 33,000, as Claude Code compacts at its window's edge.
    expect(at("groq", "llama-3.3-70b-versatile", 128_000)).toEqual({
      compactAt: 95_000,
      hardCap: 111_500,
    });
    // No window known: the rule's fallback, 200,000.
    expect(at("openai-compatible", "some-local-model")).toEqual({
      compactAt: 167_000,
      hardCap: 183_500,
    });
    // A window smaller than Claude Code's 33,000 buffer: half of it, never below zero.
    expect(
      at("bedrock-other", "mistral.mistral-large-2407-v1:0", 32_768),
    ).toEqual({
      compactAt: 16_384,
      hardCap: 24_576,
    });
    expect(at("bedrock-other", "meta.llama3-8b-instruct-v1:0", 8_192)).toEqual({
      compactAt: 4_096,
      hardCap: 6_144,
    });
    // A Claude the auto window doesn't name keeps its own window, as before.
    expect(at("anthropic-api", "claude-sonnet-4-5", 1_000_000).compactAt).toBe(
      967_000,
    );
  });

  test("a harder try after a refusal counts as the refused request did, and clears", () => {
    const base = roomRuleFor({
      route: MODEL_CALL_ROUTES["anthropic-api"],
      model: "claude-opus-5-5",
      window: 1_000_000,
    });
    const step = (n: number): RoomEntry[] => [
      { kind: "other", chars: 50, callIds: [`c${n}`] },
      {
        kind: "result",
        callId: `c${n}`,
        tool: "gmail",
        text: "x".repeat(20_000),
      },
    ];
    const ask: RoomEntry = {
      kind: "other",
      chars: 40,
      fromPerson: true,
      id: "a",
    };
    const entries = [
      ask,
      ...Array.from({ length: 7 }, (_, n) => step(n)).flat(),
    ];
    // About 56,000 tokens at Claude Code's 2.5 a token: refused, the harder trigger is 50,000.
    expect(planRoom(entries, undefined, base).tokens).toBeGreaterThan(55_000);
    for (const stage of [1, 2, 3]) {
      const harder = ruleAtLevel(base, { stage, trigger: 50_000 });
      expect(harder.charsPerToken).toBe(base.charsPerToken);
      // A harder stage is not a compaction: it keeps what the stage keeps, not the newest 60,000.
      expect(harder.keepRecent).toBeUndefined();
      const plan = planRoom(entries, undefined, harder);
      expect([stage, plan.added.length > 0]).toEqual([stage, true]);
      expect(plan.tokens).toBeLessThan(50_000);
    }
  });

  test("on the OpenAI routes a result is sent as it arrived, and nothing is cleared below the compaction point", () => {
    const route = MODEL_CALL_ROUTES["chatgpt-plan"];
    const rule = roomRuleFor({
      route,
      model: "gpt-6.1-sol",
      window: 922_000,
    });
    const text = `START ${"row: owner Priya, stage won. ".repeat(6_000)} END`;
    const step = (n: number): RoomEntry[] => [
      { kind: "other", chars: 50, callIds: [`c${n}`] },
      { kind: "result", callId: `c${n}`, tool: "gmail", text },
    ];
    const ask: RoomEntry = {
      kind: "other",
      chars: 40,
      fromPerson: true,
      id: "a",
    };
    // About 270,000 tokens of results: far past every clearing rule's 100,000, under 450,000.
    const steps = Array.from({ length: 6 }, (_, n) => step(n)).flat();
    const plan = planRoom([ask, ...steps], undefined, rule);
    expect(plan.tokens).toBeGreaterThan(250_000);
    expect(plan.tokens).toBeLessThan(rule.trigger);
    expect(plan.notes.size).toBe(0);
    expect(plan.added).toEqual([]);
    expect(plan.leftOutAdded).toEqual([]);
  });

  test("a route can only name a rule the table has, and 'clear' is always one", () => {
    expect(MODEL_ROOM_RULES.get("clear")?.kind).toBe("clear");
    for (const id of ROUTE_IDS) {
      const name = MODEL_CALL_ROUTES[id].context.room_rule;
      if (name !== undefined) expect(MODEL_ROOM_RULES.has(name)).toBe(true);
    }
  });
});
