/**
 * Home's rules in the new design: which Bot a message goes to, where it is delivered, Send's paints from the Bot's
 * finish (held to the design's own measured Send on its phone Home), and the field of dots.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { BotOrder } from "../src/api/generated/model";
import { botFinish, finishPaint } from "../src/bot-finish";
import { orderBots } from "../src/bot-order";
import { FINISHES } from "../src/finishes";
import {
  fieldOpacity,
  fieldRings,
  fieldSize,
  fieldTint,
  homeDestination,
  homeOffered,
  homeRecipient,
  mixSrgb,
  sendPaint,
} from "../src/home";

const MOBILE = join(import.meta.dir, "..");

/** Bots as listBots gives them, in New chat's order. */
const BOTS = [
  { id: "agent_growth", name: "Growth Analyst" },
  { id: "agent_hidden", name: "Old helper", hidden: true },
  { id: "agent_sales", name: "Sales", hidden: false },
  { id: "agent_ops", name: "Operations", hidden: null },
];

test("the remembered Bot is the recipient while the person can still use it", () => {
  expect(homeRecipient(BOTS, "agent_sales")?.id).toBe("agent_sales");
  expect(homeRecipient(BOTS, "agent_ops")?.id).toBe("agent_ops");
});

test("a remembered Bot that is gone or hidden gives way to the first one offered, never to a hidden one", () => {
  expect(homeRecipient(BOTS, "agent_deleted")?.id).toBe("agent_growth");
  expect(homeRecipient(BOTS, "agent_hidden")?.id).toBe("agent_growth");
  expect(homeRecipient(BOTS, null)?.id).toBe("agent_growth");
  expect(homeRecipient(BOTS.slice(1), undefined)?.id).toBe("agent_sales");
});

test("with no Bot to offer there is no recipient", () => {
  expect(homeRecipient([], "agent_growth")).toBeNull();
  expect(homeRecipient([{ id: "x", hidden: true }], "x")).toBeNull();
});

/** Pinned-then-newest would put Growth first; the person dragged Operations to the top of their own list. */
const NEWEST_FIRST = [
  {
    id: "agent_growth",
    name: "Growth Analyst",
    lastConversationAt: "2026-12-31T12:00:00Z",
  },
  {
    id: "agent_sales",
    name: "Sales",
    lastConversationAt: "2026-12-30T12:00:00Z",
  },
  {
    id: "agent_ops",
    name: "Operations",
    lastConversationAt: "2026-12-01T12:00:00Z",
  },
];
const OWN_ORDER: BotOrder = {
  entries: [
    { kind: "bot", bot: { botId: "agent_ops", pinned: false, placed: true } },
    { kind: "bot", bot: { botId: "agent_sales", pinned: false, placed: true } },
  ],
};

test("Home offers the Bots in the person's own order, as the Bots tab lists them, and sends to its first", () => {
  const offered = homeOffered(NEWEST_FIRST, OWN_ORDER, true);
  expect(offered.map((bot) => bot.id)).toEqual([
    "agent_ops",
    "agent_sales",
    "agent_growth",
  ]);
  expect(homeRecipient(offered, null)?.id).toBe("agent_ops");
});

test("where this OpenBot keeps no personal order, Home keeps pinned then latest", () => {
  expect(
    homeOffered(NEWEST_FIRST, OWN_ORDER, false).map((bot) => bot.id),
  ).toEqual(orderBots(NEWEST_FIRST).map((bot) => bot.id));
  expect(homeOffered(NEWEST_FIRST, undefined, true)[0]?.id).toBe(
    "agent_growth",
  );
});

test("Home's screen and every reader of the order use the one order and one reader", () => {
  const home = readFileSync(join(MOBILE, "app/home.tsx"), "utf8");
  expect(home).toContain("homeOffered(");
  expect(home).not.toMatch(/\borderBots\(/);
  // One key, one reader: the Bots tab's order is the shared one, so whoever reads first caches the same shape.
  const tab = readFileSync(
    join(MOBILE, "src/personal-order/queries.ts"),
    "utf8",
  );
  expect(tab).toContain("botOrder: () => queries.botOrder()");
});

test("a message goes to the Bot's main chat only where the server serves main chats", () => {
  expect(homeDestination({ mainConversations: true })).toBe("main");
  expect(homeDestination({ mainConversations: false })).toBe("conversation");
});

test("Send wears the design's measured paints on its phone Home: Coral, idle, light", () => {
  // geometry.js, scene "home", phone-light, #sendMessage: fill color(srgb 0.988471 0.867686 0.888), ink
  // color(srgb 0.638824 0.164314 0.258235), with Growth Analyst (Coral) picked and nothing written.
  const { finish } = botFinish("agent_growth", "red");
  expect(sendPaint(finishPaint(finish, "light"), false)).toEqual({
    fill: "#FCDDE2",
    ink: "#A32A42",
  });
});

test("Send is idle while empty and ready once there is something, for every finish in both schemes", () => {
  for (const finish of FINISHES)
    for (const scheme of ["light", "dark"] as const) {
      const paint = finishPaint(finish, scheme);
      expect(sendPaint(paint, false)).toEqual({
        fill: paint.composer.idleFill,
        ink: paint.composer.idleInk,
      });
      expect(sendPaint(paint, true)).toEqual({
        fill: paint.composer.readyFill,
        ink: paint.composer.readyInk,
      });
    }
});

test("colours mix in sRGB as CSS's color-mix does", () => {
  expect(mixSrgb("#FFFFFF", "#000000", 0.5)).toBe("#808080");
  expect(mixSrgb("#EA0E33", "#696b73", 1)).toBe("#EA0E33");
  expect(mixSrgb("#EA0E33", "#696b73", 0)).toBe("#696B73");
});

test("the field leans the Bot's badge toward the design's soft grey, and dims a little in dark", () => {
  const { finish } = botFinish("agent_growth", "red");
  // 67% of #EA0E33 with 33% of #696B73.
  expect(fieldTint(finishPaint(finish, "light"), "light")).toBe("#BF2D48");
  expect(fieldOpacity("light")).toBe(1);
  expect(fieldOpacity("dark")).toBe(0.8);
});

test("the field is two rings of opposite pairs: 24 inside, 18 fainter outside", () => {
  const [inner, outer] = fieldRings();
  expect(inner?.length).toBe(48);
  expect(outer?.length).toBe(36);
  for (const ring of [inner ?? [], outer ?? []])
    for (let at = 0; at < ring.length; at += 2) {
      const [one, two] = [ring[at], ring[at + 1]];
      if (!one || !two) throw new Error("a dot without its pair");
      // Each pair sits opposite across the middle, with one size and one tint.
      expect(one.x + two.x).toBeCloseTo(1000, 1);
      expect(one.y + two.y).toBeCloseTo(1000, 1);
      expect(one.r).toBe(two.r);
      expect(one.opacity).toBe(two.opacity);
    }
  const radius = (dot: { x: number; y: number }) =>
    Math.hypot(dot.x - 500, dot.y - 500);
  for (const dot of inner ?? []) {
    expect(radius(dot)).toBeGreaterThan(383);
    expect(radius(dot)).toBeLessThan(389);
  }
  for (const dot of outer ?? []) {
    expect(radius(dot)).toBeGreaterThan(443);
    expect(radius(dot)).toBeLessThan(449);
    // The outer ring is the fainter one.
    expect(dot.opacity).toBeLessThanOrEqual(0.62 * 0.3 + 0.005);
  }
});

test("the field is sized as the design sizes it on a phone", () => {
  // 390x844 with a 362-point box: 84% of 362 is 304, so the 354 floor holds.
  expect(fieldSize(390, 844, 362)).toBe(354);
  // A wider box, still within the screen.
  expect(fieldSize(700, 1000, 580)).toBeCloseTo(487.2, 5);
  // Never wider than the screen.
  expect(fieldSize(320, 700, 288)).toBe(320);
});
