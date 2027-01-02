/**
 * The phone lists a person's Bots in the web app's order (src/bot-order.ts, app/src/lib/bots/order.ts):
 * pinned first, then the newest made or talked to. Found in dogfooding (14 Dec 2026): in the server's
 * order, oldest first, a Bot just made was at the bottom.
 */
import { expect, test } from "bun:test";
import { orderBots as webOrder } from "../../app/src/lib/bots/order";
import type { BotOrder } from "../src/api/generated/model";
import { inPersonalOrder, orderBots } from "../src/bot-order";

type Case = {
  id: string;
  name: string;
  createdAt?: string;
  lastConversationAt?: string | null;
  pinned?: boolean;
  assignedToMe?: boolean;
};

const cases: { what: string; bots: Case[]; order: string[] }[] = [
  {
    what: "a Bot just made, never talked to, heads the list; pinned and assigned Bots stay above it",
    bots: [
      {
        id: "old",
        name: "Research",
        createdAt: "2026-10-01T09:00:00.000Z",
        lastConversationAt: "2026-12-14T09:00:00.000Z",
      },
      {
        id: "pinned",
        name: "Chief of Staff",
        createdAt: "2026-09-01T09:00:00.000Z",
        lastConversationAt: null,
        pinned: true,
      },
      {
        id: "assigned",
        name: "Sales",
        createdAt: "2026-09-02T09:00:00.000Z",
        lastConversationAt: null,
        assignedToMe: true,
      },
      {
        id: "idle",
        name: "Plan My Day",
        createdAt: "2026-11-01T09:00:00.000Z",
        lastConversationAt: null,
      },
      {
        id: "fresh",
        name: "Atai's new Bot",
        createdAt: "2026-12-14T17:30:00.000Z",
        lastConversationAt: null,
      },
    ],
    order: ["assigned", "pinned", "fresh", "old", "idle"],
  },
  {
    what: "a server too old to say when a Bot was made: by conversation, then the rest by name",
    bots: [
      { id: "zed", name: "Zed", lastConversationAt: null },
      {
        id: "talked",
        name: "Talked",
        lastConversationAt: "2026-12-01T10:00:00Z",
      },
      { id: "ada", name: "Ada" },
    ],
    order: ["talked", "ada", "zed"],
  },
  {
    what: "times to the second and to the millisecond are read as times, not compared as text",
    bots: [
      { id: "seconds", name: "A", createdAt: "2026-12-14T10:00:00Z" },
      { id: "millis", name: "B", createdAt: "2026-12-14T10:00:00.500Z" },
    ],
    order: ["millis", "seconds"],
  },
];

for (const { what, bots, order } of cases)
  test(what, () => {
    expect(orderBots(bots).map((bot) => bot.id)).toEqual(order);
    expect(webOrder(bots).map((bot) => bot.id)).toEqual(order);
  });

/*
 * Where the server keeps the person's own order (getBotOrder), the phone lists Bots in it, so a Bot
 * moved on the web app or OpenBot Desktop moves here too.
 */
const bots: Case[] = [
  { id: "agent_atlas", name: "Atlas", createdAt: "2026-12-01T09:00:00Z" },
  { id: "agent_birch", name: "Birch", createdAt: "2026-12-02T09:00:00Z" },
  { id: "agent_cedar", name: "Cedar", createdAt: "2026-12-03T09:00:00Z" },
  { id: "agent_dune", name: "Dune", createdAt: "2026-12-04T09:00:00Z" },
  { id: "agent_new", name: "New", createdAt: "2026-12-31T09:00:00Z" },
];
const arranged: BotOrder = {
  entries: [
    {
      kind: "bot",
      bot: { botId: "agent_dune", pinned: true, placed: true },
    },
    {
      kind: "group",
      group: {
        id: "bgr_research",
        name: "Research",
        folded: true,
        bots: [
          { botId: "agent_birch", pinned: false, placed: true },
          { botId: "agent_atlas", pinned: false, placed: true },
        ],
        createdAt: "2026-12-31T10:00:00Z",
        updatedAt: "2026-12-31T10:00:00Z",
      },
    },
    { kind: "bot", bot: { botId: "agent_cedar", pinned: false, placed: true } },
    // Named by the order, but no longer in the person's list: left out.
    { kind: "bot", bot: { botId: "agent_gone", pinned: false, placed: true } },
  ],
};

test("the person's own order: a group's Bots where the group stands, a Bot the order doesn't name yet after them", () => {
  expect(inPersonalOrder(bots, arranged).map((bot) => bot.id)).toEqual([
    "agent_dune",
    "agent_birch",
    "agent_atlas",
    "agent_cedar",
    "agent_new",
  ]);
});

test("a server with no personal order: the order the phone always used", () => {
  expect(inPersonalOrder(bots, undefined).map((bot) => bot.id)).toEqual(
    orderBots(bots).map((bot) => bot.id),
  );
});
