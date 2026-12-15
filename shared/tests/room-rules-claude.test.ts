import { describe, expect, test } from "bun:test";
import {
  anthropicClearing,
  planRoom,
  type RoomEntry,
  roomRule,
  roomRuleFor,
} from "../context-room";
import { contextWindowFor } from "../context-window";
import {
  compactPoints,
  MODEL_CALL_ROUTES,
  ROUTE_IDS,
  roomRuleOf,
} from "../model-call-policy";

/**
 * THE CLAUDE ROUTES KEEP A LONG RUN'S HISTORY AS CLAUDE CODE DOES (`claude_code`, kind `compact`).
 *
 * Claude Code clears nothing mid-run: every request it sends starts with the one before, until it
 * compacts near its auto-compact window, 400,000 on a model with a native 1M window, at about 367,000
 * (code.claude.com/docs/en/model-config, "Compaction near 400K on a 1M model", read 12 Dec 2026; its
 * own recorded requests on this Mac, 2.1.339). It sends no clear_tool_uses edit. So on every Claude
 * route: no clearing and no step left out below the hard cap, the gateway's compaction at the window
 * less 33,000, and Anthropic's own clearing never sent.
 */
describe("Claude Code's rule on every Claude route", () => {
  const CLAUDE = [
    "anthropic-api",
    "claude-plan",
    "bedrock-claude",
    "compat-claude",
    "openrouter-claude",
  ];

  test("the kind is general: a share of the window and another compaction read the same way", () => {
    // OpenAI's server compaction at 90% of a 500,000 window, its hard cap at 95% of the model's own.
    const shared = {
      kind: "compact" as const,
      windows: [{ model: "gpt-6\\.1-sol", tokens: 500_000 }],
      fallback_window_tokens: 272_000,
      compact_at_share: 0.9,
      hard_cap_share: 0.95,
      compaction: "openai_server" as const,
      read_back: true,
      sources: [],
    };
    expect(compactPoints(shared, "gpt-6.1-sol", 922_000)).toEqual({
      window: 500_000,
      compactAt: 450_000,
      hardCap: 875_900,
    });
    // A model the windows don't name counts in its own, else the fallback.
    expect(compactPoints(shared, "gpt-7", undefined)).toEqual({
      window: 272_000,
      compactAt: 244_800,
      hardCap: 258_400,
    });
  });

  /*
   * FOUND BY THE LIVE CHECK (12 Dec 2026, helper 2's request 18 on the OpenAI route): the provider
   * counted 294,000, then a step added 609,000 characters of part-reads. At a floor of 3 characters a
   * token the room counted 497,000, past the 475,000 hard cap, and cleared to 285,000; the
   * conversation's own rate was 4.2, the request about 438,000. On a rule that compacts, nothing but
   * the route's compaction acts below the hard cap.
   */
  test("a big step counted at the conversation's own rate: nothing cleared below the hard cap, on a Claude rule and an OpenAI-shaped one", () => {
    const claude = roomRuleFor({
      route: MODEL_CALL_ROUTES["anthropic-api"],
      model: "claude-opus-5-5",
      window: 1_000_000,
    });
    const openai = {
      ...roomRule(450_000),
      kind: "compact" as const,
      compactAt: 450_000,
      window: 500_000,
      hardCap: 475_000,
      charsPerToken: 4,
    };
    const entries: RoomEntry[] = [
      { kind: "other", chars: 40, fromPerson: true, id: "ask" },
    ];
    for (let step = 0; step < 41; step += 1)
      entries.push(
        { kind: "other", chars: 80, callIds: [`part-${step}`] },
        {
          kind: "result",
          callId: `part-${step}`,
          tool: "read_result_part",
          text: `part ${step} ${"y".repeat(29_000)}`,
        },
      );
    const total = entries.reduce(
      (sum, entry) =>
        sum + (entry.kind === "result" ? entry.text.length : entry.chars),
      0,
    );
    // The provider's count came before the last 609,000 characters were added, at a rate of 4.2.
    const held = {
      v: 1 as const,
      cleared: [],
      last: { chars: total - 609_000, tokens: 294_000, rate: 4.2 },
    };
    for (const rule of [
      { ...claude, trigger: 450_000, compactAt: 450_000, hardCap: 475_000 },
      openai,
    ]) {
      const plan = planRoom(entries, held, rule, 0);
      // 294,000 + 609,000 / 4.2: about 439,000, under the compaction point and the hard cap.
      expect(Math.abs(plan.tokens - (294_000 + 609_000 / 4.2))).toBeLessThan(
        500,
      );
      expect(plan.added).toEqual([]);
      expect(plan.leftOutAdded).toEqual([]);
    }
    // At the old floor of 3 the same step was counted 497,000 and cleared: the regression.
    const floored = planRoom(entries, held, roomRule(475_000), 0);
    expect(floored.added.length + floored.leftOutAdded.length).toBeGreaterThan(
      0,
    );
  });

  test("every Claude route names it, and so does every route that serves no GPT model", () => {
    const named = ROUTE_IDS.filter(
      (id) => roomRuleOf(MODEL_CALL_ROUTES[id]).name === "claude_code",
    );
    for (const id of CLAUDE) expect(named).toContain(id);
    // Codex's only where the GPT model itself works differently (room-rules.test.ts).
    expect(ROUTE_IDS.filter((id) => !named.includes(id)).sort()).toEqual([
      "azure-openai",
      "chatgpt-plan",
      "chatgpt-sign-in",
      "openai-api",
    ]);
    for (const id of named)
      expect(roomRuleOf(MODEL_CALL_ROUTES[id]).kind).toBe("compact");
  });

  test("a native-1M Claude compacts at 367,000 of its 400,000 auto window, whatever its price cliff", () => {
    for (const id of CLAUDE) {
      const route = MODEL_CALL_ROUTES[id as keyof typeof MODEL_CALL_ROUTES];
      for (const model of [
        "claude-opus-5-5",
        "claude-sonnet-5-5",
        "claude-fable-5-2",
        "us.anthropic.claude-opus-4-8-v1:0",
        // Haiku 5.5 too, past its 100,000 price cliff, as Claude Code does.
        "claude-haiku-5-5",
      ]) {
        const rule = roomRuleFor({
          route,
          model,
          window: contextWindowFor(model),
          priceCliffTokens: 100_000,
        });
        expect(rule.kind).toBe("compact");
        expect(rule.window).toBe(400_000);
        expect(rule.compactAt).toBe(367_000);
        // The room's batch runs from the compaction point, only where nothing compacted, or past
        // the hard cap near the model's own 1M window.
        expect(rule.trigger).toBe(367_000);
        expect(rule.hardCap).toBe(983_500);
        // Claude Code's band's ceiling (its floor: keep_recent_min_tokens and _text_messages).
        expect(rule.keepRecent).toBe(40_000);
        expect(rule.recall).toBe(true);
        // And never Anthropic's own clearing.
        expect(anthropicClearing(route, rule.trigger, 3)).toBeUndefined();
      }
    }
  });

  test("a model with no auto window compacts near its own: Opus 4.6 at 967,000, a 200K Claude at 167,000", () => {
    const route = MODEL_CALL_ROUTES["anthropic-api"];
    const opus46 = roomRuleFor({
      route,
      model: "claude-opus-4-6",
      window: contextWindowFor("claude-opus-4-6"),
    });
    expect(opus46.window).toBe(1_000_000);
    expect(opus46.compactAt).toBe(967_000);
    const sonnet45 = roomRuleFor({
      route,
      model: "claude-sonnet-4-5",
      window: contextWindowFor("claude-sonnet-4-5"),
    });
    expect(sonnet45.window).toBe(200_000);
    expect(sonnet45.compactAt).toBe(167_000);
    // A listing that says less wins over the auto window.
    expect(
      roomRuleFor({ route, model: "claude-opus-5-5", window: 300_000 })
        .compactAt,
    ).toBe(267_000);
    // A Claude id nothing names: the smallest current Claude window.
    expect(roomRuleFor({ route, model: "claude-new-9" }).window).toBe(200_000);
  });

  test("the room makes room only where nothing compacted: the provider counted past the point, or past the hard cap", () => {
    const rule = roomRuleFor({
      route: MODEL_CALL_ROUTES["anthropic-api"],
      model: "claude-opus-5-5",
      window: 1_000_000,
    });
    const entries: RoomEntry[] = [
      { kind: "other", chars: 40, fromPerson: true, id: "ask" },
    ];
    for (let step = 0; step < 140; step += 1)
      entries.push(
        { kind: "other", chars: 80, callIds: [`call-${step}`] },
        {
          kind: "result",
          callId: `call-${step}`,
          tool: "read_page",
          text: `page ${step} ${"x".repeat(9_000)}`,
        },
      );
    // About 420,000 tokens by count: past the compaction point, but the gateway compacts it.
    const sent = planRoom(entries, undefined, rule, 0);
    expect(sent.tokens).toBeGreaterThan(400_000);
    expect(sent.added).toEqual([]);
    // The provider counted the request before at 380,000: nothing compacted it, so the room does.
    const held = {
      v: 1 as const,
      cleared: [],
      last: { chars: sent.chars - 27_000, tokens: 380_000 },
    };
    const fallback = planRoom(entries, held, rule, 0);
    expect(
      fallback.added.length + fallback.leftOutAdded.length,
    ).toBeGreaterThan(0);
    expect(fallback.tokens).toBeLessThanOrEqual(rule.low + 30_000);
    // Counted under the point after a compaction, the room waits again.
    const compacted = planRoom(
      entries,
      { ...held, last: { chars: sent.chars - 27_000, tokens: 90_000 } },
      rule,
      0,
    );
    expect(compacted.added).toEqual([]);
  });

  test("below the compaction point the room rewrites nothing, however long the run", () => {
    const rule = roomRuleFor({
      route: MODEL_CALL_ROUTES["anthropic-api"],
      model: "claude-opus-5-5",
      window: 1_000_000,
    });
    const entries: RoomEntry[] = [
      { kind: "other", chars: 40, fromPerson: true, id: "ask" },
    ];
    // 300 steps of 3,000 characters: about 300,000 tokens at the table's 3 a token, cleared at
    // 100,000 by the old rule.
    for (let step = 0; step < 300; step += 1)
      entries.push(
        { kind: "other", chars: 80, callIds: [`call-${step}`] },
        {
          kind: "result",
          callId: `call-${step}`,
          tool: "read_page",
          text: `page ${step} ${"x".repeat(3_000)}`,
        },
      );
    const plan = planRoom(entries, undefined, rule, 60_000);
    expect(plan.tokens).toBeGreaterThan(300_000);
    expect(plan.added).toEqual([]);
    expect(plan.leftOutAdded).toEqual([]);
    // The old rule would have cleared the same request.
    const old = planRoom(entries, undefined, roomRule(100_000), 60_000);
    expect(old.added.length + old.leftOutAdded.length).toBeGreaterThan(0);
  });
});
