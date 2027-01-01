/**
 * Whose subthreads the Subthreads tab shows, chosen from its title in the new design (src/subthreads/scope.ts): the
 * chooser lists the person's Bots in their own order, as the Bots tab does, less the ones they hid; a Bot that goes
 * away (deleted, hidden, no longer shared) leaves the list at All Bots rather than empty under a name that's gone.
 */
import { expect, test } from "bun:test";
import type { BotOrder } from "../src/api/generated/model";
import { scopeChoices, scopeTitle, shownScope } from "../src/subthreads/scope";

const bot = (id: string, name: string, hidden = false) => ({
  id,
  name,
  hidden,
  pinned: false,
  createdAt: "2026-12-01T09:00:00.000Z",
  lastConversationAt: null,
});
const BOTS = [
  bot("sales", "Sales"),
  bot("growth", "Growth Analyst"),
  bot("legal", "Legal"),
  bot("old", "Old helper", true),
];
/** As getBotOrder answers: a group first, then a Bot on its own. */
const ORDER: BotOrder = {
  entries: [
    {
      kind: "group",
      group: {
        id: "gtm",
        name: "Go to market",
        folded: true,
        bots: [
          { botId: "growth", pinned: false, placed: true },
          { botId: "old", pinned: false, placed: true },
        ],
      },
    },
    { kind: "bot", bot: { botId: "legal", pinned: false, placed: true } },
    { kind: "bot", bot: { botId: "sales", pinned: false, placed: true } },
  ],
} as BotOrder;

test("the chooser lists the person's Bots in their own order, a group's where the group stands, less hidden ones", () => {
  expect(scopeChoices(BOTS, ORDER).map((each) => each.id)).toEqual([
    "growth",
    "legal",
    "sales",
  ]);
});

test("with no order kept on the server, the chooser keeps the Bots tab's order and still leaves hidden ones out", () => {
  const listed = scopeChoices(BOTS, undefined).map((each) => each.id);
  expect(listed).not.toContain("old");
  expect(listed.sort()).toEqual(["growth", "legal", "sales"]);
});

test("a Bot chosen stays shown while the person sees it, and gone, the list shows All Bots", () => {
  const seen = BOTS.filter((each) => !each.hidden);
  expect(shownScope("sales", seen)).toBe("sales");
  expect(shownScope(null, seen)).toBeNull();
  // Hidden since it was chosen, or deleted: All Bots.
  expect(shownScope("old", seen)).toBeNull();
  expect(shownScope("gone", seen)).toBeNull();
  // Before the Bots are read, the choice stands, so the list doesn't flash every Bot's subthreads.
  expect(shownScope("sales", undefined)).toBe("sales");
});

test("the title names the Bot shown, or All Bots", () => {
  expect(scopeTitle(null, BOTS)).toBe("All Bots");
  expect(scopeTitle("growth", BOTS)).toBe("Growth Analyst");
});
