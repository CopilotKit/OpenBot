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
  const CLAUDE = ["anthropic-api", "claude-plan", "bedrock-claude", "compat-claude"];

  test("exactly the Claude routes name it", () => {
    const named = ROUTE_IDS.filter(
      (id) => roomRuleOf(MODEL_CALL_ROUTES[id]).name === "claude_code",
    );
    expect([...named].sort()).toEqual([...CLAUDE].sort());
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
        // Where nothing compacted, the room clears only past the window less half the buffer.
        expect(rule.trigger).toBe(383_500);
        expect(rule.keepRecent).toBe(60_000);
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

  test("below the hard cap the room rewrites nothing, however long the run", () => {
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
