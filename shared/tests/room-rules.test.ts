import { describe, expect, test } from "bun:test";
import {
  planRoom,
  type RoomEntry,
  refusedFrom,
  roomRule,
  roomRuleFor,
} from "../context-room";
import { clearTriggerFor } from "../context-window";
import {
  MODEL_CALL_ROUTES,
  MODEL_ROOM_RULES,
  ROUTE_IDS,
  roomRuleOf,
} from "../model-call-policy";

/**
 * EACH ROUTE KEEPS A LONG RUN'S HISTORY BY ITS PROVIDER'S OWN WAY, picked in one place.
 *
 * The OpenAI routes take the one rule kind of the leaders' harnesses (`compact`): no clearing below
 * the compaction point, at 90% of Codex's window for the model (openai/codex models.json,
 * openai_models.rs:496-500, read 12 Dec 2026), OpenAI's own compaction there, and every result sent
 * as it arrived, never cut or cleared again. Every other route keeps the rule it had, exactly: the
 * picking must never move a route nobody asked to move.
 */
describe("the rule each route keeps a long run's history by", () => {
  test("the OpenAI API and the ChatGPT plan clear nothing below the compaction point, and compact at 90% with OpenAI's own compaction", () => {
    for (const id of ["openai-api", "chatgpt-plan"] as const) {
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
