import { describe, expect, test } from "bun:test";
import {
  cutResult,
  planRoom,
  type RoomEntry,
  roomRule,
  roomRuleFor,
} from "../context-room";

function fail(): never {
  throw new Error("the rule has no cut");
}

import { clearTriggerFor } from "../context-window";
import {
  MODEL_CALL_ROUTES,
  MODEL_ROOM_RULES,
  ROUTE_IDS,
  roomRuleOf,
} from "../model-call-policy";

/**
 * EACH ROUTE KEEPS A LONG RUN'S HISTORY BY ITS PROVIDER'S OWN HARNESS, picked in one place.
 *
 * The OpenAI routes follow Codex, OpenAI's own harness: each tool result cut once as it arrives, no
 * clearing below the window's edge, the provider's compaction at 90% of it (openai/codex
 * models.json, openai_models.rs:496-500, read 12 Dec 2026). Every other route keeps the rule it had,
 * exactly: the picking must never move a route nobody asked to move.
 */
describe("the rule each route keeps a long run's history by", () => {
  test("the OpenAI API and the ChatGPT plan follow Codex: cut once, compact at 90%", () => {
    for (const id of ["openai-api", "chatgpt-plan"] as const) {
      const route = MODEL_CALL_ROUTES[id];
      expect(roomRuleOf(route).kind).toBe("cut_once");
      // gpt-6.1-sol: Codex's 500,000 window, not the API's 922,000; compaction at 450,000.
      const sol = roomRuleFor({ route, model: "gpt-6.1-sol", window: 922_000 });
      expect(sol.kind).toBe("cut_once");
      expect(sol.window).toBe(500_000);
      expect(sol.compactAt).toBe(450_000);
      expect(sol.trigger).toBe(475_000);
      // David, 12 Dec: follow Codex past the 272K price step. The route's price cliff moves nothing.
      expect(
        roomRuleFor({
          route,
          model: "gpt-6.1-sol",
          window: 922_000,
          priceCliffTokens: 272_000,
        }),
      ).toEqual(sol);
      // A cut result's rest stays readable: by search or by parts, from the start of the run.
      expect(sol.recall).toBe(true);
      expect(sol.cut).toEqual({
        mode: "tokens",
        limit: 10_000,
        allowance: 1.2,
        bytes_per_token: 4,
        marker: "…{n} tokens truncated…",
      });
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

  test("every other route keeps its rule exactly, whatever the window or cliff", () => {
    for (const id of ROUTE_IDS) {
      if (id === "openai-api" || id === "chatgpt-plan") continue;
      const route = MODEL_CALL_ROUTES[id];
      // The Claude routes follow Claude Code (room-rules-claude.test.ts).
      if (roomRuleOf(route).name === "claude_code") continue;
      expect(roomRuleOf(route).name).toBe("clear");
      for (const window of [undefined, 32_768, 200_000, 1_000_000])
        for (const cliff of [undefined, 100_000, 200_000])
          for (const native of [undefined, "clearing"] as const)
            expect(
              roomRuleFor({
                route,
                model: "claude-opus-5-5",
                window,
                priceCliffTokens: cliff,
                native,
              }),
            ).toEqual({
              ...roomRule(clearTriggerFor(window, cliff), undefined, native),
              // Named, with its row, for what every change of the history says it was made by.
              name: "clear",
              route: id,
            });
    }
    // And where no route is known at all.
    expect(roomRuleFor({ window: 1_000_000 })).toEqual(
      roomRule(clearTriggerFor(1_000_000)),
    );
  });

  test("a result is cut once as Codex cuts it, and sent the same on every later request", () => {
    const route = MODEL_CALL_ROUTES["chatgpt-plan"];
    const rule = roomRuleFor({ route, model: "gpt-6.1-sol" });
    const head = "H".repeat(30_000);
    const tail = "T".repeat(30_000);
    const text = `${head}${"m".repeat(100_000)}${tail}`;
    // Codex: 12,000 tokens at 4 bytes, start and end half each, the removed tokens named.
    const cut = cutResult(text, rule.cut ?? fail());
    expect(cut).toBe(
      // (160,000 - 48,000) bytes / 4 = 28,000 tokens taken out.
      `${"H".repeat(24_000)}…28000 tokens truncated…${"T".repeat(24_000)}`,
    );
    expect(cutResult(cut, rule.cut ?? fail())).toBe(cut);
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
    const first = planRoom([ask, ...step(1)], undefined, rule);
    const later = planRoom(
      [ask, ...step(1), ...step(2), ...step(3)],
      undefined,
      rule,
    );
    expect(first.notes.get("c1")).toBe(cut);
    expect(later.notes.get("c1")).toBe(cut);
    // Nothing cleared or left out below the hard cap, so nothing is kept with the thread.
    expect(later.added).toEqual([]);
    expect(later.leftOutAdded).toEqual([]);
  });

  test("a route can only name a rule the table has, and 'clear' is always one", () => {
    expect(MODEL_ROOM_RULES.get("clear")?.kind).toBe("clear");
    for (const id of ROUTE_IDS) {
      const name = MODEL_CALL_ROUTES[id].context.room_rule;
      if (name !== undefined) expect(MODEL_ROOM_RULES.has(name)).toBe(true);
    }
  });
});
